/**
 * The active tracker's box on the program viewer: drag inside to put it on what to track, drag a
 * corner to size it. The path it tracked shows as a line through the nearby frames. Shown while
 * its clip is selected and the playhead is on it.
 */
import type { PointerEvent as ReactPointerEvent } from 'react';
import { clipEnd } from '@core/timeline';
import { trackedFrames, trackerSample } from '@core/tracking';
import { store, useProject } from '../state/project';
import { useEditor } from '../state/editor';
import { frameAt, placeTracker, resizeTracker, useTrackerUi } from '../services/tracker';
import { layerMapping, type Pt } from './TransformOverlay';

/** The tracker being edited, when its clip is selected and under the playhead. */
export function useActiveTracker() {
  const active = useTrackerUi((s) => s.active);
  const selection = useEditor((s) => s.selection);
  const playhead = useEditor((s) => s.playhead);
  const project = useProject((p) => p);
  if (!active || !selection.includes(active.clipId)) return null;
  const seq = project.activeSequenceId ? project.sequences[project.activeSequenceId] : null;
  const clip = seq?.clips[active.clipId];
  const m = clip?.mediaId ? project.media[clip.mediaId] : undefined;
  const t = clip?.video?.trackers?.find((x) => x.id === active.id);
  if (!seq || !clip || !m || !t || playhead < clip.start || playhead >= clipEnd(clip)) return null;
  return { project, seq, clip, m, t, lt: playhead - clip.start, frame: frameAt(clip, m, playhead) };
}

export function TrackerOverlay({ rect }: { rect: { x: number; y: number; w: number; h: number } }) {
  const a = useActiveTracker();
  const tracking = useEditor((s) => !!a && s.jobs[`track-${a.t.id}`]?.state === 'running');
  if (!a || rect.w <= 0) return null;
  const { project, seq, clip, t, lt, frame } = a;
  const map = layerMapping(project, seq, clip, lt);
  const s = trackerSample(t, frame);
  if (!map || !s) return null;
  const { w: nw, h: nh } = map.n;
  const dpr = window.devicePixelRatio || 1;
  const k = rect.w / dpr / seq.settings.width;
  const toScreen = ([x, y]: Pt): Pt => [rect.x / dpr + (seq.settings.width / 2 + x) * k, rect.y / dpr + (seq.settings.height / 2 + y) * k];
  const fromScreen = ([x, y]: Pt): Pt => map.inv([(x - rect.x / dpr) / k - seq.settings.width / 2, (y - rect.y / dpr) / k - seq.settings.height / 2]);
  // Box corners in the layer's pixels, then on screen.
  const cx = s.x * nw;
  const cy = s.y * nh;
  const hw = (t.w * nw * s.scale) / 2;
  const hh = (t.h * nh * s.scale) / 2;
  const c = Math.cos(s.angle);
  const n = Math.sin(s.angle);
  const local = (u: number, v: number): Pt => [cx + c * u - n * v, cy + n * u + c * v];
  const corners = [local(-hw, -hh), local(hw, -hh), local(hw, hh), local(-hw, hh)].map((p) => toScreen(map.fwd(p)));
  const centre = toScreen(map.fwd([cx, cy]));
  // The tracked path through the nearby frames, in this frame's layout.
  const path = trackedFrames(t)
    .filter((f) => Math.abs(f - frame) <= 45)
    .map((f) => toScreen(map.fwd([t.samples[f][0] * nw, t.samples[f][1] * nh])));
  const editable = !tracking;

  const begin = (e: ReactPointerEvent<SVGElement>, corner: number | null) => {
    if (e.button !== 0 || !editable) return;
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const box = (el.ownerSVGElement ?? (el as unknown as SVGSVGElement)).getBoundingClientRect();
    const at = (ev: { clientX: number; clientY: number }) => fromScreen([ev.clientX - box.left, ev.clientY - box.top]);
    const p0 = at(e);
    let gesture: string | null = null;
    const move = (ev: PointerEvent) => {
      if (!gesture) gesture = store.beginGesture();
      const p = at(ev);
      if (corner == null) {
        placeTracker(clip.id, t.id, frame, (cx + p[0] - p0[0]) / nw, (cy + p[1] - p0[1]) / nh, gesture);
      } else {
        // Size from the pointer's distance to the centre along the box's own axes.
        const dx = p[0] - cx;
        const dy = p[1] - cy;
        const u = Math.abs(c * dx + n * dy);
        const v = Math.abs(-n * dx + c * dy);
        resizeTracker(clip.id, t.id, frame, (2 * Math.max(4, u)) / nw, (2 * Math.max(4, v)) / nh, gesture);
      }
    };
    const up = () => {
      el.removeEventListener('pointermove', move as EventListener);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      if (gesture) store.endGesture();
    };
    el.addEventListener('pointermove', move as EventListener);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  return (
    <svg className="trk-overlay">
      {path.length > 1 && <polyline className="trk-path" points={path.map((p) => p.join(',')).join(' ')} />}
      <polygon className="trk-box" points={corners.map((p) => p.join(',')).join(' ')} onPointerDown={(e) => begin(e, null)} data-tip={editable ? 'Drag onto what to track' : undefined} />
      <path className="trk-cross" d={`M${centre[0] - 5},${centre[1]}h10M${centre[0]},${centre[1] - 5}v10`} />
      {editable && corners.map((p, i) => <rect key={i} className="trk-corner" x={p[0] - 3.5} y={p[1] - 3.5} width={7} height={7} onPointerDown={(e) => begin(e, i)} data-tip="Drag to size the box" />)}
      <text className="trk-label" x={corners[0][0]} y={corners[0][1] - 6}>
        {t.name}
      </text>
    </svg>
  );
}
