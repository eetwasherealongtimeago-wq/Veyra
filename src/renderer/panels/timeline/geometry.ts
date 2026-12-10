/** Timeline layout: maps time ↔ x and tracks ↔ y, and hit-tests clips/edges. */
import type { Clip, Sequence, Track, Transition } from '@core/model';
import { FLICKS, type Time } from '@core/time';
import { clipEnd, transitionRange } from '@core/timeline';

export const RULER_H = 28;
export const DIVIDER_H = 6;
export const EDGE_PX = 6;

export interface View {
  pxPerSec: number;
  scrollSec: number;
  scrollY: number;
  width: number;
  height: number;
}

export interface Row {
  track: Track;
  y: number; // top, in content coordinates (before scrollY), excluding the ruler
  h: number;
  index: number; // index in its kind list
}

export interface Layout {
  rows: Row[];
  byId: Map<string, Row>;
  videoBottom: number;
  contentH: number;
}

export function layoutTracks(seq: Sequence): Layout {
  const rows: Row[] = [];
  let y = 0;
  for (let i = seq.videoTracks.length - 1; i >= 0; i--) {
    const t = seq.videoTracks[i];
    rows.push({ track: t, y, h: t.height, index: i });
    y += t.height;
  }
  const videoBottom = y;
  y += DIVIDER_H;
  seq.audioTracks.forEach((t, i) => {
    rows.push({ track: t, y, h: t.height, index: i });
    y += t.height;
  });
  return { rows, byId: new Map(rows.map((r) => [r.track.id, r])), videoBottom, contentH: y };
}

export const timeToX = (v: View, t: Time) => (t / FLICKS - v.scrollSec) * v.pxPerSec;
export const xToTime = (v: View, x: number): Time => Math.round((x / v.pxPerSec + v.scrollSec) * FLICKS);
/** Screen y of a row top (canvas coords). */
export const rowY = (v: View, r: Row) => RULER_H + r.y - v.scrollY;

export function rowAt(l: Layout, v: View, y: number): Row | null {
  const cy = y - RULER_H + v.scrollY;
  for (const r of l.rows) if (cy >= r.y && cy < r.y + r.h) return r;
  return null;
}

/** Nearest row of a given kind to a y position (for dragging between tracks). */
export function nearestRow(l: Layout, v: View, y: number, kind: 'video' | 'audio'): Row | null {
  const cy = y - RULER_H + v.scrollY;
  let best: Row | null = null;
  let bd = Infinity;
  for (const r of l.rows) {
    if (r.track.kind !== kind) continue;
    const d = cy < r.y ? r.y - cy : cy >= r.y + r.h ? cy - (r.y + r.h) : 0;
    if (d < bd) {
      bd = d;
      best = r;
    }
  }
  return best;
}

export type Hit =
  | { kind: 'clip'; clip: Clip; row: Row; zone: 'body' | 'start' | 'end' }
  | { kind: 'transition'; tr: Transition; row: Row; zone: 'body' | 'start' | 'end' }
  | { kind: 'track'; row: Row; t: Time }
  | { kind: 'ruler'; t: Time }
  | { kind: 'none' };

export function hitTest(seq: Sequence, l: Layout, v: View, x: number, y: number): Hit {
  if (y < RULER_H) return { kind: 'ruler', t: xToTime(v, x) };
  const row = rowAt(l, v, y);
  if (!row) return { kind: 'none' };
  const t = xToTime(v, x);
  const ry = rowY(v, row);
  // transitions sit in the lower half of the clip band, on top of clips
  for (const tr of Object.values(seq.transitions)) {
    if (tr.trackId !== row.track.id) continue;
    const { start, end } = transitionRange(tr);
    const x0 = timeToX(v, start);
    const x1 = timeToX(v, end);
    if (x >= x0 - 3 && x <= x1 + 3 && y >= ry + row.h * 0.45) {
      const zone = x - x0 < 5 ? 'start' : x1 - x < 5 ? 'end' : 'body';
      return { kind: 'transition', tr, row, zone };
    }
  }
  // Near a cut both the outgoing clip's end and the incoming clip's start are in reach:
  // take the edge of the clip the pointer is over, then the nearer edge.
  let best: Hit | null = null;
  let bestScore = Infinity;
  const consider = (c: Clip, zone: 'start' | 'end', score: number) => {
    if (score < bestScore) {
      bestScore = score;
      best = { kind: 'clip', clip: c, row, zone };
    }
  };
  for (const c of Object.values(seq.clips)) {
    if (c.trackId !== row.track.id) continue;
    const x0 = timeToX(v, c.start);
    const x1 = timeToX(v, clipEnd(c));
    if (x < x0 - EDGE_PX || x > x1 + EDGE_PX) continue;
    const w = x1 - x0;
    const edge = Math.min(EDGE_PX, w / 3);
    if (Math.abs(x - x0) <= edge) consider(c, 'start', (x >= x0 ? 0 : EDGE_PX) + Math.abs(x - x0));
    else if (Math.abs(x - x1) <= edge) consider(c, 'end', (x < x1 ? 0 : EDGE_PX) + Math.abs(x - x1));
    else if (x > x0 && x < x1) return { kind: 'clip', clip: c, row, zone: 'body' };
  }
  return best ?? { kind: 'track', row, t };
}

/** Pick tick spacing so labels never collide. Returns [major, minor] in seconds. */
export function tickSpacing(pxPerSec: number, fps: number): [number, number] {
  const frame = 1 / fps;
  const candidates = [frame, 2 * frame, 5 * frame, 10 * frame, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
  const major = candidates.find((s) => s * pxPerSec >= 90) ?? 3600;
  const idx = candidates.indexOf(major);
  const minor = candidates.slice(0, idx).reverse().find((s) => s * pxPerSec >= 9 && (major / s) % 1 < 1e-6) ?? major;
  return [major, minor];
}
