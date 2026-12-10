/**
 * Pixel algorithms for photo mode that need no DOM: flood fill (magic wand, paint bucket),
 * growing and shrinking selections, tracing selection outlines, bounds. Masks are one byte per
 * pixel, 0 to 255; "inside" means 128 or more.
 */

/**
 * Pixels similar to the one at (sx, sy): every channel (including alpha) within `tolerance`
 * (0 to 255). `contiguous` keeps only pixels connected to the start (4-connected).
 */
export function floodMask(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number, sx: number, sy: number, tolerance: number, contiguous: boolean): Uint8Array {
  const out = new Uint8Array(w * h);
  sx = Math.floor(sx);
  sy = Math.floor(sy);
  if (sx < 0 || sy < 0 || sx >= w || sy >= h) return out;
  const i0 = (sy * w + sx) * 4;
  const r0 = rgba[i0];
  const g0 = rgba[i0 + 1];
  const b0 = rgba[i0 + 2];
  const a0 = rgba[i0 + 3];
  const t = Math.max(0, Math.min(255, tolerance));
  // Fully transparent pixels match each other whatever color they hold.
  const like = (p: number) => {
    const i = p * 4;
    const a = rgba[i + 3];
    if (a0 === 0 && a === 0) return true;
    return Math.abs(rgba[i] - r0) <= t && Math.abs(rgba[i + 1] - g0) <= t && Math.abs(rgba[i + 2] - b0) <= t && Math.abs(a - a0) <= t;
  };
  if (!contiguous) {
    for (let p = 0; p < w * h; p++) if (like(p)) out[p] = 255;
    return out;
  }
  // Scanline fill: each stack entry is a pixel to grow a horizontal run from.
  const stack: number[] = [sy * w + sx];
  while (stack.length) {
    const p = stack.pop()!;
    if (out[p]) continue;
    const y = (p / w) | 0;
    let x0 = p - y * w;
    let x1 = x0;
    const row = y * w;
    while (x0 > 0 && !out[row + x0 - 1] && like(row + x0 - 1)) x0--;
    while (x1 < w - 1 && !out[row + x1 + 1] && like(row + x1 + 1)) x1++;
    for (let x = x0; x <= x1; x++) out[row + x] = 255;
    for (const ny of [y - 1, y + 1]) {
      if (ny < 0 || ny >= h) continue;
      const nr = ny * w;
      let inRun = false;
      for (let x = x0; x <= x1; x++) {
        const q = nr + x;
        const ok = !out[q] && like(q);
        if (ok && !inRun) stack.push(q);
        inRun = ok;
      }
    }
  }
  return out;
}

/** 1D squared Euclidean distance transform (Felzenszwalb and Huttenlocher). */
function edt1(f: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array) {
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const dq = q - v[k];
    d[q] = dq * dq + f[v[k]];
  }
}

/** Squared distance from each pixel to the nearest pixel where `seed` is true. */
export function distanceSquared(seed: (p: number) => boolean, w: number, h: number): Float64Array {
  const INF = 1e20;
  const g = new Float64Array(w * h);
  for (let p = 0; p < w * h; p++) g[p] = seed(p) ? 0 : INF;
  const n = Math.max(w, h);
  const f = new Float64Array(n);
  const d = new Float64Array(n);
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = g[y * w + x];
    edt1(f, h, d, v, z);
    for (let y = 0; y < h; y++) g[y * w + x] = d[y];
  }
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) f[x] = g[row + x];
    edt1(f, w, d, v, z);
    for (let x = 0; x < w; x++) g[row + x] = d[x];
  }
  return g;
}

/** Grow (r > 0) or shrink (r < 0) the inside of a mask by r pixels, round corners. Returns a hard-edged mask. */
export function growMask(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const out = new Uint8Array(w * h);
  if (r === 0) {
    for (let p = 0; p < w * h; p++) out[p] = mask[p] >= 128 ? 255 : 0;
    return out;
  }
  if (r > 0) {
    const d = distanceSquared((p) => mask[p] >= 128, w, h);
    const r2 = r * r;
    for (let p = 0; p < w * h; p++) out[p] = d[p] <= r2 ? 255 : 0;
  } else {
    // Outside the image counts as outside the selection, so shrinking pulls away from the edges too.
    const pw = w + 2;
    const ph = h + 2;
    const d = distanceSquared((p) => {
      const x = (p % pw) - 1;
      const y = ((p / pw) | 0) - 1;
      return x < 0 || y < 0 || x >= w || y >= h || mask[y * w + x] < 128;
    }, pw, ph);
    const r2 = r * r;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = d[(y + 1) * pw + x + 1] > r2 ? 255 : 0;
  }
  return out;
}

/**
 * The edges between inside and outside pixels as line segments along pixel boundaries
 * ([x0, y0, x1, y1] per segment, in pixel units), with collinear runs merged. `stride` and
 * `offset` read one channel of interleaved data (4 and 3 for the alpha of RGBA).
 */
export function outlineSegments(data: ArrayLike<number>, w: number, h: number, stride = 1, offset = 0): Float32Array {
  const segs: number[] = [];
  const at = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && data[(y * w + x) * stride + offset] >= 128;
  // Horizontal edges: between row y - 1 and row y.
  for (let y = 0; y <= h; y++) {
    let start = -1;
    for (let x = 0; x <= w; x++) {
      const edge = x < w && at(x, y - 1) !== at(x, y);
      if (edge && start < 0) start = x;
      else if (!edge && start >= 0) {
        segs.push(start, y, x, y);
        start = -1;
      }
    }
  }
  // Vertical edges: between column x - 1 and column x.
  for (let x = 0; x <= w; x++) {
    let start = -1;
    for (let y = 0; y <= h; y++) {
      const edge = y < h && at(x - 1, y) !== at(x, y);
      if (edge && start < 0) start = y;
      else if (!edge && start >= 0) {
        segs.push(x, start, x, y);
        start = -1;
      }
    }
  }
  return new Float32Array(segs);
}

/** Bounding box of the pixels above `threshold`, or null when there are none. */
export function maskBounds(data: ArrayLike<number>, w: number, h: number, stride = 1, offset = 0, threshold = 0): { x: number; y: number; w: number; h: number } | null {
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (data[(row + x) * stride + offset] > threshold) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        y1 = y;
      }
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}
