/** Color: serial grade nodes with wheels, primaries, curves, qualifier, window and LUT. */
import { useEffect, useRef, useState } from 'react';
import type { Draft } from 'immer';
import type { Clip, CurvePoint, GradeNode, RGBY, Sequence } from '@core/model';
import { defaultGradeNode } from '@core/factory';
import { sampleCurve } from '@core/curves';
import { clipEnd, clipsAt } from '@core/timeline';
import { trackedFrames } from '@core/tracking';
import { actSeq, useProject, useSequence } from '../state/project';
import { frameAt } from '../services/tracker';
import { useEditor, toast } from '../state/editor';
import { viewerEngine } from './Viewer';
import { baseName } from '../services/media';
import { Button, Checkbox, IconButton, NumberField, Segmented, Select, Slider, cx, contextMenu } from '../ui/controls';
import { Icon } from '../ui/Icon';

/**
 * The clip being graded is the one you are looking at: a selected clip under the
 * playhead, else the top visible clip under the playhead, else a selected video clip.
 */
function useGradeClip(seq: Sequence | null): Clip | null {
  const sel = useEditor((s) => s.selection);
  const playhead = useEditor((s) => s.playhead);
  if (!seq) return null;
  const selected = sel.map((id) => seq.clips[id]).filter((c): c is Clip => !!c?.video);
  const underPlayhead = selected.find((c) => c.start <= playhead && playhead < c.start + c.duration);
  if (underPlayhead) return underPlayhead;
  for (let i = seq.videoTracks.length - 1; i >= 0; i--) {
    const t = seq.videoTracks[i];
    if (t.muted) continue;
    const c = clipsAt(seq, playhead, [t.id]).find((x) => x.video && x.enabled);
    if (c) return c;
  }
  return selected[0] ?? null;
}

let gradeClipboard: GradeNode[] | null = null;

