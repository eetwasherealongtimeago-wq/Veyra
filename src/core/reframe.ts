/**
 * Smart reframe: keep the subject in view when a clip fills a frame of another shape (a 16:9
 * shot in a 9:16 sequence, say). The subject is found on sampled frames; the framing follows it
 * smoothly within each shot, or holds still per shot, and jumps at cuts inside the clip.
 */
import type { Keyframe } from './model';

/** Where the subject is in a frame, as fractions of the picture (0..1). */
export interface SubjectBox {
  /** Horizontal centre of the subject's mass. */
  cx: number;
  /** The point to keep in view vertically: high on the subject, where a face usually is. */
  cy: number;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  /** Share of the picture the subject covers. */
  area: number;
}

/** The subject in a mask (one byte per pixel), or null when there's hardly any. */
export function boxOf(mask: Uint8Array, w: number, h: number): SubjectBox | null {
  const col = new Float64Array(w);
  const row = new Float64Array(h);
  let sum = 0;
  let sx = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const m = mask[y * w + x];
      if (m < 64) continue;
      sum += m;
      sx += x * m;
      col[x] += m;
      row[y] += m;
    }
  const area = sum / (255 * w * h);
  if (area < 0.004) return null;
  const span = (a: Float64Array, lo: number, hi: number) => {
    let acc = 0;
    let a0 = 0;
    let a1 = a.length - 1;
    let got0 = false;
    for (let i = 0; i < a.length; i++) {
      acc += a[i];
      if (!got0 && acc >= sum * lo) {
        a0 = i;
        got0 = true;
      }
      if (acc >= sum * hi) {
        a1 = i;
        break;
      }
    }
    return [a0 / a.length, (a1 + 1) / a.length];
  };
  const [x0, x1] = span(col, 0.05, 0.95);
  const [y0, y1] = span(row, 0.03, 0.97);
  return { cx: (sx / sum + 0.5) / w, cy: y0 + 0.3 * (y1 - y0), x0, x1, y0, y1, area };
}

export interface Sample {
  /** Seconds from the clip start. */
  t: number;
  box: SubjectBox | null;
}

export interface ReframeOptions {
  /** Follow the subject, or hold one framing for each shot. */
  mode: 'follow' | 'steady';
  /** Seconds the framing takes to catch up with the subject (follow). */
  smooth: number;
}

/** Half of the picture that's visible, per axis (0.5 = all of it, no room to move). */
export interface View {
  halfW: number;
  halfH: number;
}

export interface PathPoint {
  t: number;
  u: number;
  v: number;
  /** The framing holds until the next point, then jumps (a cut). */
  hold?: boolean;
}

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0.5;
};

/**
 * Smooth values at times t without lag: each one becomes a straight line fitted to its
 * neighbours, weighted by a Gaussian `tau` seconds wide. A steady move stays exactly as it is,
 * up to the ends of the shot; jitter shorter than `tau` goes.
 */
function smooth(t: number[], v: number[], tau: number): number[] {
  if (v.length < 3 || tau <= 0) return v.slice();
  const out = new Array<number>(v.length);
  let lo = 0;
  for (let i = 0; i < v.length; i++) {
    while (t[i] - t[lo] > 3 * tau) lo++;
    let sw = 0;
    let st = 0;
    let sv = 0;
    let stt = 0;
    let stv = 0;
    for (let j = lo; j < v.length && t[j] - t[i] <= 3 * tau; j++) {
      const d = t[j] - t[i];
      const w = Math.exp(-(d * d) / (2 * tau * tau));
      sw += w;
      st += w * d;
      sv += w * v[j];
      stt += w * d * d;
      stv += w * d * v[j];
    }
    const den = sw * stt - st * st;
    // The fitted line at d = 0; a weighted mean when the neighbours can't define a slope.
    out[i] = den > 1e-12 * sw * sw ? (sv * stt - st * stv) / den : sv / sw;
  }
  return out;
}

