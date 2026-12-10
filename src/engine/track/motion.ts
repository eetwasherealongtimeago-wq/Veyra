/**
 * Motion estimation on grayscale frames, without the DOM: image pyramids, corner detection
 * (Shi-Tomasi), pyramidal Lucas-Kanade optical flow, robust similarity fitting (RANSAC) and
 * template matching. Used by stabilization (camera motion between frames) and the object tracker
 * (motion of a region). Intensities are 0 to 1.
 */

export interface Gray {
  w: number;
  h: number;
  d: Float32Array;
}

export interface Pt {
  x: number;
  y: number;
}

/** RGBA bytes → luma (Rec. 709 weights), 0 to 1. */
export function toGray(rgba: ArrayLike<number>, w: number, h: number): Gray {
  const d = new Float32Array(w * h);
  for (let i = 0, p = 0; p < w * h; p++, i += 4) d[p] = (0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2]) / 255;
  return { w, h, d };
}

/** Half size with a [1 2 1]² filter, the usual pyramid step. */
export function halve(g: Gray): Gray {
  const w = Math.max(1, g.w >> 1);
  const h = Math.max(1, g.h >> 1);
  const d = new Float32Array(w * h);
  const at = (x: number, y: number) => g.d[Math.min(g.h - 1, Math.max(0, y)) * g.w + Math.min(g.w - 1, Math.max(0, x))];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const sx = x * 2;
      const sy = y * 2;
      d[y * w + x] =
        (at(sx - 1, sy - 1) + 2 * at(sx, sy - 1) + at(sx + 1, sy - 1) + 2 * at(sx - 1, sy) + 4 * at(sx, sy) + 2 * at(sx + 1, sy) + at(sx - 1, sy + 1) + 2 * at(sx, sy + 1) + at(sx + 1, sy + 1)) / 16;
    }
  return { w, h, d };
}

export interface Level extends Gray {
  /** Horizontal and vertical gradients (Scharr), for the flow solver. */
  ix: Float32Array;
  iy: Float32Array;
}

function gradients(g: Gray): Level {
  const { w, h, d } = g;
  const ix = new Float32Array(w * h);
  const iy = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      ix[p] = (3 * (d[p - w + 1] - d[p - w - 1]) + 10 * (d[p + 1] - d[p - 1]) + 3 * (d[p + w + 1] - d[p + w - 1])) / 32;
      iy[p] = (3 * (d[p + w - 1] - d[p - w - 1]) + 10 * (d[p + w] - d[p - w]) + 3 * (d[p + w + 1] - d[p - w + 1])) / 32;
    }
  return { ...g, ix, iy };
}

/** Levels from full size down, each half the previous, with gradients. */
export function pyramid(g: Gray, levels = 3): Level[] {
  const out: Level[] = [gradients(g)];
  let cur = g;
  for (let i = 1; i < levels && cur.w >= 16 && cur.h >= 16; i++) {
    cur = halve(cur);
    out.push(gradients(cur));
  }
  return out;
}

function sample(a: Float32Array, w: number, h: number, x: number, y: number): number {
  if (x < 0) x = 0;
  else if (x > w - 1.001) x = w - 1.001;
  if (y < 0) y = 0;
  else if (y > h - 1.001) y = h - 1.001;
  const x0 = x | 0;
  const y0 = y | 0;
  const fx = x - x0;
  const fy = y - y0;
  const p = y0 * w + x0;
  return (a[p] * (1 - fx) + a[p + 1] * fx) * (1 - fy) + (a[p + w] * (1 - fx) + a[p + w + 1] * fx) * fy;
}

/**
 * Corners worth tracking (Shi-Tomasi: the smaller eigenvalue of the local structure tensor),
 * strongest first, at least `minDist` apart. `region` limits the search to a rectangle.
 */
