/**
 * Camera paths for stabilization. Analysis measures how the picture moves from each frame to the
 * next (a similarity: shift, rotation and zoom); this module turns those steps into a camera path,
 * smooths it (or holds it still) and works out, per frame, the warp that moves the picture onto the
 * smoothed path, plus the zoom that keeps the frame edges out of view.
 *
 * Coordinates are centred on the frame, y down, in units of the frame width, so one analysis
 * serves every preview and export resolution. A similarity is a complex multiply and add:
 * z' = (a + ib)·z + (tx + i·ty).
 */

export interface Sim {
  a: number;
  b: number;
  tx: number;
  ty: number;
}

export const IDENT: Sim = { a: 1, b: 0, tx: 0, ty: 0 };

/** `m` after `n`: z ↦ m(n(z)). */
export function compose(m: Sim, n: Sim): Sim {
  return { a: m.a * n.a - m.b * n.b, b: m.b * n.a + m.a * n.b, tx: m.a * n.tx - m.b * n.ty + m.tx, ty: m.b * n.tx + m.a * n.ty + m.ty };
}

export function invert(m: Sim): Sim {
  const d = m.a * m.a + m.b * m.b || 1e-12;
  const a = m.a / d;
  const b = -m.b / d;
  return { a, b, tx: -(a * m.tx - b * m.ty), ty: -(b * m.tx + a * m.ty) };
}

export const apply = (m: Sim, x: number, y: number): [number, number] => [m.a * x - m.b * y + m.tx, m.b * x + m.a * y + m.ty];

/** Path sample: where frame 0's picture sits in this frame, as shift, angle (radians) and log zoom. */
export interface Pose {
  x: number;
  y: number;
  angle: number;
  zoom: number;
}

const toSim = (p: Pose): Sim => {
  const s = Math.exp(p.zoom);
  return { a: s * Math.cos(p.angle), b: s * Math.sin(p.angle), tx: p.x, ty: p.y };
};

/**
 * A clip's analysis as stored in the Stabilize effect: version, first source frame, frame rate,
 * height / width, frame count, the frame a locked shot holds still on, then four numbers per frame
 * (x, y, angle, log zoom).
 */
export interface Motion {
  first: number;
  fps: number;
  aspect: number;
  /** Index of the frame "Hold still" keeps (the clip's first frame when analyzed). */
  ref: number;
  poses: Pose[];
}

const VERSION = 1;
const HEADER = 6;
const round = (v: number, k: number) => Math.round(v * k) / k;

/**
 * Store per-frame steps (`steps[k]` moves frame k's picture to frame k + 1, in frame-width units
 * about the centre) as a camera path. `steps` has one entry fewer than there are frames.
 */
export function encodeMotion(first: number, fps: number, aspect: number, steps: Sim[], ref = 0): number[] {
  const out = [VERSION, first, fps, round(aspect, 1e6), steps.length + 1, Math.max(0, Math.min(steps.length, ref)), 0, 0, 0, 0];
  let t = IDENT;
  let angle = 0;
  for (const s of steps) {
    t = compose(s, t);
    // Unwrap the angle so long pans of rotation stay continuous.
    const a = Math.atan2(t.b, t.a);
    angle += Math.atan2(Math.sin(a - angle), Math.cos(a - angle));
    out.push(round(t.tx, 1e6), round(t.ty, 1e6), round(angle, 1e7), round(Math.log(Math.hypot(t.a, t.b)), 1e7));
  }
  return out;
}

export function decodeMotion(v: unknown): Motion | null {
  if (!Array.isArray(v) || v.length < HEADER || v[0] !== VERSION) return null;
  const n = v[4] as number;
  if (!(n >= 1) || v.length !== HEADER + n * 4) return null;
  const poses: Pose[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const o = HEADER + i * 4;
    poses[i] = { x: v[o], y: v[o + 1], angle: v[o + 2], zoom: v[o + 3] };
  }
  return { first: v[1], fps: v[2], aspect: v[3], ref: v[5], poses };
}