/** Fill frames without a subject from their neighbours (held at the ends; centred if none). */
function fill(samples: Sample[], pick: (b: SubjectBox) => number): number[] {
  const out = samples.map((s) => (s.box ? pick(s.box) : NaN));
  const known = out.map((v, i) => (Number.isFinite(v) ? i : -1)).filter((i) => i >= 0);
  if (!known.length) return out.map(() => 0.5);
  for (let i = 0; i < out.length; i++) {
    if (Number.isFinite(out[i])) continue;
    const next = known.find((k) => k > i);
    const prev = [...known].reverse().find((k) => k < i);
    if (prev == null) out[i] = out[next!];
    else if (next == null) out[i] = out[prev];
    else out[i] = out[prev] + ((out[next] - out[prev]) * (samples[i].t - samples[prev].t)) / (samples[next].t - samples[prev].t || 1);
  }
  return out;
}

/** Drop points that a straight line between their neighbours already gives (within tol). */
function simplify(p: PathPoint[], tol: number): PathPoint[] {
  if (p.length < 3) return p;
  const keep = new Array(p.length).fill(false);
  keep[0] = keep[p.length - 1] = true;
  const rec = (a: number, b: number) => {
    let worst = -1;
    let err = tol;
    for (let i = a + 1; i < b; i++) {
      const k = (p[i].t - p[a].t) / (p[b].t - p[a].t || 1);
      const e = Math.max(Math.abs(p[a].u + (p[b].u - p[a].u) * k - p[i].u), Math.abs(p[a].v + (p[b].v - p[a].v) * k - p[i].v));
      if (e > err) {
        err = e;
        worst = i;
      }
    }
    if (worst < 0) return;
    keep[worst] = true;
    rec(a, worst);
    rec(worst, b);
  };
  rec(0, p.length - 1);
  return p.filter((_, i) => keep[i]);
}

/**
 * The framing over the clip: the centre of the view (u, v as fractions of the picture), never
 * past the picture's edges. `cuts` are seconds from the clip start where another shot begins.
 */
export function reframePath(samples: Sample[], cuts: number[], duration: number, view: View, o: ReframeOptions): PathPoint[] {
  const bounds = [0, ...cuts.filter((c) => c > 0 && c < duration).sort((a, b) => a - b), duration];
  const clampU = (u: number) => Math.min(1 - view.halfW, Math.max(view.halfW, u));
  const clampV = (v: number) => Math.min(1 - view.halfH, Math.max(view.halfH, v));
  const out: PathPoint[] = [];
  for (let k = 0; k < bounds.length - 1; k++) {
    const a = bounds[k];
    const b = bounds[k + 1];
    const shot = samples.filter((s) => s.t >= a && s.t < b);
    let pts: PathPoint[];
    if (!shot.length || !shot.some((s) => s.box)) pts = [{ t: a, u: 0.5, v: 0.5 }];
    else if (o.mode === 'steady') {
      const boxes = shot.filter((s) => s.box).map((s) => s.box!);
      pts = [{ t: a, u: median(boxes.map((x) => x.cx)), v: median(boxes.map((x) => x.cy)) }];
    } else {
      const ts = shot.map((s) => s.t);
      const us = smooth(ts, fill(shot, (x) => x.cx), o.smooth);
      const vs = smooth(ts, fill(shot, (x) => x.cy), o.smooth);
      pts = shot.map((s, i) => ({ t: s.t, u: us[i], v: vs[i] }));
      if (pts[0].t > a) pts.unshift({ ...pts[0], t: a });
    }
    pts = pts.map((p) => ({ t: p.t, u: clampU(p.u), v: clampV(p.v) }));
    const last = pts[pts.length - 1];
    if (last.t < b && k < bounds.length - 2) pts.push({ ...last, t: b - 1e-3 });
    pts = simplify(pts, 0.003);
    // The shot's last point holds until the next shot starts.
    if (k < bounds.length - 2) pts[pts.length - 1].hold = true;
    out.push(...pts);
  }
  return out;
}

/** Position keyframes (sequence pixels from the centre) for a path, given the picture's size in the frame. */
export function positionKeys(path: PathPoint[], picW: number, picH: number, flicksPerSec: number): { x: Keyframe[]; y: Keyframe[] } {
  const key = (p: PathPoint, v: number): Keyframe => ({ t: Math.round(p.t * flicksPerSec), v: Math.round(v * 100) / 100, interp: p.hold ? 'hold' : 'linear' });
  return {
    x: path.map((p) => key(p, (0.5 - p.u) * picW)),
    y: path.map((p) => key(p, (0.5 - p.v) * picH)),
  };
}
