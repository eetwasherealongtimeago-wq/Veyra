/** Photo AI dialogs: upscale, and lens blur with a live preview where a click picks the focus. */
import { useEffect, useRef, useState } from 'react';
import { canvas, MAX_CANVAS } from '@core/photo';
import { useProject } from '../state/project';
import { toast } from '../state/editor';
import { Button, Checkbox, Modal, Segmented, Slider } from '../ui/controls';
import * as rasters from './raster';
import { depthMap, upscaleImage } from './ai';
import { compositePixels } from './render';
import { defaultFocus, lensBlur } from './lensblur';
import { insertPixelLayer, nextName } from './ops';

export function UpscaleDialog({ close }: { close: () => void }) {
  const seq = useProject((p) => canvas(p));
  const W = seq?.settings.width ?? 1;
  const H = seq?.settings.height ?? 1;
  const fits = (f: number) => W * f <= MAX_CANVAS && H * f <= MAX_CANVAS;
  const [f, setF] = useState<'2' | '4'>(fits(2) || !fits(4) ? '2' : '4');
  const n = Number(f) as 2 | 4;
  const apply = () => {
    close();
    void upscaleImage(n).catch((e) => toast(`Couldn’t upscale: ${(e as Error).message}`, 'error'));
  };
  return (
    <Modal
      title="Upscale with AI"
      onClose={close}
      width={440}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" onClick={apply} disabled={!fits(n)}>
            Upscale
          </Button>
        </>
      }
    >
      <div className="form">
        <label>Enlarge</label>
        <Segmented
          value={f}
          options={[
            { value: '2', label: '2×' },
            { value: '4', label: '4×' },
          ]}
          onChange={setF}
        />
        <label>New size</label>
        <span className="tnum">
          {W * n} × {H * n} px{!fits(n) && <span className="form-error"> is more than {MAX_CANVAS} px on a side</span>}
        </span>
        <span />
        <p className="form-help">
          Real-ESRGAN enlarges pixel and image layers on this computer and restores detail lost to blur and compression. Text and fill layers are scaled and stay editable. Large pictures take a while; progress shows in the status bar.
        </p>
      </div>
    </Modal>
  );
}

const PREVIEW_W = 600;
const PREVIEW_H = 380;

interface Prepared {
  img: ImageData;
  depth: Uint8Array;
  small: ImageData;
  smallDepth: Uint8Array;
  k: number;
}

function shrink(img: ImageData, depth: Uint8Array, k: number): { small: ImageData; smallDepth: Uint8Array } {
  const w = Math.max(1, Math.round(img.width * k));
  const h = Math.max(1, Math.round(img.height * k));
  const draw = (src: ImageData) => {
    const a = new OffscreenCanvas(img.width, img.height);
    a.getContext('2d')!.putImageData(src, 0, 0);
    const b = new OffscreenCanvas(w, h);
    const g = b.getContext('2d', { willReadFrequently: true })!;
    g.imageSmoothingQuality = 'high';
    g.drawImage(a, 0, 0, w, h);
    return g.getImageData(0, 0, w, h);
  };
  const dimg = new ImageData(img.width, img.height);
  for (let i = 0; i < depth.length; i++) {
    dimg.data[i * 4] = dimg.data[i * 4 + 1] = dimg.data[i * 4 + 2] = depth[i];
    dimg.data[i * 4 + 3] = 255;
  }
  const d = draw(dimg);
  const smallDepth = new Uint8Array(w * h);
  for (let i = 0; i < smallDepth.length; i++) smallDepth[i] = d.data[i * 4];
  return { small: draw(img), smallDepth };
}

/** Depth near a point, averaged over a few pixels. */
function depthAt(depth: Uint8Array, w: number, h: number, x: number, y: number): number {
  let sum = 0;
  let n = 0;
  for (let dy = -2; dy <= 2; dy++)
    for (let dx = -2; dx <= 2; dx++) {
      const px = Math.round(x) + dx;
      const py = Math.round(y) + dy;
      if (px < 0 || py < 0 || px >= w || py >= h) continue;
      sum += depth[py * w + px];
      n++;
    }
  return n ? sum / n / 255 : 0.5;
}