/**
 * Gaussian smoothing. Past the ends the path continues the way it was heading: it is reflected
 * through a line fitted to the frames near each end, so a pan that starts or ends the clip isn't
 * flattened, and the shake of the very first and last frames doesn't pin the ends in place.
 */
export function smooth(v: Float64Array, sigma: number): Float64Array {
  const n = v.length;
  if (sigma < 0.5 || n < 3) return v.slice();
  const r = Math.min(Math.ceil(sigma * 3), 4 * n);
  const w = new Float64Array(r + 1);
  let sum = 0;
  for (let i = 0; i <= r; i++) {
    w[i] = Math.exp((-i * i) / (2 * sigma * sigma));
    sum += i ? 2 * w[i] : w[i];
  }
  // Weighted line fit over the frames within about one sigma of an end, read at that end.
  const endFit = (from: number, dir: 1 | -1) => {
    const m = Math.min(n - 1, Math.max(2, Math.round(sigma * 1.5)));
    let sw = 0;
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let sxy = 0;
    for (let i = 0; i <= m; i++) {
      const k = Math.exp((-i * i) / (2 * sigma * sigma));
      const y = v[from + dir * i];
      sw += k;
      sx += k * i;
      sy += k * y;
      sxx += k * i * i;
      sxy += k * i * y;
    }
    const d = sw * sxx - sx * sx;
    const slope = Math.abs(d) < 1e-12 ? 0 : (sw * sxy - sx * sy) / d;
    return (sy - slope * sx) / sw;
  };
  const lo = endFit(0, 1);
  const hi = endFit(n - 1, -1);
  const at = (i: number): number => {
    if (i < 0) return 2 * lo - at(-i);
    if (i >= n) return 2 * hi - at(2 * (n - 1) - i);
    return v[i];
  };
  const out = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    let s = v[k] * w[0];
    for (let i = 1; i <= r; i++) s += (at(k - i) + at(k + i)) * w[i];
    out[k] = s / sum;
  }
  return out;
}

export interface StabilizeOptions {
  /** Smooth follows the camera's intended move; lock holds the frame still, as on a tripod. */
  method: 'smooth' | 'lock';
  /** 0 to 100: how much shake to take out (seconds of smoothing at 100). */
  smoothness: number;
  rotation: boolean;
  zoom: boolean;
  /** Zoom in just enough that the moved frame's edges stay out of view. */
  crop: boolean;
  /** Further zoom, in percent. */
  extraZoom: number;
}

export interface Correction {
  /** Per frame: the warp from the source frame to the steadied frame (four numbers each). */
  warps: Float64Array;
  /** Zoom applied on top, about the centre (1 = none). */
  scale: number;
  /** Zoom needed to hide every edge, before the limit. */
  needed: number;
}

/** Most zoom the edge hiding uses; beyond it the edges show on the shakiest frames. */
export const MAX_AUTO_ZOOM = 1.6;

export function correction(m: Motion, o: StabilizeOptions): Correction {
  const n = m.poses.length;
  const col = (k: keyof Pose) => Float64Array.from(m.poses, (p) => p[k]);
  const x = col('x');
  const y = col('y');
  const ang = col('angle');
  const zm = col('zoom');
  let sx: Float64Array;
  let sy: Float64Array;
  let sa: Float64Array;
  let sz: Float64Array;
  if (o.method === 'lock') {
    const r = Math.max(0, Math.min(n - 1, Math.round(m.ref)));
    sx = new Float64Array(n).fill(x[r]);
    sy = new Float64Array(n).fill(y[r]);
    sa = new Float64Array(n).fill(ang[r]);
    sz = new Float64Array(n).fill(zm[r]);
  } else {
    const sigma = (Math.max(0, Math.min(100, o.smoothness)) / 100) * m.fps;
    sx = smooth(x, sigma);
    sy = smooth(y, sigma);
    sa = smooth(ang, sigma);
    sz = smooth(zm, sigma);
  }
  const warps = new Float64Array(n * 4);
  for (let k = 0; k < n; k++) {
    const t: Pose = { x: x[k], y: y[k], angle: ang[k], zoom: zm[k] };
    const s: Pose = { x: sx[k], y: sy[k], angle: o.rotation ? sa[k] : ang[k], zoom: o.zoom ? sz[k] : zm[k] };
    const c = compose(toSim(s), invert(toSim(t)));
    warps.set([c.a, c.b, c.tx, c.ty], k * 4);
  }
  const needed = o.crop ? edgeZoom(warps, m.aspect) : 1;
  return { warps, needed, scale: Math.min(needed, MAX_AUTO_ZOOM) * (1 + Math.max(0, o.extraZoom) / 100) };
}