export function goodFeatures(l: Level, max: number, minDist = 8, quality = 0.01, region?: { x: number; y: number; w: number; h: number }): Pt[] {
  const { w, h, ix, iy } = l;
  const r = 2;
  const x0 = Math.max(r + 1, Math.floor(region?.x ?? 0));
  const y0 = Math.max(r + 1, Math.floor(region?.y ?? 0));
  const x1 = Math.min(w - r - 2, Math.ceil((region?.x ?? 0) + (region?.w ?? w)));
  const y1 = Math.min(h - r - 2, Math.ceil((region?.y ?? 0) + (region?.h ?? h)));
  if (x1 <= x0 || y1 <= y0) return [];
  // integral images of Ix², IxIy, Iy² for 5×5 window sums
  const W = w + 1;
  const sxx = new Float64Array(W * (h + 1));
  const sxy = new Float64Array(W * (h + 1));
  const syy = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let a = 0;
    let b = 0;
    let c = 0;
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      a += ix[p] * ix[p];
      b += ix[p] * iy[p];
      c += iy[p] * iy[p];
      const q = (y + 1) * W + x + 1;
      sxx[q] = sxx[q - W] + a;
      sxy[q] = sxy[q - W] + b;
      syy[q] = syy[q - W] + c;
    }
  }
  const box = (s: Float64Array, x: number, y: number) => s[(y + r + 1) * W + x + r + 1] - s[(y - r) * W + x + r + 1] - s[(y + r + 1) * W + x - r] + s[(y - r) * W + x - r];
  const cand: { x: number; y: number; v: number }[] = [];
  let best = 0;
  const score = new Float32Array(w * h);
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const a = box(sxx, x, y);
      const b = box(sxy, x, y);
      const c = box(syy, x, y);
      const v = (a + c) / 2 - Math.sqrt(((a - c) / 2) ** 2 + b * b);
      score[y * w + x] = v;
      if (v > best) best = v;
    }
  if (best <= 1e-9) return [];
  const thr = best * quality;
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const v = score[y * w + x];
      if (v < thr) continue;
      // local maximum in 3×3
      let peak = true;
      for (let dy = -1; dy <= 1 && peak; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && score[(y + dy) * w + x + dx] > v) peak = false;
      if (peak) cand.push({ x, y, v });
    }
  cand.sort((a, b) => b.v - a.v);
  // keep them apart with a coarse occupancy grid
  const cell = Math.max(1, minDist);
  const gw = Math.ceil(w / cell);
  const grid = new Map<number, Pt[]>();
  const out: Pt[] = [];
  for (const c of cand) {
    const gx = Math.floor(c.x / cell);
    const gy = Math.floor(c.y / cell);
    let ok = true;
    for (let dy = -1; dy <= 1 && ok; dy++)
      for (let dx = -1; dx <= 1 && ok; dx++) for (const q of grid.get((gy + dy) * gw + gx + dx) ?? []) if ((q.x - c.x) ** 2 + (q.y - c.y) ** 2 < minDist * minDist) ok = false;
    if (!ok) continue;
    const pt = { x: c.x, y: c.y };
    out.push(pt);
    const k = gy * gw + gx;
    grid.set(k, [...(grid.get(k) ?? []), pt]);
    if (out.length >= max) break;
  }
  return out;
}

export interface Flow {
  x: number;
  y: number;
  ok: boolean;
  /** Mean absolute difference of the window after matching (0 to 1). */
  err: number;
}

/**
 * Pyramidal Lucas-Kanade: where each point of `a` went in `b`. `half` is the half window size,
 * `guess` an optional starting displacement for every point (a predicted motion).
 */