export function ColorPanel() {
  const seq = useSequence();
  const clip = useGradeClip(seq);
  const [nodeId, setNodeId] = useState<string | null>(null);
  const [highlight, setHighlight] = useState(false);
  const nodes = clip?.video?.grade.nodes ?? [];
  const node = nodes.find((n) => n.id === nodeId) ?? nodes[0] ?? null;
  useEffect(() => {
    viewerEngine('program')?.maskPreview(highlight && clip && node ? clip.id : null, highlight && node ? node.id : null);
  }, [highlight, clip?.id, node?.id]);
  useEffect(() => () => viewerEngine('program')?.maskPreview(null, null), []);

  if (!seq || !clip)
    return (
      <div className="panel color">
        <div className="panel-head">
          <span className="panel-title">Color</span>
        </div>
        <div className="viewer-empty">Move the playhead over a video clip, or select one, to grade it.</div>
      </div>
    );

  /** Edit the current node, creating the first node on demand. */
  const edit = (label: string, fn: (n: Draft<GradeNode>) => void, gesture?: string) => {
    let created: string | null = null;
    actSeq(
      label,
      (s) => {
        const g = s.clips[clip.id]?.video?.grade;
        if (!g) return;
        // Resolve against the live document: during a drag this closure can be stale,
        // and a node created by the first event must be reused by the next ones.
        let n = (node ? g.nodes.find((x) => x.id === node.id) : undefined) ?? g.nodes[0];
        if (!n) {
          const fresh = defaultGradeNode('Node 1');
          g.nodes.push(fresh);
          n = g.nodes[g.nodes.length - 1];
          created = fresh.id;
        }
        fn(n);
      },
      gesture ? { gesture } : {},
    );
    if (created) setNodeId(created);
  };
  const n = node ?? defaultGradeNode();
  const g = `grade-${clip.id}-${n.id}`;

  return (
    <div className="panel color">
      <div className="panel-head">
        <span className="panel-title">Color</span>
        <span className="panel-sub">{clip.name}</span>
        <span className="grow" />
        <Checkbox label="Grade on" checked={clip.video!.grade.enabled} onChange={(v) => actSeq(v ? 'Enable grade' : 'Bypass grade', (s) => void (s.clips[clip.id].video!.grade.enabled = v))} />
        <Button small variant="ghost" icon="copy" onClick={() => { gradeClipboard = structuredClone(nodes); toast('Grade copied', 'ok'); }} disabled={!nodes.length}>
          Copy grade
        </Button>
        <Button
          small
          variant="ghost"
          disabled={!gradeClipboard}
          onClick={() => {
            const targets = useEditor.getState().selection.filter((id) => seq.clips[id]?.video);
            const ids = targets.length ? targets : [clip.id];
            actSeq(ids.length > 1 ? `Paste grade to ${ids.length} clips` : 'Paste grade', (s) => {
              for (const id of ids) s.clips[id].video!.grade.nodes = structuredClone(gradeClipboard!).map((x) => ({ ...x, id: defaultGradeNode().id }));
            });
          }}
        >
          Paste grade
        </Button>
      </div>
      <div className="color-body">
        <NodeList clip={clip} nodes={nodes} current={node?.id ?? null} onSelect={setNodeId} />
        <div className="color-main">
          <div className="wheels">
            {(['lift', 'gamma', 'gain', 'offset'] as const).map((k) => (
              <Wheel key={k} label={k === 'lift' ? 'Lift' : k === 'gamma' ? 'Gamma' : k === 'gain' ? 'Gain' : 'Offset'} value={n[k]} onChange={(v) => edit(`${k} wheel`, (d) => void (d[k] = v), `${g}-${k}`)} />
            ))}
          </div>
          <div className="primaries">
            <Prim label="Exposure" v={n.exposure} min={-4} max={4} step={0.01} def={0} set={(v) => edit('Exposure', (d) => void (d.exposure = v), `${g}-exp`)} />
            <Prim label="Contrast" v={n.contrast} min={-100} max={100} def={0} set={(v) => edit('Contrast', (d) => void (d.contrast = v), `${g}-con`)} />
            <Prim label="Pivot" v={n.pivot} min={0} max={1} step={0.005} def={0.435} set={(v) => edit('Pivot', (d) => void (d.pivot = v), `${g}-piv`)} />
            <Prim label="Saturation" v={n.saturation} min={0} max={200} def={100} set={(v) => edit('Saturation', (d) => void (d.saturation = v), `${g}-sat`)} />
            <Prim label="Vibrance" v={n.vibrance} min={-100} max={100} def={0} set={(v) => edit('Vibrance', (d) => void (d.vibrance = v), `${g}-vib`)} />
            <Prim label="Temperature" v={n.temperature} min={-100} max={100} def={0} set={(v) => edit('Temperature', (d) => void (d.temperature = v), `${g}-tmp`)} />
            <Prim label="Tint" v={n.tint} min={-100} max={100} def={0} set={(v) => edit('Tint', (d) => void (d.tint = v), `${g}-tnt`)} />
            <Prim label="Highlights" v={n.highlights} min={-100} max={100} def={0} set={(v) => edit('Highlights', (d) => void (d.highlights = v), `${g}-hi`)} />
            <Prim label="Shadows" v={n.shadows} min={-100} max={100} def={0} set={(v) => edit('Shadows', (d) => void (d.shadows = v), `${g}-sh`)} />
            <Prim label="Whites" v={n.whites} min={-100} max={100} def={0} set={(v) => edit('Whites', (d) => void (d.whites = v), `${g}-wh`)} />
            <Prim label="Blacks" v={n.blacks} min={-100} max={100} def={0} set={(v) => edit('Blacks', (d) => void (d.blacks = v), `${g}-bl`)} />
            <Prim label="Node mix" v={n.mix * 100} min={0} max={100} def={100} set={(v) => edit('Node mix', (d) => void (d.mix = v / 100), `${g}-mix`)} />
          </div>
        </div>
        <CurvesEditor node={n} edit={edit} gesture={g} />
        <Secondary clip={clip} node={n} edit={edit} gesture={g} highlight={highlight} setHighlight={setHighlight} />
      </div>
    </div>
  );
}

function Prim({ label, v, min, max, step = 1, def, set }: { label: string; v: number; min: number; max: number; step?: number; def: number; set: (v: number) => void }) {
  return (
    <div className="prim">
      <span className="prim-label">{label}</span>
      <Slider value={v} min={min} max={max} onChange={set} defaultValue={def} bipolar={min < 0} />
      <NumberField value={v} min={min * 2} max={max * 2} step={step} onChange={set} defaultValue={def} width={54} gesture />
    </div>
  );
}

