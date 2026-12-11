/**
 * Opening a camera raw file: a live preview with white balance, exposure, highlight recovery and
 * noise reduction, then the full-size picture as a pixel layer (in a new photo or the open one).
 */
import { useEffect, useRef, useState } from 'react';
import { TRANSPARENT } from '@core/photo';
import { toast } from '../state/editor';
import { store } from '../state/project';
import { baseName } from '../services/media';
import { Button, Checkbox, Modal, Segmented, Select, Slider } from '../ui/controls';
import * as rasters from './raster';
import { insertPixelLayer } from './ops';
import { selectedLayer } from '../services/photo';
import { DEFAULT_RAW, RawFile, type RawInfo, type RawSettings, type WhiteBalance } from './raw';

const PREVIEW_W = 600;
const PREVIEW_H = 400;
const STORE_KEY = 'veyra.raw.settings';

function savedSettings(): RawSettings {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}');
    // White balance and exposure belong to each picture; how to develop carries over.
    return { ...DEFAULT_RAW, highlights: s.highlights ?? DEFAULT_RAW.highlights, noise: s.noise ?? DEFAULT_RAW.noise, autoBright: s.autoBright ?? DEFAULT_RAW.autoBright };
  } catch {
    return DEFAULT_RAW;
  }
}

export function RawDialog({ path, mode, close }: { path: string; mode: 'new' | 'layer'; close: () => void }) {
  const file = useRef<RawFile | null>(null);
  const [info, setInfo] = useState<RawInfo | null>(null);
  const [s, setS] = useState<RawSettings>(savedSettings);
  const [busy, setBusy] = useState(true);
  const [opening, setOpening] = useState(false);
  const view = useRef<HTMLCanvasElement>(null);
  const name = baseName(path).replace(/\.[^.]+$/, '');
  const set = (p: Partial<RawSettings>) => setS((x) => ({ ...x, ...p }));

  useEffect(() => {
    let live = true;
    RawFile.open(path)
      .then((f) => {
        if (!live) return f.close();
        file.current = f;
        setInfo(f.info);
      })
      .catch((e) => {
        toast(`Couldn’t open ${baseName(path)}: ${(e as Error).message}. Check that it’s a camera raw file.`, 'error');
        close();
      });
    return () => {
      live = false;
      file.current?.close();
      file.current = null;
    };
  }, [path]);

  // Develop a preview after each change (a short pause first while a slider moves).
  useEffect(() => {
    const f = file.current;
    if (!f || !info) return;
    let live = true;
    setBusy(true);
    const t = setTimeout(() => {
      f.develop(s, true)
        .then((img) => {
          const c = view.current;
          if (!live || !c) return;
          const k = Math.min(PREVIEW_W / img.width, PREVIEW_H / img.height); // small files are enlarged to fill it
          c.width = Math.round(img.width * k);
          c.height = Math.round(img.height * k);
          const tmp = new OffscreenCanvas(img.width, img.height);
          tmp.getContext('2d')!.putImageData(img, 0, 0);
          const g = c.getContext('2d')!;
          g.imageSmoothingQuality = 'high';
          g.drawImage(tmp, 0, 0, c.width, c.height);
        })
        .catch((e) => live && toast(`Couldn’t develop the preview: ${(e as Error).message}`, 'error'))
        .finally(() => live && setBusy(false));
    }, 180);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [info, s]);

  const open = async () => {
    const f = file.current;
    if (!f || !info) return;
    setOpening(true);
    try {
      const img = await f.develop(s, false);
      localStorage.setItem(STORE_KEY, JSON.stringify({ highlights: s.highlights, noise: s.noise, autoBright: s.autoBright }));
      if (mode === 'new') {
        const { newPhotoProject } = await import('../services/session');
        if (!(await newPhotoProject(name, img.width, img.height, TRANSPARENT))) return setOpening(false);
      }
      const raster = rasters.createRaster(img.width, img.height, (ctx) => ctx.putImageData(img, 0, 0));
      insertPixelLayer(mode === 'new' ? 'Open camera raw' : 'Add camera raw layer', raster, name, selectedLayer()?.track.id ?? null);
      if (mode === 'new') store.markSaved();
      close();
    } catch (e) {
      setOpening(false);
      toast(`Couldn’t develop ${baseName(path)}: ${(e as Error).message}`, 'error');
    }
  };

  const wbOptions: { value: WhiteBalance; label: string; disabled?: boolean }[] = [
    { value: 'camera', label: 'As shot' },
    { value: 'auto', label: 'Auto' },
    { value: 'daylight', label: 'Daylight' },
    { value: 'custom', label: 'Temperature', disabled: !info?.canSetTemperature },
  ];

  return (
    <Modal
      title={`Camera raw: ${baseName(path)}`}
      onClose={() => !opening && close()}
      width={PREVIEW_W + 300}
      closeOnBackdrop={false}
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={opening}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void open()} disabled={!info || opening}>
            {opening ? 'Developing…' : mode === 'new' ? 'Open' : 'Add layer'}
          </Button>
        </>
      }
    >
      <div className="lensblur raw-dlg">
        <div className="lensblur-view" style={{ width: PREVIEW_W, height: PREVIEW_H }}>
          <canvas ref={view} className="raw-preview" style={{ display: info ? 'block' : 'none' }} />
          {!info && <span className="muted">Reading the file…</span>}
          {info && busy && <span className="raw-busy spinner" aria-label="Developing the preview" />}
        </div>
        <div className="form lensblur-form">
          {info && (
            <>
              <span />
              <p className="form-help raw-camera">
                {info.camera || 'Unknown camera'}
                <br />
                {info.width} × {info.height} px
              </p>
            </>
          )}
          <label>White balance</label>
          <Select value={s.wb} options={wbOptions} onChange={(wb) => set({ wb })} title="White balance" />
          <label>Temperature</label>
          <div className="form-inline">
            <Slider value={s.temp} min={2000} max={12000} step={50} defaultValue={5500} disabled={!info?.canSetTemperature} onChange={(temp) => set({ temp, wb: 'custom' })} />
            <span className="tnum muted">{Math.round(s.temp)} K</span>
          </div>
          <label>Tint</label>
          <div className="form-inline">
            <Slider value={s.tint} min={-100} max={100} defaultValue={0} bipolar disabled={!info?.canSetTemperature} onChange={(tint) => set({ tint, wb: 'custom' })} />
            <span className="tnum muted">{Math.round(s.tint)}</span>
          </div>
          <label>Exposure</label>
          <div className="form-inline">
            <Slider value={s.exposure} min={-2} max={3} step={0.1} defaultValue={0} bipolar onChange={(exposure) => set({ exposure: Math.round(exposure * 10) / 10 })} />
            <span className="tnum muted">{s.exposure > 0 ? '+' : ''}{s.exposure.toFixed(1)} EV</span>
          </div>
          <label>Highlights</label>
          <Segmented
            value={s.highlights}
            options={[
              { value: 'clip', label: 'Clip', tip: 'Clip blown highlights to white' },
              { value: 'blend', label: 'Blend', tip: 'Blend clipped channels to neutral' },
              { value: 'rebuild', label: 'Rebuild', tip: 'Rebuild clipped detail from the other channels' },
            ]}
            onChange={(highlights) => set({ highlights })}
          />
          <label>Noise</label>
          <Segmented
            value={s.noise}
            options={[
              { value: 'off', label: 'Off' },
              { value: 'light', label: 'Light' },
              { value: 'strong', label: 'Strong' },
            ]}
            onChange={(noise) => set({ noise })}
          />
          <span />
          <Checkbox label="Auto brightness" checked={s.autoBright} onChange={(autoBright) => set({ autoBright })} />
          <span />
          <p className="form-help">Developed in 16 bits on this computer with LibRaw. Fine-tune color and tone afterwards in the Develop workspace.</p>
        </div>
      </div>
    </Modal>
  );
}
