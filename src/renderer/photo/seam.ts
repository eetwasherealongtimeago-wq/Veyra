/**
 * Seamless edges for filled holes. A fill model's colours drift a little from the picture around
 * the hole, which shows as a faint outline. This measures the difference between the picture just
 * outside the hole and the fill just inside, smooths it along the edge, spreads it over the hole
 * (pull-push interpolation) and adds it to the fill, so the fill meets its surroundings exactly
 * while keeping its own texture. Works on a coarse grid, so memory stays small for big holes.
 */

/** Pixels from the hole's edge that count as its rim, inside and outside. */
const RIM = 2;

/** Each pixel's `op` (max or min) over a (2r+1)² box, as a separable pass. */
function box(m: Uint8Array, w: number, h: number, r: number, op: 'max' | 'min'): Uint8Array {
  const pick = op === 'max' ? Math.max : Math.min;
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let v = m[y * w + x];
      for (let d = 1; d <= r; d++) v = pick(v, m[y * w + Math.max(0, x - d)], m[y * w + Math.min(w - 1, x + d)]);
      tmp[y * w + x] = v;
    }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let v = tmp[y * w + x];
      for (let d = 1; d <= r; d++) v = pick(v, tmp[Math.max(0, y - d) * w + x], tmp[Math.min(h - 1, y + d) * w + x]);
      out[y * w + x] = v;
    }
  return out;
}

interface Level {
  w: number;
  h: number;
  /** r, g, b per cell. */
  v: Float32Array;
  /** Confidence per cell, 0..1. */
  c: Float32Array;
}

/** The value at a fractional cell position, bilinearly. */
function sample(l: Level, fx: number, fy: number, ch: number): number {
  const x0 = Math.min(l.w - 1, Math.max(0, Math.floor(fx)));
  const y0 = Math.min(l.h - 1, Math.max(0, Math.floor(fy)));
  const x1 = Math.min(l.w - 1, x0 + 1);
  const y1 = Math.min(l.h - 1, y0 + 1);
  const ax = Math.min(1, Math.max(0, fx - x0));
  const ay = Math.min(1, Math.max(0, fy - y0));
  const at = (x: number, y: number) => l.v[(y * l.w + x) * 3 + ch];
  return (at(x0, y0) * (1 - ax) + at(x1, y0) * ax) * (1 - ay) + (at(x0, y1) * (1 - ax) + at(x1, y1) * ax) * ay;
}

/**
 * A smooth field over a grid of cells from scattered known cells: averaged up a pyramid, then
 * filled back down, each level keeping what it knows and taking the rest from the level above.
 */
function pullPush(base: Level): Level {
  const levels = [base];
  while (levels[levels.length - 1].w > 1 || levels[levels.length - 1].h > 1) {
    const a = levels[levels.length - 1];
    const w = Math.ceil(a.w / 2);
    const h = Math.ceil(a.h / 2);
    const v = new Float32Array(w * h * 3);
    const c = new Float32Array(w * h);
    for (let y = 0; y < a.h; y++)
      for (let x = 0; x < a.w; x++) {
        const i = y * a.w + x;
        const ci = a.c[i];
        if (!ci) continue;
        const j = (y >> 1) * w + (x >> 1);
        c[j] += ci;
        for (let k = 0; k < 3; k++) v[j * 3 + k] += a.v[i * 3 + k] * ci;
      }
    for (let j = 0; j < w * h; j++) {
      if (!c[j]) continue;
      for (let k = 0; k < 3; k++) v[j * 3 + k] /= c[j];
      c[j] = Math.min(1, c[j]);
    }
    levels.push({ w, h, v, c });
  }
  for (let l = levels.length - 2; l >= 0; l--) {
    const a = levels[l];
    const up = levels[l + 1];
    for (let y = 0; y < a.h; y++)
      for (let x = 0; x < a.w; x++) {
        const i = y * a.w + x;
        const ci = a.c[i];
        if (ci >= 1) continue;
        const fx = (x + 0.5) / 2 - 0.5;
        const fy = (y + 0.5) / 2 - 0.5;
        for (let k = 0; k < 3; k++) a.v[i * 3 + k] = a.v[i * 3 + k] * ci + sample(up, fx, fy, k) * (1 - ci);
        a.c[i] = 1;
      }
  }
  return base;
}

/**
 * Shift `fill` (RGBA, w × h) inside `hole` (255 = filled) so its rim matches `orig` around it.
 * Both images cover the same pixels; `fill` is changed in place.
 */
export function matchEdges(fill: Uint8ClampedArray, orig: Uint8ClampedArray, hole: Uint8Array, w: number, h: number): void {
  const inHole = new Uint8Array(w * h);
  let any = false;
  for (let i = 0; i < w * h; i++) if (hole[i] >= 128) (inHole[i] = 1), (any = true);
  if (!any) return;
  const grown = box(inHole, w, h, RIM, 'max');
  const shrunk = box(inHole, w, h, RIM, 'min');
  // Cells of 2^L pixels (8 or more, at most about 512 cells on the long side): wide enough that
  // texture along the edge averages out, and small in memory.
  const L = Math.max(3, Math.ceil(Math.log2(Math.max(w, h) / 512)));
  const cw = (w >> L) + 1;
  const ch = (h >> L) + 1;
  const cell = (): Level => ({ w: cw, h: ch, v: new Float32Array(cw * ch * 3), c: new Float32Array(cw * ch) });
  const outer = cell();
  const inner = cell();
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const rimOut = grown[i] && !inHole[i];
      const rimIn = inHole[i] && !shrunk[i];
      if (!rimOut && !rimIn) continue;
      const lv = rimOut ? outer : inner;
      const src = rimOut ? orig : fill;
      const j = (y >> L) * cw + (x >> L);
      lv.c[j]++;
      for (let k = 0; k < 3; k++) lv.v[j * 3 + k] += src[i * 4 + k];
    }
  for (const lv of [outer, inner])
    for (let j = 0; j < cw * ch; j++) {
      if (!lv.c[j]) continue;
      for (let k = 0; k < 3; k++) lv.v[j * 3 + k] /= lv.c[j];
      lv.c[j] = 1;
    }
  pullPush(outer);
  pullPush(inner);
  const s = 1 << L;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!inHole[i]) continue;
      const fx = (x + 0.5) / s - 0.5;
      const fy = (y + 0.5) / s - 0.5;
      for (let k = 0; k < 3; k++) fill[i * 4 + k] = fill[i * 4 + k] + sample(outer, fx, fy, k) - sample(inner, fx, fy, k);
    }
}