/** Smallest zoom about the centre that keeps every warped frame covering the whole view. */
export function edgeZoom(warps: Float64Array, aspect: number): number {
  const hw = 0.5;
  const hh = aspect / 2;
  const inv: Sim[] = [];
  for (let k = 0; k < warps.length; k += 4) inv.push(invert({ a: warps[k], b: warps[k + 1], tx: warps[k + 2], ty: warps[k + 3] }));
  const covers = (z: number) => {
    for (const c of inv)
      for (const [qx, qy] of [
        [-hw, -hh],
        [hw, -hh],
        [hw, hh],
        [-hw, hh],
      ]) {
        const [px, py] = apply(c, qx / z, qy / z);
        if (px < -hw - 1e-9 || px > hw + 1e-9 || py < -hh - 1e-9 || py > hh + 1e-9) return false;
      }
    return true;
  };
  if (covers(1)) return 1;
  let lo = 1;
  let hi = 8;
  if (!covers(hi)) return hi;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (covers(mid)) hi = mid;
    else lo = mid;
  }
  return hi;
}

/** Index of the analysis frame shown at a source time (seconds), or -1 outside the analysis. */
export function motionFrameAt(m: Pick<Motion, 'first' | 'fps'> & { count: number }, seconds: number): number {
  const i = Math.floor(seconds * m.fps + 1e-4) - m.first;
  return i >= 0 && i < m.count ? i : -1;
}

/**
 * The warp for one frame in texture coordinates (0 to 1, y down): where to sample the source for
 * each output position. Returns two rows of a 2×3 matrix applied to (u − ½, v − ½, 1), plus ½.
 */
export function textureWarp(c: Correction, k: number, aspect: number): [number[], number[]] {
  const w = { a: c.warps[k * 4], b: c.warps[k * 4 + 1], tx: c.warps[k * 4 + 2], ty: c.warps[k * 4 + 3] };
  // output q (width units) → source p = W⁻¹(q / scale); texture coordinates scale y by 1 / aspect.
  const i = invert(w);
  const ka = i.a / c.scale;
  const kb = i.b / c.scale;
  // p = K·(D·u) + i.t, with D = diag(1, aspect); u = D⁻¹·p
  return [
    [ka, -kb * aspect, i.tx],
    [kb / aspect, ka, i.ty / aspect],
  ];
}

type Params = Record<string, { value: unknown } | undefined>;

export function stabilizeOptions(p: Params): StabilizeOptions {
  return {
    method: p.method?.value === 'lock' ? 'lock' : 'smooth',
    smoothness: Number(p.smoothness?.value ?? 50),
    rotation: p.rotation?.value !== false,
    zoom: p.zoom?.value !== false,
    crop: p.crop?.value !== false,
    extraZoom: Number(p.extraZoom?.value ?? 0),
  };
}

const cache = new WeakMap<object, { key: string; m: Motion; c: Correction }>();

/**
 * A Stabilize effect's analysis and its correction for the current settings. Cached per analysis
 * array, which keeps its identity across unrelated edits (structural sharing), so playback only
 * recomputes when the analysis or a setting changes.
 */
export function stabilizeCorrection(p: Params): { m: Motion; c: Correction } | null {
  const raw = p.motion?.value;
  if (!Array.isArray(raw) || !raw.length) return null;
  const o = stabilizeOptions(p);
  const key = JSON.stringify(o);
  const hit = cache.get(raw);
  if (hit?.key === key) return hit;
  const m = hit?.m ?? decodeMotion(raw);
  if (!m) return null;
  const c = correction(m, o);
  cache.set(raw, { key, m, c });
  return { m, c };
}

