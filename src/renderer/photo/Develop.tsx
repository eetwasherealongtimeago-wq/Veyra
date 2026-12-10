/**
 * Develop workspace: photographic adjustments for the selected layer, laid out the way
 * photographers work (white balance, tone, presence, curve, detail, effects). Every slider edits
 * the layer's first grade node or one of its effects, so the same settings show in Properties and
 * the Color panel, render on export, and undo like any other change. With an adjustment layer
 * selected the settings apply to everything below it.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Draft } from 'immer';
import { canvas, layerOfClip, layers } from '@core/photo';
import { createEffect } from '@core/effects';
import { defaultGradeNode } from '@core/factory';

import type { Clip, Effect, GradeNode } from '@core/model';
import { actSeq, store, useProject } from '../state/project';
import { useEditor } from '../state/editor';
import { addLayer } from '@core/photo';
import { Button, Checkbox, NumberField, Slider, cx } from '../ui/controls';
import { Icon } from '../ui/Icon';
import { viewerEngine } from '../panels/Viewer';
import { CurvesEditor } from '../panels/Color';

type NodeKey = 'temperature' | 'tint' | 'exposure' | 'contrast' | 'highlights' | 'shadows' | 'whites' | 'blacks' | 'vibrance' | 'saturation';

interface FxSlider {
  fx: string;
  key: string;
  label: string;
  min: number;
  max: number;
  step?: number;
  /** Value of the slider when the effect isn't on the layer (no change to the picture). */
  off: number;
  unit?: string;
}

const DETAIL: FxSlider[] = [
  { fx: 'sharpen', key: 'amount', label: 'Sharpening', min: 0, max: 150, off: 0 },
  { fx: 'sharpen', key: 'radius', label: 'Radius', min: 0.3, max: 5, step: 0.1, off: 1.5, unit: ' px' },
];
const EFFECTS: FxSlider[] = [
  { fx: 'vignette', key: 'amount', label: 'Vignette', min: -100, max: 100, off: 0 },
  { fx: 'vignette', key: 'size', label: 'Midpoint', min: 0, max: 1.5, step: 0.01, off: 0.55 },
  { fx: 'vignette', key: 'feather', label: 'Feather', min: 0, max: 1, step: 0.01, off: 0.5 },
  { fx: 'vignette', key: 'roundness', label: 'Roundness', min: 0, max: 1, step: 0.01, off: 1 },
  { fx: 'grain', key: 'amount', label: 'Grain', min: 0, max: 100, off: 0 },
  { fx: 'grain', key: 'size', label: 'Grain size', min: 1, max: 8, step: 0.1, off: 1.5 },
];
const OPTICS: FxSlider[] = [{ fx: 'lensDistortion', key: 'amount', label: 'Distortion', min: -1, max: 1, step: 0.01, off: 0 }];

/** The effect sliders that, at these values, leave the picture unchanged (the effect can be dropped). */
const NEUTRAL: Record<string, (e: Effect) => boolean> = {
  sharpen: (e) => Number(e.params.amount.value) === 0,
  vignette: (e) => Number(e.params.amount.value) === 0,
  grain: (e) => Number(e.params.amount.value) === 0,
  lensDistortion: (e) => Number(e.params.amount.value) === 0,
};

function useTarget(): Clip | null {
  const sel = useEditor((s) => s.selection);
  return useProject((p) => {
    const seq = canvas(p);
    const id = sel[0];
    const l = seq && id ? layerOfClip(seq, id) : null;
    return l?.clip?.video ? l.clip : null;
  });
}

