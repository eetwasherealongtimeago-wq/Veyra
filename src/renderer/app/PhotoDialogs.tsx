/** Photo mode dialogs: canvas size and background, and image export. */
import { useState } from 'react';
import { canvas, CANVAS_PRESETS, MAX_CANVAS, TRANSPARENT } from '@core/photo';
import { actSeq, store, useProject } from '../state/project';
import { exportImage, FORMATS, type ImageFormat } from '../services/photo';
import { Button, ColorField, Modal, NumberField, Segmented, Select } from '../ui/controls';

type Bg = 'white' | 'black' | 'transparent' | 'custom';
const bgOf = (c: string): Bg => (c === TRANSPARENT ? 'transparent' : c.toLowerCase() === '#ffffff' ? 'white' : c.toLowerCase() === '#000000' ? 'black' : 'custom');

/** Shared by the start screen and the canvas dialog. */
export function BackgroundPicker({ value, onChange }: { value: string; onChange: (c: string) => void }) {
  const kind = bgOf(value);
  return (
    <div className="form-inline">
      <Segmented<Bg>
        value={kind}
        onChange={(k) => onChange(k === 'white' ? '#ffffff' : k === 'black' ? '#000000' : k === 'transparent' ? TRANSPARENT : kind === 'custom' ? value : '#808080')}
        options={[
          { value: 'white', label: 'White' },
          { value: 'black', label: 'Black' },
          { value: 'transparent', label: 'Transparent' },
          { value: 'custom', label: 'Color' },
        ]}
      />
      {kind === 'custom' && <ColorField value={value} onChange={onChange} />}
    </div>
  );
}

/** Width and height with a preset list. */
export function SizePicker({ width, height, onChange }: { width: number; height: number; onChange: (w: number, h: number) => void }) {
  const preset = CANVAS_PRESETS.findIndex((p) => p.width === width && p.height === height);
  return (
    <>
      <Select<number> value={preset} onChange={(i) => i >= 0 && onChange(CANVAS_PRESETS[i].width, CANVAS_PRESETS[i].height)} options={[...CANVAS_PRESETS.map((p, i) => ({ value: i, label: p.label })), ...(preset < 0 ? [{ value: -1, label: 'Custom' }] : [])]} title="Size" />
      <div className="form-inline">
        <NumberField value={width} min={1} max={MAX_CANVAS} unit=" px" width={90} gesture={false} title="Width" onChange={(w) => onChange(Math.round(w), height)} />
        <span className="muted">×</span>
        <NumberField value={height} min={1} max={MAX_CANVAS} unit=" px" width={90} gesture={false} title="Height" onChange={(h) => onChange(width, Math.round(h))} />
        <Button small variant="ghost" icon="split" title="Swap width and height" onClick={() => onChange(height, width)} />
      </div>
    </>
  );
}

export function CanvasDialog({ close }: { close: () => void }) {
  const seq = useProject((p) => canvas(p));
  const [w, setW] = useState(seq?.settings.width ?? 1920);
  const [h, setH] = useState(seq?.settings.height ?? 1080);
  const [bg, setBg] = useState(seq?.settings.background ?? '#ffffff');
  if (!seq) return null;
  const apply = () => {
    actSeq('Canvas settings', (s) => {
      s.settings.width = w;
      s.settings.height = h;
      s.settings.background = bg;
    });
    close();
  };
  return (
    <Modal
      title="Canvas"
      onClose={close}
      width={460}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" onClick={apply}>
            Apply
          </Button>
        </>
      }
    >
      <div className="form">
        <label>Size</label>
        <div className="form-stack">
          <SizePicker width={w} height={h} onChange={(a, b) => { setW(a); setH(b); }} />
        </div>
        <label>Background</label>
        <BackgroundPicker value={bg} onChange={setBg} />
        <span />
        <p className="form-help">Layers stay centred when the size changes; nothing is cropped or resampled, so you can change it back at any time.</p>
      </div>
    </Modal>
  );
}

export function ExportImageDialog({ close }: { close: () => void }) {
  const seq = useProject((p) => canvas(p));
  const [format, setFormat] = useState<ImageFormat>('png');
  const [quality, setQuality] = useState(90);
  const [scale, setScale] = useState(1);
  const [busy, setBusy] = useState(false);
  if (!seq) return null;
  const f = FORMATS.find((x) => x.value === format)!;
  const w = Math.max(1, Math.round(seq.settings.width * scale));
  const h = Math.max(1, Math.round(seq.settings.height * scale));
  const run = async () => {
    setBusy(true);
    const out = await exportImage({ format, quality, scale });
    setBusy(false);
    if (out) close();
  };
  return (
    <Modal
      title="Export image"
      onClose={close}
      width={460}
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void run()} disabled={busy}>
            {busy ? 'Exporting…' : 'Export…'}
          </Button>
        </>
      }
    >
      <div className="form">
        <label>Format</label>
        <Segmented<ImageFormat> value={format} onChange={setFormat} options={FORMATS.map((x) => ({ value: x.value, label: x.label }))} />
        <label>Quality</label>
        <div className="form-inline">
          <NumberField value={quality} min={1} max={100} unit=" %" width={80} disabled={!f.lossy} onChange={(q) => setQuality(Math.round(q))} gesture={false} title="Quality" />
          <span className="muted">{f.lossy ? 'Higher keeps more detail and makes a larger file' : 'Lossless'}</span>
        </div>
        <label>Size</label>
        <div className="form-inline">
          <Select<number> value={scale} onChange={setScale} options={[1, 0.75, 0.5, 0.25].map((s) => ({ value: s, label: `${s * 100}%` }))} title="Size" />
          <span className="muted tnum">
            {w} × {h} px
          </span>
        </div>
        <span />
        <p className="form-help">
          {f.alpha ? (seq.settings.background === TRANSPARENT ? 'Transparent areas stay transparent.' : 'The canvas background is included.') : seq.settings.background === TRANSPARENT ? 'JPEG has no transparency, so transparent areas become white.' : 'The canvas background is included.'}
          {' '}Exports {store.state.name} as it looks in the canvas, with every visible layer.
        </p>
      </div>
    </Modal>
  );
}