function NodeList({ clip, nodes, current, onSelect }: { clip: Clip; nodes: GradeNode[]; current: string | null; onSelect: (id: string) => void }) {
  return (
    <div className="nodes">
      <div className="nodes-head">
        <span>Nodes</span>
        <IconButton
          icon="plus"
          tip="Add a node after the current one"
          size={14}
          onClick={() => {
            const nn = defaultGradeNode(`Node ${nodes.length + 1}`);
            actSeq('Add node', (s) => {
              const list = s.clips[clip.id].video!.grade.nodes;
              const i = list.findIndex((x) => x.id === current);
              list.splice(i < 0 ? list.length : i + 1, 0, nn);
            });
            onSelect(nn.id);
          }}
        />
      </div>
      {nodes.length === 0 && <div className="insp-hint">Adjusting any control creates the first node.</div>}
      {nodes.map((n, i) => (
        <div
          key={n.id}
          className={cx('node', n.id === (current ?? nodes[0]?.id) && 'on', !n.enabled && 'off')}
          onClick={() => onSelect(n.id)}
          onContextMenu={(e) =>
            contextMenu(e, [
              { label: n.enabled ? 'Disable node' : 'Enable node', run: () => actSeq('Toggle node', (s) => void (s.clips[clip.id].video!.grade.nodes[i].enabled = !n.enabled)) },
              { label: 'Reset node', run: () => actSeq('Reset node', (s) => void (s.clips[clip.id].video!.grade.nodes[i] = { ...defaultGradeNode(n.label), id: n.id })) },
              { label: 'Move up', disabled: i === 0, run: () => actSeq('Reorder nodes', (s) => { const l = s.clips[clip.id].video!.grade.nodes; const [x] = l.splice(i, 1); l.splice(i - 1, 0, x); }) },
              { label: 'Move down', disabled: i === nodes.length - 1, run: () => actSeq('Reorder nodes', (s) => { const l = s.clips[clip.id].video!.grade.nodes; const [x] = l.splice(i, 1); l.splice(i + 1, 0, x); }) },
              { separator: true },
              { label: 'Delete node', danger: true, run: () => actSeq('Delete node', (s) => void s.clips[clip.id].video!.grade.nodes.splice(i, 1)) },
            ])
          }
        >
          <span className="node-idx tnum">{String(i + 1).padStart(2, '0')}</span>
          <span className="grow">{n.label}</span>
          <button
            type="button"
            className="node-toggle"
            data-tip={n.enabled ? 'Disable node' : 'Enable node'}
            onClick={(e) => {
              e.stopPropagation();
              actSeq(n.enabled ? 'Disable node' : 'Enable node', (s) => void (s.clips[clip.id].video!.grade.nodes[i].enabled = !n.enabled));
            }}
          >
            <Icon name={n.enabled ? 'eye' : 'eyeOff'} size={12} />
          </button>
        </div>
      ))}
    </div>
  );
}

// Wheel directions follow the vectorscope (R ≈ 103°, G ≈ 241°, B ≈ 347°) so a push
// towards a color on the wheel moves the trace towards it on the scope.
const DIRS: [number, number][] = [103, 241, 347].map((deg) => [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)]);
const RANGE = 0.3;
function puckToRgb(x: number, y: number): [number, number, number] {
  const k = (2 / 3) * RANGE;
  return DIRS.map(([dx, dy]) => (x * dx + y * dy) * k * 1.5) as [number, number, number];
}
function rgbToPuck(r: number, g: number, b: number): [number, number] {
  const m = (r + g + b) / 3;
  const v = [r - m, g - m, b - m];
  // least-squares inverse of puckToRgb
  let a11 = 0;
  let a12 = 0;
  let a22 = 0;
  let b1 = 0;
  let b2 = 0;
  const k = (2 / 3) * RANGE * 1.5;
  DIRS.forEach(([dx, dy], i) => {
    a11 += dx * dx * k * k;
    a12 += dx * dy * k * k;
    a22 += dy * dy * k * k;
    b1 += dx * k * v[i];
    b2 += dy * k * v[i];
  });
  const det = a11 * a22 - a12 * a12 || 1;
  return [(a22 * b1 - a12 * b2) / det, (a11 * b2 - a12 * b1) / det];
}