export function lucasKanade(a: Level[], b: Level[], pts: Pt[], half = 7, iters = 20, guess?: Pt): Flow[] {
  const L = Math.min(a.length, b.length);
  return pts.map((p0) => {
    let gx = (guess?.x ?? 0) / 2 ** L;
    let gy = (guess?.y ?? 0) / 2 ** L;
    let ok = true;
    let err = 0;
    for (let l = L - 1; l >= 0; l--) {
      gx *= 2;
      gy *= 2;
      const A = a[l];
      const B = b[l];
      const s = 2 ** l;
      const px = p0.x / s;
      const py = p0.y / s;
      // spatial gradient matrix over the window in A
      let gxx = 0;
      let gxy = 0;
      let gyy = 0;
      const n = (2 * half + 1) ** 2;
      const tI = new Float32Array(n);
      const tX = new Float32Array(n);
      const tY = new Float32Array(n);
      let k = 0;
      for (let dy = -half; dy <= half; dy++)
        for (let dx = -half; dx <= half; dx++, k++) {
          const x = px + dx;
          const y = py + dy;
          const vx = sample(A.ix, A.w, A.h, x, y);
          const vy = sample(A.iy, A.w, A.h, x, y);
          tI[k] = sample(A.d, A.w, A.h, x, y);
          tX[k] = vx;
          tY[k] = vy;
          gxx += vx * vx;
          gxy += vx * vy;
          gyy += vy * vy;
        }
      const det = gxx * gyy - gxy * gxy;
      const minEig = (gxx + gyy) / 2 - Math.sqrt(((gxx - gyy) / 2) ** 2 + gxy * gxy);
      if (det < 1e-12 || minEig / n < 1e-7) {
        ok = false;
        break;
      }
      let vx = 0;
      let vy = 0;
      for (let it = 0; it < iters; it++) {
        let bx = 0;
        let by = 0;
        k = 0;
        for (let dy = -half; dy <= half; dy++)
          for (let dx = -half; dx <= half; dx++, k++) {
            const diff = tI[k] - sample(B.d, B.w, B.h, px + dx + gx + vx, py + dy + gy + vy);
            bx += diff * tX[k];
            by += diff * tY[k];
          }
        const ex = (gyy * bx - gxy * by) / det;
        const ey = (gxx * by - gxy * bx) / det;
        vx += ex;
        vy += ey;
        if (ex * ex + ey * ey < 1e-4) break;
      }
      gx += vx;
      gy += vy;
      if (l === 0) {
        k = 0;
        for (let dy = -half; dy <= half; dy++) for (let dx = -half; dx <= half; dx++, k++) err += Math.abs(tI[k] - sample(B.d, B.w, B.h, px + dx + gx, py + dy + gy));
        err /= n;
      }
    }
    const x = p0.x + gx;
    const y = p0.y + gy;
    const A0 = a[0];
    if (x < 0 || y < 0 || x > A0.w - 1 || y > A0.h - 1 || !Number.isFinite(x + y)) ok = false;
    return { x, y, ok, err };
  });
}

/** x' = a·x − b·y + tx, y' = b·x + a·y + ty: rotation by atan2(b, a), scale hypot(a, b). */
export interface Similarity {
  a: number;
  b: number;
  tx: number;
  ty: number;
}

export const IDENTITY: Similarity = { a: 1, b: 0, tx: 0, ty: 0 };

export const applySim = (m: Similarity, p: Pt): Pt => ({ x: m.a * p.x - m.b * p.y + m.tx, y: m.b * p.x + m.a * p.y + m.ty });

/** Least-squares similarity from point pairs (Umeyama without reflection). */
export function fitSimilarity(src: Pt[], dst: Pt[], rotate = true, scale = true): Similarity {
  const n = src.length;
  if (!n) return IDENTITY;
  let mx = 0;
  let my = 0;
  let nx = 0;
  let ny = 0;
  for (let i = 0; i < n; i++) {
    mx += src[i].x;
    my += src[i].y;
    nx += dst[i].x;
    ny += dst[i].y;
  }
  mx /= n;
  my /= n;
  nx /= n;
  ny /= n;
  let sxx = 0;
  let sab = 0;
  let sba = 0;
  for (let i = 0; i < n; i++) {
    const ax = src[i].x - mx;
    const ay = src[i].y - my;
    const bx = dst[i].x - nx;
    const by = dst[i].y - ny;
    sxx += ax * ax + ay * ay;
    sab += ax * bx + ay * by;
    sba += ax * by - ay * bx;
  }
  let a = 1;
  let b = 0;
  if (sxx > 1e-9 && (rotate || scale)) {
    a = sab / sxx;
    b = sba / sxx;
    if (!rotate) {
      a = Math.hypot(a, b);
      b = 0;
    }
    if (!scale) {
      const k = Math.hypot(a, b) || 1;
      a /= k;
      b /= k;
    }
  }
  return { a, b, tx: nx - (a * mx - b * my), ty: ny - (b * mx + a * my) };
}

/** Small deterministic random numbers, so analysis gives the same answer every time. */
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