export function LensBlurDialog({ close }: { close: () => void }) {
  const [data, setData] = useState<Prepared | null>(null);
  const [focusAt, setFocusAt] = useState<{ x: number; y: number } | null>(null);
  const [amount, setAmount] = useState(45);
  const [range, setRange] = useState(12);
  const [near, setNear] = useState(true);
  const [show, setShow] = useState<'result' | 'depth'>('result');
  const [applying, setApplying] = useState(false);
  const view = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      const img = await compositePixels();
      const depth = await depthMap(img);
      if (!live) return;
      if (!depth) return close();
      const k = Math.min(1, PREVIEW_W / img.width, PREVIEW_H / img.height);
      const { small, smallDepth } = shrink(img, depth, k);
      const f = defaultFocus(smallDepth, small.width, small.height);
      setFocusAt({ x: f.x, y: f.y });
      setData({ img, depth, small, smallDepth, k });
    })().catch((e) => {
      toast(`Couldn’t estimate depth: ${(e as Error).message}`, 'error');
      close();
    });
    return () => {
      live = false;
    };
  }, []);

  const radius = (img: ImageData) => (amount / 100) * 0.03 * Math.max(img.width, img.height);
  const focus = data && focusAt ? depthAt(data.smallDepth, data.small.width, data.small.height, focusAt.x, focusAt.y) : 0.5;

  // The preview follows every change.
  useEffect(() => {
    const c = view.current;
    if (!c || !data) return;
    c.width = data.small.width;
    c.height = data.small.height;
    const g = c.getContext('2d')!;
    if (show === 'depth') {
      const d = new ImageData(data.small.width, data.small.height);
      for (let i = 0; i < data.smallDepth.length; i++) {
        d.data[i * 4] = d.data[i * 4 + 1] = d.data[i * 4 + 2] = data.smallDepth[i];
        d.data[i * 4 + 3] = 255;
      }
      g.putImageData(d, 0, 0);
      return;
    }
    const id = requestAnimationFrame(() => g.putImageData(lensBlur(data.small, data.smallDepth, { focus, range: range / 100, radius: radius(data.img) * data.k, near }), 0, 0));
    return () => cancelAnimationFrame(id);
  }, [data, focus, amount, range, near, show]);

  // Small pictures are shown enlarged to fill the preview.
  const fit = data ? Math.min(PREVIEW_W / data.small.width, PREVIEW_H / data.small.height) : 1;
  const pick = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!data) return;
    const r = e.currentTarget.getBoundingClientRect();
    setFocusAt({ x: ((e.clientX - r.left) / r.width) * data.small.width, y: ((e.clientY - r.top) / r.height) * data.small.height });
  };

  const apply = () => {
    if (!data) return;
    setApplying(true);
    // Let the dialog show that it's working before the full-size blur takes the thread.
    setTimeout(() => {
      try {
        const out = lensBlur(data.img, data.depth, { focus, range: range / 100, radius: radius(data.img), near });
        const raster = rasters.createRaster(out.width, out.height, (ctx) => ctx.putImageData(out, 0, 0));
        insertPixelLayer('Lens blur', raster, nextName('Lens blur'), null);
        close();
      } catch (e) {
        setApplying(false);
        toast(`Couldn’t apply the lens blur: ${(e as Error).message}`, 'error');
      }
    }, 30);
  };

  return (
    <Modal
      title="Lens blur"
      onClose={close}
      width={PREVIEW_W + 290}
      closeOnBackdrop={false}
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={applying}>
            Cancel
          </Button>
          <Button variant="primary" onClick={apply} disabled={!data || applying}>
            {applying ? 'Applying…' : 'Apply'}
          </Button>
        </>
      }
    >
      <div className="lensblur">
        <div className="lensblur-view" style={{ width: PREVIEW_W, height: PREVIEW_H }}>
          {data ? (
            <div className="lensblur-frame" style={{ width: data.small.width * fit, height: data.small.height * fit }}>
              <canvas ref={view} onPointerDown={pick} aria-label="Preview. Click to choose what stays sharp" />
              {focusAt && <span className="lensblur-focus" style={{ left: focusAt.x * fit, top: focusAt.y * fit }} />}
            </div>
          ) : (
            <span className="muted">Estimating depth…</span>
          )}
        </div>
        <div className="form lensblur-form">
          <label>Show</label>
          <Segmented
            value={show}
            options={[
              { value: 'result', label: 'Result' },
              { value: 'depth', label: 'Depth' },
            ]}
            onChange={setShow}
          />
          <label>Blur</label>
          <div className="form-inline">
            <Slider value={amount} min={0} max={100} defaultValue={45} onChange={setAmount} />
            <span className="tnum muted">{Math.round(amount)}</span>
          </div>
          <label>Focus range</label>
          <div className="form-inline">
            <Slider value={range} min={0} max={100} defaultValue={12} onChange={setRange} />
            <span className="tnum muted">{Math.round(range)}</span>
          </div>
          <span />
          <Checkbox label="Blur the foreground too" checked={near} onChange={setNear} />
          <span />
          <p className="form-help">Click the preview to choose what stays sharp. The result goes on a new layer on top, so hiding it shows the original.</p>
        </div>
      </div>
    </Modal>
  );
}
