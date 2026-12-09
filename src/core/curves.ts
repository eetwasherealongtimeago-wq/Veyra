import type { CurvePoint } from './model';

/**
 * Monotone cubic (Fritsch–Carlson) interpolation through control points, sampled to
 * `n` values over x ∈ [0,1]. Monotone curves never overshoot, so grades stay predictable.
 * With no points the identity (or `neutral` when given) is returned.
 */
export function sampleCurve(points: CurvePoint[], n = 256, opts: { periodic?: boolean; neutral?: number } = {}): Float32Array {
  const out = new Float32Array(n);
  let pts = [...points].sort((a, b) => a[0] - b[0]);
  if (pts.length === 0) {
    for (let i = 0; i < n; i++) out[i] = opts.neutral ?? i / (n - 1);
    return out;
  }
  if (opts.periodic) {
    // wrap points around so hue curves are continuous across 0/1
    pts = [...pts.map(([x, y]) => [x - 1, y] as CurvePoint), ...pts, ...pts.map(([x, y]) => [x + 1, y] as CurvePoint)];
  } else {
    if (pts[0][0] > 0) pts.unshift([0, opts.neutral ?? 0]);
    if (pts[pts.length - 1][0] < 1) pts.push([1, opts.neutral ?? 1]);
  }
  if (opts.neutral !== undefined && !opts.periodic) {
    pts[0] = [0, pts[0][1]];
  }
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const m = monotoneSlopes(xs, ys);
  for (let i = 0; i < n; i++) {
    const x = i / (n - 1);
    out[i] = hermite(xs, ys, m, x);
  }
  return out;
}

function monotoneSlopes(xs: number[], ys: number[]): number[] {
  const k = xs.length;
  if (k === 1) return [0];
  const d: number[] = [];
  for (let i = 0; i < k - 1; i++) d.push((ys[i + 1] - ys[i]) / Math.max(xs[i + 1] - xs[i], 1e-9));
  const m = new Array<number>(k);
  m[0] = d[0];
  m[k - 1] = d[k - 2];
  for (let i = 1; i < k - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < k - 1; i++) {
    if (d[i] === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const a = m[i] / d[i];
    const b = m[i + 1] / d[i];
    const s = a * a + b * b;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      m[i] = t * a * d[i];
      m[i + 1] = t * b * d[i];
    }
  }
  return m;
}

function hermite(xs: number[], ys: number[], m: number[], x: number): number {
  const k = xs.length;
  if (k === 1) return ys[0];
  if (x <= xs[0]) return ys[0];
  if (x >= xs[k - 1]) return ys[k - 1];
  let i = 0;
  while (i < k - 2 && x > xs[i + 1]) i++;
  const h = xs[i + 1] - xs[i];
  const t = (x - xs[i]) / h;
  const t2 = t * t;
  const t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
}

export interface CubeLut {
  title: string;
  size: number;
  domainMin: [number, number, number];
  domainMax: [number, number, number];
  /** RGB triplets, red fastest (as in the .cube spec). */
  data: Float32Array;
}

/** Parse an Adobe/Resolve .cube 3D LUT. Throws with a readable message on malformed files. */
export function parseCube(text: string): CubeLut {
  let size = 0;
  let title = '';
  let domainMin: [number, number, number] = [0, 0, 0];
  let domainMax: [number, number, number] = [1, 1, 1];
  const values: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (/^TITLE/i.test(line)) title = line.replace(/^TITLE\s*/i, '').replace(/^"|"$/g, '');
    else if (/^LUT_3D_SIZE/i.test(line)) size = parseInt(line.split(/\s+/)[1], 10);
    else if (/^LUT_1D_SIZE/i.test(line)) throw new Error('1D .cube LUTs are not supported; use a 3D LUT.');
    else if (/^DOMAIN_MIN/i.test(line)) domainMin = line.split(/\s+/).slice(1, 4).map(Number) as [number, number, number];
    else if (/^DOMAIN_MAX/i.test(line)) domainMax = line.split(/\s+/).slice(1, 4).map(Number) as [number, number, number];
    else if (/^[A-Z_]+/i.test(line) && !/^[-+.\d]/.test(line)) continue;
    else {
      const parts = line.split(/\s+/);
      if (parts.length >= 3) values.push(Number(parts[0]), Number(parts[1]), Number(parts[2]));
    }
  }
  if (!size || size < 2 || size > 256) throw new Error('Missing or invalid LUT_3D_SIZE.');
  if (values.length !== size * size * size * 3) throw new Error(`Expected ${size ** 3} entries, found ${values.length / 3}.`);
  if (values.some((v) => !Number.isFinite(v))) throw new Error('LUT contains invalid numbers.');
  return { title, size, domainMin, domainMax, data: new Float32Array(values) };
}