/** RANSAC over 2-point samples, then a refit on the inliers. */
export function robustSimilarity(src: Pt[], dst: Pt[], threshold = 1.5, iters = 120, rotate = true, scale = true): { m: Similarity; inliers: number[] } {
  const n = src.length;
  if (n < 2) return { m: n === 1 ? { a: 1, b: 0, tx: dst[0].x - src[0].x, ty: dst[0].y - src[0].y } : IDENTITY, inliers: n === 1 ? [0] : [] };
  const rand = rng(n * 7919 + 17);
  const t2 = threshold * threshold;
  let best: number[] = [];
  for (let it = 0; it < iters; it++) {
    const i = Math.floor(rand() * n);
    let j = Math.floor(rand() * (n - 1));
    if (j >= i) j++;
    const m = fitSimilarity([src[i], src[j]], [dst[i], dst[j]], rotate, scale);
    const inl: number[] = [];
    for (let k = 0; k < n; k++) {
      const q = applySim(m, src[k]);
      if ((q.x - dst[k].x) ** 2 + (q.y - dst[k].y) ** 2 < t2) inl.push(k);
    }
    if (inl.length > best.length) {
      best = inl;
      if (best.length > n * 0.9) break;
    }
  }
  if (best.length < 2) return { m: fitSimilarity(src, dst, rotate, scale), inliers: [] };
  const m = fitSimilarity(
    best.map((k) => src[k]),
    best.map((k) => dst[k]),
    rotate,
    scale,
  );
  return { m, inliers: best };
}

/**
 * Track points from frame a to b, keeping those that track back to where they started
 * (forward-backward check) and match well.
 */
export function trackPoints(a: Level[], b: Level[], pts: Pt[], guess?: Pt): { src: Pt[]; dst: Pt[] } {
  const fwd = lucasKanade(a, b, pts, 7, 20, guess);
  const back = lucasKanade(
    b,
    a,
    fwd.map((f) => ({ x: f.x, y: f.y })),
    7,
    20,
    guess ? { x: -guess.x, y: -guess.y } : undefined,
  );
  const src: Pt[] = [];
  const dst: Pt[] = [];
  for (let i = 0; i < pts.length; i++) {
    const f = fwd[i];
    const r = back[i];
    if (!f.ok || !r.ok || f.err > 0.12) continue;
    if ((r.x - pts[i].x) ** 2 + (r.y - pts[i].y) ** 2 > 1) continue;
    src.push(pts[i]);
    dst.push({ x: f.x, y: f.y });
  }
  return { src, dst };
}

/**
 * Whole-frame shift from a to b by exhaustive search on a small image (±`radius` pixels of it):
 * the mean absolute difference of the overlap, with each frame's mean removed so a change of
 * exposure doesn't pull the answer. Gives optical flow a starting point for fast moves.
 */
export function globalShift(a: Gray, b: Gray, radius: number): Pt {
  const mean = (g: Gray) => g.d.reduce((s, v) => s + v, 0) / g.d.length;
  const ma = mean(a);
  const mb = mean(b);
  let best = Infinity;
  let bx = 0;
  let by = 0;
  const cost = new Float64Array((2 * radius + 1) ** 2);
  for (let dy = -radius; dy <= radius; dy++)
    for (let dx = -radius; dx <= radius; dx++) {
      const x0 = Math.max(0, -dx);
      const x1 = Math.min(a.w, b.w - dx);
      const y0 = Math.max(0, -dy);
      const y1 = Math.min(a.h, b.h - dy);
      // Half the frame must overlap, so a shift can't win by matching a sliver.
      if ((x1 - x0) * (y1 - y0) < (a.w * a.h) / 2) continue;
      let sum = 0;
      for (let y = y0; y < y1; y++) {
        const ra = y * a.w;
        const rb = (y + dy) * b.w + dx;
        for (let x = x0; x < x1; x++) sum += Math.abs(a.d[ra + x] - ma - (b.d[rb + x] - mb));
      }
      const c = sum / ((x1 - x0) * (y1 - y0));
      cost[(dy + radius) * (2 * radius + 1) + dx + radius] = c;
      if (c < best) {
        best = c;
        bx = dx;
        by = dy;
      }
    }
  return { x: bx, y: by };
}

/**
 * Camera motion from frame a to b as a similarity about the frame centre (so rotation and
 * scale don't leak into translation). `confidence` (0 to 1) says how far to trust it: enough
 * points must track, and most of them must agree.
 */