function Wheel({ label, value, onChange }: { label: string; value: RGBY; onChange: (v: RGBY) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [px, py] = rgbToPuck(value.r, value.g, value.b);
  const size = 112;
  useEffect(() => {
    const c = ref.current!;
    const dpr = window.devicePixelRatio || 1;
    c.width = size * dpr;
    c.height = size * dpr;
    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const r = size / 2 - 4;
    const cx0 = size / 2;
    const cy0 = size / 2;
    g.clearRect(0, 0, size, size);
    // muted hue ring
    for (let a = 0; a < 360; a += 2) {
      g.strokeStyle = `hsla(${(a + 90 + 13) % 360}, 45%, 50%, 0.55)`;
      g.lineWidth = 3;
      g.beginPath();
      g.arc(cx0, cy0, r, (-a * Math.PI) / 180, (-(a + 2.5) * Math.PI) / 180, true);
      g.stroke();
    }
    g.fillStyle = '#1a1a1a';
    g.beginPath();
    g.arc(cx0, cy0, r - 2, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.08)';
    g.beginPath();
    g.moveTo(cx0 - r + 4, cy0);
    g.lineTo(cx0 + r - 4, cy0);
    g.moveTo(cx0, cy0 - r + 4);
    g.lineTo(cx0, cy0 + r - 4);
    g.stroke();
    const x = cx0 + px * (r - 6);
    const y = cy0 - py * (r - 6);
    g.strokeStyle = 'rgba(255,255,255,0.35)';
    g.beginPath();
    g.moveTo(cx0, cy0);
    g.lineTo(x, y);
    g.stroke();
    g.fillStyle = '#f2f2f2';
    g.beginPath();
    g.arc(x, y, 4, 0, Math.PI * 2);
    g.fill();
  }, [px, py]);
  const drag = (e: React.PointerEvent) => {
    if (e.detail > 1) return;
    const c = ref.current!;
    c.setPointerCapture(e.pointerId);
    const rect = c.getBoundingClientRect();
    const r = rect.width / 2 - 10;
    const start = { x: e.clientX, y: e.clientY, px, py };
    const mv = (ev: PointerEvent) => {
      const f = ev.shiftKey ? 0.15 : 0.5;
      let nx = start.px + ((ev.clientX - start.x) / r) * f;
      let ny = start.py - ((ev.clientY - start.y) / r) * f;
      const len = Math.hypot(nx, ny);
      if (len > 1) {
        nx /= len;
        ny /= len;
      }
      const [rr, gg, bb] = puckToRgb(nx, ny);
      onChange({ r: rr, g: gg, b: bb, y: value.y });
    };
    const up = () => {
      c.removeEventListener('pointermove', mv);
      c.removeEventListener('pointerup', up);
    };
    c.addEventListener('pointermove', mv);
    c.addEventListener('pointerup', up);
  };
  return (
    <div className="wheel">
      <div className="wheel-head">
        <span>{label}</span>
        <IconButton icon="undo" tip={`Reset ${label.toLowerCase()}`} size={12} onClick={() => onChange({ r: 0, g: 0, b: 0, y: 0 })} />
      </div>
      <canvas ref={ref} style={{ width: size, height: size }} onPointerDown={drag} onDoubleClick={() => onChange({ r: 0, g: 0, b: 0, y: value.y })} data-tip="Drag to shift color (Shift = fine). Double-click to reset." />
      <div className="wheel-y">
        <Slider value={value.y} min={-0.5} max={0.5} onChange={(y) => onChange({ ...value, y })} defaultValue={0} bipolar />
      </div>
      <div className="wheel-vals tnum">
        <span className="r">{value.r.toFixed(2)}</span>
        <span className="g">{value.g.toFixed(2)}</span>
        <span className="b">{value.b.toFixed(2)}</span>
        <span>{value.y.toFixed(2)}</span>
      </div>
    </div>
  );
}

type CurveKey = 'master' | 'r' | 'g' | 'b' | 'hueVsHue' | 'hueVsSat' | 'lumVsSat';
const CURVE_COLORS: Record<CurveKey, string> = { master: '#e6e6e6', r: '#e0605a', g: '#5ec27a', b: '#5f8fe6', hueVsHue: '#e6e6e6', hueVsSat: '#e6e6e6', lumVsSat: '#e6e6e6' };

export function CurvesEditor({ node, edit, gesture }: { node: GradeNode; edit: (label: string, fn: (n: Draft<GradeNode>) => void, gesture?: string) => void; gesture: string }) {
  const [key, setKey] = useState<CurveKey>('master');
  const ref = useRef<HTMLCanvasElement>(null);
  const isHue = key === 'hueVsHue' || key === 'hueVsSat' || key === 'lumVsSat';
  const points: CurvePoint[] = isHue ? (node[key as 'hueVsHue'] ?? []) : node.curves[key as 'master'];
  const setPts = (pts: CurvePoint[], g?: string) =>
    edit('Curve', (n) => {
      if (isHue) (n as unknown as Record<string, CurvePoint[]>)[key] = pts;
      else n.curves[key as 'master'] = pts;
    }, g);
  useEffect(() => {
    const c = ref.current!;
    const dpr = window.devicePixelRatio || 1;
    const W = c.clientWidth;
    const H = c.clientHeight;
    c.width = Math.round(W * dpr);
    c.height = Math.round(H * dpr);
    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#141414';
    g.fillRect(0, 0, W, H);
    if (isHue && key !== 'lumVsSat') {
      const grad = g.createLinearGradient(0, 0, W, 0);
      for (let i = 0; i <= 6; i++) grad.addColorStop(i / 6, `hsla(${i * 60}, 55%, 45%, 0.35)`);
      g.fillStyle = grad;
      g.fillRect(0, H - 6, W, 6);
    }
    g.strokeStyle = 'rgba(255,255,255,0.07)';
    for (let i = 1; i < 4; i++) {
      g.beginPath();
      g.moveTo((W * i) / 4, 0);
      g.lineTo((W * i) / 4, H);
      g.moveTo(0, (H * i) / 4);
      g.lineTo(W, (H * i) / 4);
      g.stroke();
    }
    g.strokeStyle = 'rgba(255,255,255,0.15)';
    g.beginPath();
    if (isHue) {
      g.moveTo(0, H / 2);
      g.lineTo(W, H / 2);
    } else {
      g.moveTo(0, H);
      g.lineTo(W, 0);
    }
    g.stroke();
    const samples = sampleCurve(points, 256, isHue ? { periodic: key !== 'lumVsSat', neutral: 0.5 } : {});
    g.strokeStyle = CURVE_COLORS[key];
    g.lineWidth = 1.5;
    g.beginPath();
    for (let i = 0; i < 256; i++) {
      const x = (i / 255) * W;
      const y = H - samples[i] * H;
      if (i) g.lineTo(x, y);
      else g.moveTo(x, y);
    }
    g.stroke();
    for (const [px, py] of points) {
      g.fillStyle = '#f2f2f2';
      g.fillRect(px * W - 3, H - py * H - 3, 6, 6);
    }
  }, [points, key, isHue]);

  const toPt = (e: { clientX: number; clientY: number }): CurvePoint => {
    const r = ref.current!.getBoundingClientRect();
    return [Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height))];
  };
  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const c = ref.current!;
    const r = c.getBoundingClientRect();
    const p = toPt(e);
    let pts: CurvePoint[] = points.length ? points.map((x) => [...x] as CurvePoint) : isHue ? [] : [[0, 0], [1, 1]];
    let idx = pts.findIndex(([x, y]) => Math.abs(x - p[0]) * r.width < 8 && Math.abs(y - p[1]) * r.height < 8);
    if (idx < 0) {
      // new point on the curve under the pointer
      const s = sampleCurve(pts, 256, isHue ? { periodic: key !== 'lumVsSat', neutral: 0.5 } : {});
      pts.push([p[0], s[Math.round(p[0] * 255)]]);
      pts.sort((a, b) => a[0] - b[0]);
      idx = pts.findIndex((x) => x[0] === p[0]);
    }
    const g = `${gesture}-curve-${key}-${Date.now()}`;
    setPts(pts, g);
    c.setPointerCapture(e.pointerId);
    const mv = (ev: PointerEvent) => {
      const q = toPt(ev);
      const prev = pts[idx - 1]?.[0] ?? 0;
      const next = pts[idx + 1]?.[0] ?? 1;
      const endpoint = !isHue && (idx === 0 || idx === pts.length - 1);
      const x = endpoint ? pts[idx][0] : Math.max(prev + 0.01, Math.min(next - 0.01, q[0]));
      pts = pts.map((pt, i) => (i === idx ? [x, q[1]] : pt));
      setPts(pts, g);
    };
    const up = () => {
      c.removeEventListener('pointermove', mv);
      c.removeEventListener('pointerup', up);
    };
    c.addEventListener('pointermove', mv);
    c.addEventListener('pointerup', up);
  };
  const removeAt = (e: React.MouseEvent) => {
    e.preventDefault();
    const r = ref.current!.getBoundingClientRect();
    const p = toPt(e);
    const idx = points.findIndex(([x, y]) => Math.abs(x - p[0]) * r.width < 8 && Math.abs(y - p[1]) * r.height < 8);
    if (idx < 0) return;
    if (!isHue && (idx === 0 || idx === points.length - 1)) return;
    setPts(points.filter((_, i) => i !== idx));
  };
  return (
    <div className="curves">
      <div className="curves-head">
        <Segmented
          value={key}
          onChange={setKey}
          options={[
            { value: 'master', label: 'Y' },
            { value: 'r', label: 'R' },
            { value: 'g', label: 'G' },
            { value: 'b', label: 'B' },
            { value: 'hueVsHue', label: 'Hue/Hue', tip: 'Hue vs hue' },
            { value: 'hueVsSat', label: 'Hue/Sat', tip: 'Hue vs saturation' },
            { value: 'lumVsSat', label: 'Lum/Sat', tip: 'Luminance vs saturation' },
          ]}
        />
        <IconButton icon="undo" tip="Reset this curve" size={12} onClick={() => setPts([])} />
      </div>
      <canvas ref={ref} className="curve-canvas" onPointerDown={onDown} onContextMenu={removeAt} onDoubleClick={removeAt} data-tip="Click to add a point, drag to shape, right-click to remove" />
    </div>
  );
}