export function DevelopPanel() {
  const clip = useTarget();
  const hasLayers = useProject((p) => {
    const seq = canvas(p);
    return !!seq && layers(seq).length > 0;
  });
  return (
    <div className="panel develop">
      <div className="panel-head">
        <span className="panel-title">Develop</span>
        {clip && <span className="panel-sub">{clip.name}</span>}
        <span className="grow" />
        {clip && <DevelopToggle clip={clip} />}
      </div>
      <div className="develop-scroll">
        <Histogram />
        {clip ? (
          <DevelopControls clip={clip} />
        ) : (
          <div className="develop-empty">
            <p>{hasLayers ? 'Select a layer to develop it, or develop the whole picture with an adjustment layer on top.' : 'Add an image to the canvas, then develop it here.'}</p>
            {hasLayers && (
              <Button icon="adjust" onClick={developWholePicture}>
                Develop the whole picture
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** An adjustment layer named Develop on top of every layer, selected. */
function developWholePicture() {
  let id: string | null = null;
  actSeq('Add develop layer', (s) => {
    const top = layers(s)[0];
    id = addLayer(s, { kind: 'adjustment' }, top?.track.id ?? null);
    const c = s.clips[id];
    c.name = 'Develop';
    s.videoTracks.find((t) => t.id === c.trackId)!.name = 'Develop';
  });
  if (id) useEditor.setState({ selection: [id], selectedTransition: null });
}

function DevelopToggle({ clip }: { clip: Clip }) {
  const on = clip.video!.grade.enabled;
  return <Checkbox label="On" title="Show the picture with or without these settings" checked={on} onChange={(v) => actSeq(v ? 'Develop on' : 'Develop off', (s) => void (s.clips[clip.id].video!.grade.enabled = v))} />;
}

function DevelopControls({ clip }: { clip: Clip }) {
  const node = clip.video!.grade.nodes[0] ?? defaultGradeNode('Node 1');
  const g = `develop-${clip.id}`;
  /** Edit the first grade node, adding it on the first change. */
  const edit = (label: string, fn: (n: Draft<GradeNode>) => void, gesture?: string) =>
    actSeq(
      label,
      (s) => {
        const grade = s.clips[clip.id]?.video?.grade;
        if (!grade) return;
        if (!grade.nodes.length) grade.nodes.push(defaultGradeNode('Node 1'));
        fn(grade.nodes[0]);
      },
      gesture ? { gesture } : {},
    );
  const n = (key: NodeKey, label: string, min: number, max: number, def: number, step = 1) => (
    <DevRow key={key} label={label} value={node[key]} min={min} max={max} def={def} step={step} set={(v) => edit(label, (d) => void (d[key] = v), `${g}-${key}`)} />
  );
  const resetBasic = () =>
    edit('Reset basic', (d) => {
      const z = defaultGradeNode();
      for (const k of ['temperature', 'tint', 'exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'vibrance', 'saturation'] as NodeKey[]) d[k] = z[k];
    });
  return (
    <>
      <Section title="White balance" onReset={resetBasic}>
        {n('temperature', 'Temperature', -100, 100, 0)}
        {n('tint', 'Tint', -100, 100, 0)}
      </Section>
      <Section title="Tone">
        {n('exposure', 'Exposure', -4, 4, 0, 0.01)}
        {n('contrast', 'Contrast', -100, 100, 0)}
        {n('highlights', 'Highlights', -100, 100, 0)}
        {n('shadows', 'Shadows', -100, 100, 0)}
        {n('whites', 'Whites', -100, 100, 0)}
        {n('blacks', 'Blacks', -100, 100, 0)}
      </Section>
      <Section title="Presence">
        {n('vibrance', 'Vibrance', -100, 100, 0)}
        {n('saturation', 'Saturation', 0, 200, 100)}
      </Section>
      <Section title="Tone curve" closed>
        <div className="develop-curves">
          <CurvesEditor node={node} edit={edit} gesture={`${g}-curve`} />
        </div>
      </Section>
      <Section title="Detail" closed>
        {DETAIL.map((s) => (
          <FxRow key={s.fx + s.key} clip={clip} s={s} />
        ))}
      </Section>
      <Section title="Effects" closed>
        {EFFECTS.map((s) => (
          <FxRow key={s.fx + s.key} clip={clip} s={s} />
        ))}
      </Section>
      <Section title="Lens" closed>
        {OPTICS.map((s) => (
          <FxRow key={s.fx + s.key} clip={clip} s={s} />
        ))}
      </Section>
    </>
  );
}

function Section({ title, closed, onReset, children }: { title: string; closed?: boolean; onReset?: () => void; children: ReactNode }) {
  const [open, setOpen] = useState(!closed);
  return (
    <section className={cx('dev-sec', open && 'open')}>
      <header>
        <button type="button" className="dev-sec-head" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} />
          <span>{title}</span>
        </button>
        {onReset && (
          <button type="button" className="dev-reset" onClick={onReset} data-tip="Reset white balance, tone and presence">
            Reset
          </button>
        )}
      </header>
      {open && <div className="dev-sec-body">{children}</div>}
    </section>
  );
}

function DevRow({ label, value, min, max, def, step = 1, unit, set }: { label: string; value: number; min: number; max: number; def: number; step?: number; unit?: string; set: (v: number) => void }) {
  const changed = Math.abs(value - def) > 1e-9;
  return (
    <div className={cx('dev-row', changed && 'changed')}>
      <span className="dev-label" onDoubleClick={() => set(def)} data-tip="Double-click to reset">
        {label}
      </span>
      <Slider value={value} min={min} max={max} onChange={set} defaultValue={def} bipolar={min < 0} step={step} />
      <NumberField value={value} min={min} max={max} step={step} precision={step < 1 ? (step < 0.1 ? 2 : 1) : 0} unit={unit} onChange={set} defaultValue={def} width={58} gesture />
    </div>
  );
}

function FxRow({ clip, s }: { clip: Clip; s: FxSlider }) {
  const fx = clip.video!.effects.find((e) => e.type === s.fx);
  const value = fx ? Number(fx.params[s.key]?.value ?? s.off) : s.off;
  const set = (v: number) =>
    actSeq(
      s.label,
      (d) => {
        const vp = d.clips[clip.id]?.video;
        if (!vp) return;
        let e = vp.effects.find((x) => x.type === s.fx);
        if (!e) {
          vp.effects.push(createEffect(s.fx));
          e = vp.effects[vp.effects.length - 1];
          // the effect's own default would change the picture: start from "no change"
          for (const o of [...DETAIL, ...EFFECTS, ...OPTICS]) if (o.fx === s.fx && e.params[o.key]) e.params[o.key].value = o.off;
        }
        e.params[s.key].value = v;
        // drop an effect that no longer does anything, so it doesn't cost render time
        if (NEUTRAL[s.fx]?.(e as Effect)) vp.effects = vp.effects.filter((x) => x !== e);
      },
      { gesture: `develop-${clip.id}-${s.fx}-${s.key}` },
    );
  return <DevRow label={s.label} value={value} min={s.min} max={s.max} def={s.off} step={s.step} unit={s.unit} set={set} />;
}

// ─── histogram ─────────────────────────────────────────────────────────────

/** RGB histogram of the picture as shown, recomputed shortly after each change. */
function Histogram() {
  const ref = useRef<HTMLCanvasElement>(null);
  const [bins, setBins] = useState<Uint32Array[] | null>(null);
  const [clip, setClip] = useState<{ lo: number; hi: number } | null>(null);
  const state = useProject((p) => p);
  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      const seq = canvas(store.state);
      const e = viewerEngine('program');
      if (!seq || !e) return;
      const bmp = await e.grab(0, Math.min(480, seq.settings.width), seq.id).catch(() => null);
      if (!bmp || cancelled) return bmp?.close();
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const g = c.getContext('2d', { willReadFrequently: true })!;
      g.drawImage(bmp, 0, 0);
      bmp.close();
      const d = g.getImageData(0, 0, c.width, c.height).data;
      const h = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
      let lo = 0;
      let hi = 0;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 8) continue;
        h[0][d[i]]++;
        h[1][d[i + 1]]++;
        h[2][d[i + 2]]++;
        if (d[i] === 0 && d[i + 1] === 0 && d[i + 2] === 0) lo++;
        if (d[i] === 255 || d[i + 1] === 255 || d[i + 2] === 255) hi++;
        n++;
      }
      if (cancelled) return;
      setBins(h);
      setClip(n ? { lo: lo / n, hi: hi / n } : null);
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [state]);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    const W = Math.round(c.clientWidth * dpr);
    const H = Math.round(c.clientHeight * dpr);
    c.width = W;
    c.height = H;
    const g = c.getContext('2d')!;
    g.clearRect(0, 0, W, H);
    if (!bins) return;
    // scale to the tallest bin away from the ends, so clipped pixels don't flatten the rest
    let max = 1;
    for (const ch of bins) for (let i = 2; i < 254; i++) max = Math.max(max, ch[i]);
    g.globalCompositeOperation = 'lighter';
    const colors = ['rgba(224,96,90,0.75)', 'rgba(94,194,122,0.75)', 'rgba(95,143,230,0.75)'];
    bins.forEach((ch, k) => {
      g.fillStyle = colors[k];
      g.beginPath();
      g.moveTo(0, H);
      for (let i = 0; i < 256; i++) g.lineTo((i / 255) * W, H - Math.min(1, Math.sqrt(ch[i] / max)) * (H - 2));
      g.lineTo(W, H);
      g.closePath();
      g.fill();
    });
  }, [bins]);
  const pct = (x: number) => (x >= 0.001 ? `${(x * 100).toFixed(x < 0.1 ? 1 : 0)} %` : 'none');
  return (
    <div className="dev-hist">
      <canvas ref={ref} aria-label="Histogram" />
      {clip && (
        <div className="dev-hist-foot tnum">
          <span className={cx(clip.lo >= 0.005 && 'warn')} data-tip="Pixels at pure black">
            Black {pct(clip.lo)}
          </span>
          <span className={cx(clip.hi >= 0.005 && 'warn')} data-tip="Pixels with a channel at full brightness">
            Clipped {pct(clip.hi)}
          </span>
        </div>
      )}
    </div>
  );
}
