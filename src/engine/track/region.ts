/**
 * Following one region from frame to frame (the object tracker). Corners inside the box are
 * tracked with optical flow and a similarity is fitted to them (shift, scale, rotation); when too
 * few corners survive (blur, a plain surface), the box's picture is found again by template
 * matching, shift only. If neither finds it, the region is lost.
 */
import { crop, goodFeatures, matchTemplate, robustSimilarity, trackPoints, type Level, type Pt } from './motion';

export interface RegionState {
  /** Centre in pixels of the analyzed frame. */
  x: number;
  y: number;
  /** Box size as drawn, in pixels. */
  w: number;
  h: number;
  scale: number;
  angle: number;
  /** Last frame's movement, a prediction for the next. */
  vx: number;
  vy: number;
}

export interface RegionStep {
  state: RegionState;
  /** 0 to 1: how well the region matched. */
  confidence: number;
  method: 'flow' | 'match';
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** The rotated box's corners and its bounding rectangle. */
function bounds(s: RegionState) {
  const hw = (s.w * s.scale) / 2;
  const hh = (s.h * s.scale) / 2;
  const c = Math.cos(s.angle);
  const n = Math.sin(s.angle);
  const ex = Math.abs(c) * hw + Math.abs(n) * hh;
  const ey = Math.abs(n) * hw + Math.abs(c) * hh;
  return { hw, hh, c, n, rect: { x: s.x - ex, y: s.y - ey, w: 2 * ex, h: 2 * ey } };
}

/** Whether a point is inside the box (shrunk a little, so corners on its edge don't belong to the background). */
function inside(s: RegionState, p: Pt, shrink = 0.9): boolean {
  const { hw, hh, c, n } = bounds(s);
  const dx = p.x - s.x;
  const dy = p.y - s.y;
  const u = c * dx + n * dy;
  const v = -n * dx + c * dy;
  return Math.abs(u) <= hw * shrink && Math.abs(v) <= hh * shrink;
}

/** Where the region went from frame a to frame b, or null if it was lost. `flow: false` matches the picture only. */
export function stepRegion(a: Level[], b: Level[], s: RegionState, opts: { flow?: boolean } = {}): RegionStep | null {
  const g = a[0];
  const { hw, hh, rect } = bounds(s);
  const size = Math.min(hw, hh) * 2;
  const pts = opts.flow === false ? [] : goodFeatures(g, 90, clamp(size / 8, 2, 12), 0.01, rect).filter((p) => inside(s, p));
  if (pts.length >= 6) {
    const { src, dst } = trackPoints(a, b, pts, { x: s.vx, y: s.vy });
    if (src.length >= 5) {
      const rel = (p: Pt) => ({ x: p.x - s.x, y: p.y - s.y });
      const { m, inliers } = robustSimilarity(src.map(rel), dst.map(rel), Math.max(0.75, size / 100));
      if (inliers.length >= Math.max(4, src.length * 0.4)) {
        // Small boxes give noisy zoom and turn: limit how far one frame can change them.
        const ds = clamp(Math.hypot(m.a, m.b), 0.93, 1.07);
        const da = clamp(Math.atan2(m.b, m.a), -0.08, 0.08);
        const next = { ...s, x: s.x + m.tx, y: s.y + m.ty, scale: s.scale * ds, angle: s.angle + da, vx: m.tx, vy: m.ty };
        return { state: next, confidence: inliers.length / src.length, method: 'flow' };
      }
    }
  }
  // Template matching: coarse on a smaller level, then exact at full size.
  const L = clamp(Math.floor(Math.log2(Math.max(hw, hh) / 12)), 0, a.length - 1);
  const k = 2 ** L;
  const tw = Math.max(4, Math.round((hw * 2) / k));
  const th = Math.max(4, Math.round((hh * 2) / k));
  const al = a[L];
  const bl = b[L];
  const tx = Math.round((s.x - hw) / k);
  const ty = Math.round((s.y - hh) / k);
  if (tx < 0 || ty < 0 || tx + tw > al.w || ty + th > al.h) return null;
  const tpl = crop(al, tx, ty, tw, th);
  const radius = Math.max(3, Math.round((Math.max(hw, hh) * 0.75 + Math.hypot(s.vx, s.vy)) / k));
  const coarse = matchTemplate(tpl, bl, { x: tx + s.vx / k, y: ty + s.vy / k }, radius);
  if (coarse.score < 0.5) return null;
  // The template's top-left moved from (tx, ty) to the match: the centre moved as much.
  let dx = (coarse.x - tx) * k;
  let dy = (coarse.y - ty) * k;
  let score = coarse.score;
  if (L > 0) {
    const tw0 = Math.round(hw * 2);
    const th0 = Math.round(hh * 2);
    const x0 = Math.round(s.x - hw);
    const y0 = Math.round(s.y - hh);
    if (x0 >= 0 && y0 >= 0 && x0 + tw0 <= g.w && y0 + th0 <= g.h) {
      const fine = matchTemplate(crop(g, x0, y0, tw0, th0), b[0], { x: x0 + dx, y: y0 + dy }, k + 1);
      if (fine.score > 0.4) {
        dx = fine.x - x0;
        dy = fine.y - y0;
        score = fine.score;
      }
    }
  }
  if (score < 0.6) return null;
  return { state: { ...s, x: s.x + dx, y: s.y + dy, vx: dx, vy: dy }, confidence: score, method: 'match' };
}