function Secondary({ clip, node, edit, gesture, highlight, setHighlight }: { clip: Clip; node: GradeNode; edit: (label: string, fn: (n: Draft<GradeNode>) => void, gesture?: string) => void; gesture: string; highlight: boolean; setHighlight: (v: boolean) => void }) {
  const playhead = useEditor((s) => s.playhead);
  const media = useProject((p) => (clip.mediaId ? p.media[clip.mediaId] : undefined));
  const trackers = clip.video?.trackers ?? [];
  const [tab, setTab] = useState<'qualifier' | 'window' | 'lut'>('qualifier');
  const q = node.qualifier;
  const w = node.window;
  const qs = (k: keyof typeof q, v: number | boolean) => edit('Qualifier', (n) => void ((n.qualifier as Record<string, number | boolean>)[k] = v), `${gesture}-q-${k}`);
  const ws = (k: keyof typeof w, v: number | boolean | string) => edit('Window', (n) => void ((n.window as unknown as Record<string, number | boolean | string>)[k] = v), `${gesture}-w-${k}`);
  return (
    <div className="secondary">
      <div className="curves-head">
        <Segmented value={tab} onChange={setTab} options={[{ value: 'qualifier', label: 'Qualifier' }, { value: 'window', label: 'Window' }, { value: 'lut', label: 'LUT' }]} />
      </div>
      {tab === 'qualifier' && (
        <div className="sec-body">
          <div className="form-inline">
            <Checkbox label="Limit this node to a color range" checked={q.enabled} onChange={(v) => qs('enabled', v)} />
          </div>
          <div className="form-inline">
            <Checkbox label="Show matte" checked={highlight} onChange={setHighlight} disabled={!q.enabled && !w.enabled} />
            <Checkbox label="Invert" checked={q.invert} onChange={(v) => qs('invert', v)} disabled={!q.enabled} />
          </div>
          <Prim label="Hue" v={q.hueCenter} min={0} max={360} def={0} set={(v) => qs('hueCenter', v)} />
          <Prim label="Hue width" v={q.hueWidth} min={1} max={360} def={60} set={(v) => qs('hueWidth', v)} />
          <Prim label="Hue soft" v={q.hueSoft} min={0} max={180} def={20} set={(v) => qs('hueSoft', v)} />
          <Prim label="Sat low" v={q.satLow} min={0} max={1} step={0.01} def={0} set={(v) => qs('satLow', v)} />
          <Prim label="Sat high" v={q.satHigh} min={0} max={1} step={0.01} def={1} set={(v) => qs('satHigh', v)} />
          <Prim label="Lum low" v={q.lumLow} min={0} max={1} step={0.01} def={0} set={(v) => qs('lumLow', v)} />
          <Prim label="Lum high" v={q.lumHigh} min={0} max={1} step={0.01} def={1} set={(v) => qs('lumHigh', v)} />
          <Prim label="Softness" v={q.soft} min={0} max={0.5} step={0.01} def={0.1} set={(v) => qs('soft', v)} />
        </div>
      )}
      {tab === 'window' && (
        <div className="sec-body">
          <div className="form-inline">
            <Checkbox label="Limit this node to a shape" checked={w.enabled} onChange={(v) => ws('enabled', v)} />
            <Select value={w.shape} options={[{ value: 'ellipse', label: 'Ellipse' }, { value: 'rect', label: 'Rectangle' }]} onChange={(v) => ws('shape', v)} />
            <Checkbox label="Invert" checked={w.invert} onChange={(v) => ws('invert', v)} />
          </div>
          <Prim label="Center X" v={w.x} min={-1} max={1} step={0.005} def={0} set={(v) => ws('x', v)} />
          <Prim label="Center Y" v={w.y} min={-1} max={1} step={0.005} def={0} set={(v) => ws('y', v)} />
          <Prim label="Width" v={w.w} min={0.01} max={2} step={0.005} def={0.5} set={(v) => ws('w', v)} />
          <Prim label="Height" v={w.h} min={0.01} max={2} step={0.005} def={0.5} set={(v) => ws('h', v)} />
          <Prim label="Rotation" v={w.rotation} min={-180} max={180} def={0} set={(v) => ws('rotation', v)} />
          <Prim label="Feather" v={w.feather} min={0} max={1} step={0.005} def={0.15} set={(v) => ws('feather', v)} />
          {media?.kind === 'video' && (
            <div className="form-inline win-follow">
              <span className="win-follow-label">Follow</span>
              <Select<string>
                value={w.follow?.tracker ?? ''}
                disabled={!trackers.length}
                options={[{ value: '', label: trackers.length ? 'Nothing, stay put' : 'No trackers on this clip' }, ...trackers.map((t) => ({ value: t.id, label: t.name }))]}
                onChange={(v) =>
                  edit(v ? 'Window follows tracker' : 'Window stops following', (n) => {
                    if (!v) {
                      delete n.window.follow;
                      return;
                    }
                    // The window is where it's drawn now, at the frame on screen.
                    const on = playhead >= clip.start && playhead < clipEnd(clip);
                    const tr = trackers.find((t) => t.id === v)!;
                    const from = on ? frameAt(clip, media, playhead) : (trackedFrames(tr)[0] ?? 0);
                    n.window.follow = { tracker: v, from, scale: n.window.follow?.scale ?? true, rotation: n.window.follow?.rotation ?? true };
                  })
                }
              />
              {w.follow && <Checkbox label="Scale" checked={w.follow.scale} onChange={(v) => edit('Window follows scale', (n) => void (n.window.follow && (n.window.follow.scale = v)))} />}
              {w.follow && <Checkbox label="Rotation" checked={w.follow.rotation} onChange={(v) => edit('Window follows rotation', (n) => void (n.window.follow && (n.window.follow.rotation = v)))} />}
            </div>
          )}
          {media?.kind === 'video' && !trackers.length && <div className="insp-hint">To make the window follow something, add a tracker in the Inspector’s Tracking section and track it.</div>}
        </div>
      )}
      {tab === 'lut' && (
        <div className="sec-body">
          <div className="form-inline">
            <Button
              small
              icon="folderOpen"
              onClick={async () => {
                const [f] = await window.veyra.dialog.openFiles({ title: 'Choose a 3D LUT', filters: [{ name: 'Cube LUT', extensions: ['cube'] }] });
                if (f) edit('Apply LUT', (n) => void (n.lut = { path: f, name: baseName(f), intensity: n.lut?.intensity ?? 100 }));
              }}
            >
              {node.lut ? node.lut.name : 'Choose .cube file'}
            </Button>
            {node.lut && (
              <Button small variant="ghost" onClick={() => edit('Remove LUT', (n) => void delete n.lut)}>
                Remove
              </Button>
            )}
          </div>
          {node.lut && <Prim label="Intensity" v={node.lut.intensity} min={0} max={100} def={100} set={(v) => edit('LUT intensity', (n) => void (n.lut!.intensity = v), `${gesture}-lut`)} />}
          <p className="insp-hint">LUTs are applied in this node after its primary corrections.</p>
        </div>
      )}
    </div>
  );
}