export function frameMotion(a: Level[], b: Level[], maxPts = 220): { m: Similarity; confidence: number } {
  const g = a[0];
  // Corners found at half size are plenty for tracking (flow refines them at full size), at a quarter of the cost.
  const det = a.length > 1 ? a[1] : g;
  const k = g.w / det.w;
  const pts = goodFeatures(det, maxPts, Math.max(4, Math.round(Math.min(det.w, det.h) / 24)), 0.01).map((p) => ({ x: p.x * k, y: p.y * k }));
  if (pts.length < 6) return { m: IDENTITY, confidence: 0 };
  // Start from the whole-frame shift found on the smallest level (±a quarter of its height).
  const top = Math.min(a.length, b.length) - 1;
  const s = globalShift(a[top], b[top], Math.max(2, Math.round(a[top].h / 4)));
  const guess = { x: s.x * 2 ** top, y: s.y * 2 ** top };
  let { src, dst } = trackPoints(a, b, pts, guess);
  if (src.length < pts.length / 4 && (guess.x || guess.y)) {
    // The guess can be wrong on repetitive detail: try from no motion too and keep the better.
    const z = trackPoints(a, b, pts);
    if (z.src.length > src.length) ({ src, dst } = z);
  }
  if (src.length < 6) return { m: IDENTITY, confidence: 0 };
  const cx = g.w / 2;
  const cy = g.h / 2;
  const c = (p: Pt) => ({ x: p.x - cx, y: p.y - cy });
  const { m, inliers } = robustSimilarity(src.map(c), dst.map(c), Math.max(1, g.w / 400));
  const agree = inliers.length / src.length;
  const enough = Math.min(1, inliers.length / 12);
  return { m, confidence: agree * enough };
}

/**
 * Best position of `tpl` (a patch of frame A) in frame B near `near` (top-left), searching ±`radius`
 * pixels: normalized cross-correlation with sub-pixel refinement. Returns the top-left and the score
 * (−1 to 1).
 */
export function matchTemplate(tpl: Gray, B: Gray, near: Pt, radius: number, step = 1): { x: number; y: number; score: number } {
  const n = tpl.w * tpl.h;
  let mt = 0;
  for (let i = 0; i < n; i++) mt += tpl.d[i];
  mt /= n;
  let vt = 0;
  for (let i = 0; i < n; i++) vt += (tpl.d[i] - mt) ** 2;
  const sd = Math.sqrt(vt) || 1e-6;
  const ncc = (ox: number, oy: number) => {
    if (ox < 0 || oy < 0 || ox + tpl.w > B.w || oy + tpl.h > B.h) return -2;
    let sb = 0;
    let sbb = 0;
    let sbt = 0;
    for (let y = 0; y < tpl.h; y++) {
      const row = (oy + y) * B.w + ox;
      const tr = y * tpl.w;
      for (let x = 0; x < tpl.w; x++) {
        const v = B.d[row + x];
        sb += v;
        sbb += v * v;
        sbt += v * (tpl.d[tr + x] - mt);
      }
    }
    const vb = sbb - (sb * sb) / n;
    return vb <= 1e-9 ? -1 : sbt / (sd * Math.sqrt(vb));
  };
  const cx = Math.round(near.x);
  const cy = Math.round(near.y);
  let bx = cx;
  let by = cy;
  let bs = -3;
  for (let dy = -radius; dy <= radius; dy += step)
    for (let dx = -radius; dx <= radius; dx += step) {
      const s = ncc(cx + dx, cy + dy);
      if (s > bs) {
        bs = s;
        bx = cx + dx;
        by = cy + dy;
      }
    }
  if (step > 1) {
    // refine around the coarse best
    const r = step;
    const x0 = bx;
    const y0 = by;
    for (let dy = -r; dy <= r; dy++)
      for (let dx = -r; dx <= r; dx++) {
        const s = ncc(x0 + dx, y0 + dy);
        if (s > bs) {
          bs = s;
          bx = x0 + dx;
          by = y0 + dy;
        }
      }
  }
  // parabola through the neighbours for sub-pixel accuracy
  const sub = (l: number, c: number, r: number) => {
    const den = l - 2 * c + r;
    return l > -2 && r > -2 && Math.abs(den) > 1e-9 ? Math.max(-0.5, Math.min(0.5, (l - r) / (2 * den))) : 0;
  };
  const ox = sub(ncc(bx - 1, by), bs, ncc(bx + 1, by));
  const oy = sub(ncc(bx, by - 1), bs, ncc(bx, by + 1));
  return { x: bx + ox, y: by + oy, score: bs };
}

/** A rectangle of a frame as its own image. */
export function crop(g: Gray, x: number, y: number, w: number, h: number): Gray {
  const d = new Float32Array(w * h);
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const sx = Math.min(g.w - 1, Math.max(0, x + i));
      const sy = Math.min(g.h - 1, Math.max(0, y + j));
      d[j * w + i] = g.d[sy * g.w + sx];
    }
  return { w, h, d };
}