// ─── Object trackers ──────────────────────────────────────────────────────────

/**
 * A region of a clip followed through its frames. Positions are fractions of the source frame
 * from its centre (y down), as stored, before the file's rotation is applied; that is the space
 * effects and Color windows work in. Frame numbers count source frames at `fps`.
 */
export interface Tracker {
  id: string;
  name: string;
  /** Box size as fractions of the frame width and height, as drawn. */
  w: number;
  h: number;
  fps: number;
  /** Per source frame: centre x, y, then scale and angle (radians) relative to the box as drawn. */
  samples: Record<string, number[]>;
}

const sortedFrames = new WeakMap<object, number[]>();
export function trackedFrames(t: Pick<Tracker, 'samples'>): number[] {
  let f = sortedFrames.get(t.samples);
  if (!f) {
    f = Object.keys(t.samples)
      .map(Number)
      .sort((a, b) => a - b);
    sortedFrames.set(t.samples, f);
  }
  return f;
}

/** The sample at a source frame, or the nearest tracked one (holding the ends). */
export function trackerSample(t: Pick<Tracker, 'samples'>, frame: number): { frame: number; x: number; y: number; scale: number; angle: number } | null {
  const fs = trackedFrames(t);
  if (!fs.length) return null;
  let lo = 0;
  let hi = fs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (fs[mid] < frame) lo = mid + 1;
    else hi = mid;
  }
  let k = fs[lo];
  if (lo > 0 && Math.abs(fs[lo - 1] - frame) <= Math.abs(k - frame)) k = fs[lo - 1];
  const s = t.samples[k];
  return { frame: k, x: s[0], y: s[1], scale: s[2], angle: s[3] };
}

/** Where the tracked box sits at a frame, as a similarity in frame-width units from the box as drawn at the centre. */
function trackerPose(t: Pick<Tracker, 'samples'>, frame: number, aspect: number): Sim | null {
  const s = trackerSample(t, frame);
  if (!s) return null;
  return { a: s.scale * Math.cos(s.angle), b: s.scale * Math.sin(s.angle), tx: s.x, ty: s.y * aspect };
}

/**
 * How the tracked region moved from one frame to another: a similarity in frame-width units
 * about the frame centre (`aspect` is height / width). Null without samples.
 */
export function trackerMotion(t: Pick<Tracker, 'samples'>, from: number, to: number, aspect: number): Sim | null {
  const a = trackerPose(t, from, aspect);
  const b = trackerPose(t, to, aspect);
  return a && b ? compose(b, invert(a)) : null;
}

/** Source frame shown at a source time in seconds (the convention masks and stabilization use). */
export const sourceFrame = (seconds: number, fps: number) => Math.floor(seconds * fps + 1e-4);

interface WindowLike {
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  follow?: { tracker: string; from: number; scale: boolean; rotation: boolean };
}

/**
 * A Color window that follows one of the clip's trackers, at a source time (seconds): it keeps
 * the place, size and angle it had relative to the tracked region at the frame it was drawn on.
 * `aspect` is the source frame's height / width.
 */
export function followedWindow<W extends WindowLike>(win: W, trackers: Tracker[] | undefined, seconds: number, aspect: number): W {
  if (!win.follow) return win;
  const t = trackers?.find((x) => x.id === win.follow!.tracker);
  const m = t && trackerMotion(t, win.follow.from, sourceFrame(seconds, t.fps), aspect);
  if (!m) return win;
  const s = Math.hypot(m.a, m.b);
  const ang = Math.atan2(m.b, m.a);
  // Position always follows; scale and turn only when asked, about the window's own centre.
  const k = win.follow.scale ? 1 : 1 / s;
  const r = win.follow.rotation ? 0 : -ang;
  const [x, y] = apply(m, win.x, win.y * aspect);
  return { ...win, x, y: y / aspect, w: win.w * s * k, h: win.h * s * k, rotation: win.rotation + ((ang + r) * 180) / Math.PI };
}
