/**
 * On-viewer transform for the selected clip in the program viewer: drag inside the
 * outline to move (Shift: one axis), a corner to scale, the top handle to rotate
 * (Shift: 15° steps). Each drag is one undo step; animated parameters get a keyframe
 * at the playhead. The geometry mirrors Renderer.compositeLayer.
 */
import { useEffect, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { Clip, MediaItem, Param, Project, Sequence } from '@core/model';
import { evalParam, setParamAt } from '@core/params';
import { clipEnd } from '@core/timeline';
import { outputNode } from '@core/comp';
import { frameDuration, type Time } from '@core/time';
import { layoutText } from '@engine/render/text';
import { loadTitleFonts } from '@engine/render/fonts';
import { actSeq, store, useProject } from '../state/project';
import { useEditor } from '../state/editor';

export type Pt = [number, number];

interface Geometry {
  /** Visible (cropped) layer corners and the anchor point, in sequence pixels from the frame centre, y down. */
  corners: Pt[];
  pivot: Pt;
  /** Rotation in radians, including the media's own rotation. */
  rot: number;
}

interface Natural {
  w: number;
  h: number;
  metaRot: number;
  fit: boolean;
  /** Title animation: extra scale and vertical offset at this time. */
  extraScale: number;
  dy: number;
}

/** Whether the clip lays its composition's output (a full-frame image) instead of its own picture. */
export function compActive(clip: Clip): boolean {
  const c = clip.video?.comp;
  return !!(c?.enabled && clip.type !== 'adjustment' && outputNode(c));
}

/**
 * The layer's natural size and whether it is fitted to the frame, as the renderer decides. With
 * `own`, the clip's own picture even when a composition replaces it.
 */
function naturalSize(p: Project, seq: Sequence, clip: Clip, lt: Time, own = false): Natural | null {
  const plain = { metaRot: 0, extraScale: 1, dy: 0 };
  if (!own && compActive(clip)) return { ...plain, w: seq.settings.width, h: seq.settings.height, fit: true };
  if (clip.type === 'media' && clip.mediaId) {
    const m: MediaItem | undefined = p.media[clip.mediaId];
    if (!m?.video) return null;
    return { ...plain, w: m.video.width, h: m.video.height, metaRot: m.video.rotation ?? 0, fit: true };
  }
  if (clip.type === 'nested' && clip.sequenceId) {
    const n = p.sequences[clip.sequenceId];
    return n ? { ...plain, w: n.settings.width, h: n.settings.height, fit: true } : null;
  }
  if (clip.type === 'color') return { ...plain, w: seq.settings.width, h: seq.settings.height, fit: false };
  if (clip.type === 'text' && clip.text) {
    // Measured the way the render worker lays the title out, at sequence resolution.
    const l = layoutText(clip.text, 1, lt, clip.duration);
    return { w: l.width, h: l.height, metaRot: 0, fit: false, extraScale: l.scale, dy: l.dy };
  }
  return null;
}

/**
 * Where a layer's pixels land in the sequence at clip time `lt`: `fwd` maps a point of the layer
 * (its natural pixels, from its centre, y down, before the file's rotation) to sequence pixels
 * from the frame centre, and `inv` maps back. Mirrors Renderer.compositeLayer.
 */
export function layerMapping(p: Project, seq: Sequence, clip: Clip, lt: number): { fwd: (q: Pt) => Pt; inv: (q: Pt) => Pt; n: Natural; scale: number; rot: number } | null {
  const outer = transformMapping(p, seq, clip, lt);
  if (!outer || !compActive(clip)) return outer;
  // With a composition, the clip's picture is first fitted into the frame by its Clip node
  // (Renderer.fitLayer), and that frame is what the clip's transform moves.
  const own = naturalSize(p, seq, clip, lt, true);
  if (!own) return null;
  const node = Object.values(clip.video!.comp!.nodes).find((x) => x.type === 'clip');
  const W = seq.settings.width;
  const H = seq.settings.height;
  const rot90 = Math.abs(own.metaRot) % 180 === 90;
  const nw = rot90 ? own.h : own.w;
  const nh = rot90 ? own.w : own.h;
  const fit = String(node?.params.fit?.value ?? 'fit');
  let [fx, fy] = !own.fit || fit === 'none' ? [1, 1] : fit === 'fill' ? [Math.max(W / nw, H / nh), Math.max(W / nw, H / nh)] : fit === 'stretch' ? [W / nw, H / nh] : [Math.min(W / nw, H / nh), Math.min(W / nw, H / nh)];
  fx *= own.extraScale;
  fy *= own.extraScale;
  const r = (own.metaRot * Math.PI) / 180;
  const c = Math.cos(r);
  const sn = Math.sin(r);
  return {
    n: own,
    scale: outer.scale * Math.sqrt(Math.abs(fx * fy)),
    rot: outer.rot + r,
    fwd: ([x, y]) => outer.fwd([c * fx * x - sn * fy * y, sn * fx * x + c * fy * y + own.dy]),
    inv: (q) => {
      const [x, y] = outer.inv(q);
      const dy = y - own.dy;
      return [(c * x + sn * dy) / (fx || 1e-9), (-sn * x + c * dy) / (fy || 1e-9)];
    },
  };
}

/** layerMapping for the layer the clip lays on the timeline (its composition's frame when it has one). */
function transformMapping(p: Project, seq: Sequence, clip: Clip, lt: number): { fwd: (q: Pt) => Pt; inv: (q: Pt) => Pt; n: Natural; scale: number; rot: number } | null {
  const v = clip.video;
  const n = naturalSize(p, seq, clip, lt);
  if (!v || !n) return null;
  const tr = v.transform;
  const W = seq.settings.width;
  const H = seq.settings.height;
  const rot90 = Math.abs(n.metaRot) % 180 === 90;
  const nw = rot90 ? n.h : n.w;
  const nh = rot90 ? n.w : n.h;
  let fx = 1;
  let fy = 1;
  if (n.fit) {
    if (v.fit === 'fit') fx = fy = Math.min(W / nw, H / nh);
    else if (v.fit === 'fill') fx = fy = Math.max(W / nw, H / nh);
    else if (v.fit === 'stretch') {
      fx = W / nw;
      fy = H / nh;
    }
  }
  const s = (evalParam(tr.scale, lt, 100) / 100) * n.extraScale;
  const sx = fx * s * (evalParam(tr.scaleX, lt, 100) / 100) * (tr.flipH ? -1 : 1);
  const sy = fy * s * (evalParam(tr.scaleY, lt, 100) / 100) * (tr.flipV ? -1 : 1);
  const rot = ((evalParam(tr.rotation, lt, 0) + n.metaRot) * Math.PI) / 180;
  const P: Pt = [evalParam(tr.x, lt, 0), evalParam(tr.y, lt, 0) + n.dy];
  const A: Pt = [evalParam(tr.anchorX, lt, 0), evalParam(tr.anchorY, lt, 0)];
  const c = Math.cos(rot);
  const sn = Math.sin(rot);
  return {
    n,
    scale: Math.sqrt(Math.abs(sx * sy)),
    rot,
    fwd: ([x, y]) => {
      const u = sx * (x - A[0]);
      const w = sy * (y - A[1]);
      return [P[0] + c * u - sn * w, P[1] + sn * u + c * w];
    },
    inv: ([x, y]) => {
      const dx = x - P[0];
      const dy = y - P[1];
      return [A[0] + (c * dx + sn * dy) / (sx || 1e-9), A[1] + (-sn * dx + c * dy) / (sy || 1e-9)];
    },
  };
}

function geometry(p: Project, seq: Sequence, clip: Clip, lt: number): Geometry | null {
  const v = clip.video;
  const n = naturalSize(p, seq, clip, lt);
  if (!v || !n) return null;
  const tr = v.transform;
  const W = seq.settings.width;
  const H = seq.settings.height;
  const rot90 = Math.abs(n.metaRot) % 180 === 90;
  const nw = rot90 ? n.h : n.w;
  const nh = rot90 ? n.w : n.h;
  let fx = 1;
  let fy = 1;
  if (n.fit) {
    if (v.fit === 'fit') fx = fy = Math.min(W / nw, H / nh);
    else if (v.fit === 'fill') fx = fy = Math.max(W / nw, H / nh);
    else if (v.fit === 'stretch') {
      fx = W / nw;
      fy = H / nh;
    }
  }
  const s = (evalParam(tr.scale, lt, 100) / 100) * n.extraScale;
  const sx = fx * s * (evalParam(tr.scaleX, lt, 100) / 100) * (tr.flipH ? -1 : 1);
  const sy = fy * s * (evalParam(tr.scaleY, lt, 100) / 100) * (tr.flipV ? -1 : 1);
  const rot = ((evalParam(tr.rotation, lt, 0) + n.metaRot) * Math.PI) / 180;
  const P: Pt = [evalParam(tr.x, lt, 0), evalParam(tr.y, lt, 0) + n.dy];
  const A: Pt = [evalParam(tr.anchorX, lt, 0), evalParam(tr.anchorY, lt, 0)];
  const crop = (q: Param) => Math.min(1, Math.max(0, evalParam(q, lt, 0) / 100));
  const l = -n.w / 2 + crop(tr.cropLeft) * n.w;
  const r = n.w / 2 - crop(tr.cropRight) * n.w;
  const t = -n.h / 2 + crop(tr.cropTop) * n.h;
  const b = n.h / 2 - crop(tr.cropBottom) * n.h;
  const c = Math.cos(rot);
  const sn = Math.sin(rot);
  // out = P + R · S · (src − A), as in the renderer
  const fwd = ([x, y]: Pt): Pt => {
    const u = sx * (x - A[0]);
    const w = sy * (y - A[1]);
    return [P[0] + c * u - sn * w, P[1] + sn * u + c * w];
  };
  return { corners: [fwd([l, t]), fwd([r, t]), fwd([r, b]), fwd([l, b])], pivot: P, rot };
}

/** The single video clip to transform: the selected one, or the video half of a linked pair. */
function useTarget(): { seq: Sequence; clip: Clip; geo: Geometry; lt: number } | null {
  const selection = useEditor((s) => s.selection);
  const playhead = useEditor((s) => s.playhead);
  const playing = useEditor((s) => s.playing.program !== 0);
  const project = useProject((p) => p);
  if (playing) return null;
  const seq = project.activeSequenceId ? project.sequences[project.activeSequenceId] : null;
  if (!seq) return null;
  const video = selection.map((id) => seq.clips[id]).filter((c): c is Clip => !!c?.video);
  if (video.length !== 1) return null;
  const clip = video[0];
  const track = seq.videoTracks.find((t) => t.id === clip.trackId);
  if (track?.locked || track?.muted) return null; // locked or hidden: nothing to drag
  if (playhead < clip.start || playhead >= clipEnd(clip)) return null;
  const lt = playhead - clip.start;
  const geo = geometry(project, seq, clip, lt);
  return geo ? { seq, clip, geo, lt } : null;
}

type Kind = 'move' | 'scale' | 'rotate';

export function TransformOverlay({ rect }: { rect: { x: number; y: number; w: number; h: number } }) {
  const target = useTarget();
  // Titles are measured with the bundled fonts; draw again once they are loaded.
  const isTitle = target?.clip.type === 'text';
  const [, fontsLoaded] = useState(0);
  useEffect(() => {
    if (!isTitle) return;
    let live = true;
    void loadTitleFonts().then(() => live && fontsLoaded((n) => n + 1));
    return () => {
      live = false;
    };
  }, [isTitle]);
  if (!target || rect.w <= 0) return null;
  const { seq, clip, geo, lt } = target;
  const dpr = window.devicePixelRatio || 1;
  const k = rect.w / dpr / seq.settings.width;
  const toScreen = ([x, y]: Pt): Pt => [rect.x / dpr + (seq.settings.width / 2 + x) * k, rect.y / dpr + (seq.settings.height / 2 + y) * k];
  const pts = geo.corners.map(toScreen);
  const pivot = toScreen(geo.pivot);
  // Rotation handle: 22 px beyond the middle of the top edge, away from the centre.
  const topMid: Pt = [(pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2];
  const centre: Pt = [(pts[0][0] + pts[2][0]) / 2, (pts[0][1] + pts[2][1]) / 2];
  const away = Math.hypot(topMid[0] - centre[0], topMid[1] - centre[1]) || 1;
  const rotHandle: Pt = [topMid[0] + ((topMid[0] - centre[0]) / away) * 22, topMid[1] + ((topMid[1] - centre[1]) / away) * 22];
  const frame = frameDuration(seq.settings.frameRate);

  const begin = (e: ReactPointerEvent<SVGElement>, kind: Kind) => {
    if (e.button !== 0) return;
    // Let the event reach the viewer so it becomes the active one; just keep text from selecting.
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const box = (el.ownerSVGElement ?? (el as unknown as SVGSVGElement)).getBoundingClientRect();
    const piv: Pt = [box.left + pivot[0], box.top + pivot[1]];
    const start: Pt = [e.clientX, e.clientY];
    const tr = clip.video!.transform;
    const t0 = { x: evalParam(tr.x, lt, 0), y: evalParam(tr.y, lt, 0), scale: evalParam(tr.scale, lt, 100), rotation: evalParam(tr.rotation, lt, 0) };
    // A photo layer's mask moves with it.
    const m0 = clip.video!.mask ? { x: clip.video!.mask.x ?? 0, y: clip.video!.mask.y ?? 0 } : null;
    let gesture: string | null = null;
    const move = (ev: PointerEvent) => {
      if (!gesture) {
        if (Math.hypot(ev.clientX - start[0], ev.clientY - start[1]) < 2) return;
        gesture = store.beginGesture();
      }
      const set: Partial<Record<'x' | 'y' | 'scale' | 'rotation', number>> = {};
      if (kind === 'move') {
        let dx = (ev.clientX - start[0]) / k;
        let dy = (ev.clientY - start[1]) / k;
        if (ev.shiftKey) {
          if (Math.abs(dx) > Math.abs(dy)) dy = 0;
          else dx = 0;
        }
        set.x = Math.round(t0.x + dx);
        set.y = Math.round(t0.y + dy);
      } else if (kind === 'scale') {
        const d0 = Math.hypot(start[0] - piv[0], start[1] - piv[1]) || 1;
        const d1 = Math.hypot(ev.clientX - piv[0], ev.clientY - piv[1]);
        set.scale = Math.max(1, Math.round(t0.scale * (d1 / d0) * 10) / 10);
      } else {
        const a0 = Math.atan2(start[1] - piv[1], start[0] - piv[0]);
        const a1 = Math.atan2(ev.clientY - piv[1], ev.clientX - piv[0]);
        let deg = t0.rotation + ((a1 - a0) * 180) / Math.PI;
        if (ev.shiftKey) deg = Math.round(deg / 15) * 15;
        set.rotation = Math.round(deg * 10) / 10;
      }
      const label = kind === 'move' ? 'Move' : kind === 'scale' ? 'Scale' : 'Rotate';
      actSeq(label, (s) => {
        const c = s.clips[clip.id];
        const t = c?.video?.transform;
        if (!t) return;
        for (const [key, v] of Object.entries(set) as [keyof typeof set, number][]) setParamAt(t[key], lt, v, 'linear', frame / 2);
        const mk = c.video!.mask;
        if (mk && m0 && set.x !== undefined && set.y !== undefined) {
          mk.x = m0.x + set.x - t0.x;
          mk.y = m0.y + set.y - t0.y;
        }
      });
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

  const poly = pts.map((p) => p.join(',')).join(' ');
  return (
    <svg className="xform-overlay">
      <polygon className="xform-body" points={poly} onPointerDown={(e) => begin(e, 'move')} data-tip="Drag to move (Shift: one axis)" />
      <line className="xform-line" x1={topMid[0]} y1={topMid[1]} x2={rotHandle[0]} y2={rotHandle[1]} />
      {pts.map((p, i) => (
        <rect key={i} className="xform-corner" x={p[0] - 4} y={p[1] - 4} width={8} height={8} onPointerDown={(e) => begin(e, 'scale')} data-tip="Drag to scale" />
      ))}
      <circle className="xform-rotate" cx={rotHandle[0]} cy={rotHandle[1]} r={4.5} onPointerDown={(e) => begin(e, 'rotate')} data-tip="Drag to rotate (Shift: 15° steps)" />
    </svg>
  );
}
