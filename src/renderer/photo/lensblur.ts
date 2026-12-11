/**
 * Lens blur from a depth map: each pixel is blurred by how far its depth is from the focus.
 * The picture is blurred in a few layers of increasing radius; each layer only spreads pixels
 * that are at least that out of focus, so a sharp subject never smears into the background
 * behind it (the halo a plain variable blur leaves).
 */

export interface LensBlurParams {
  /** Depth that stays sharp, 0 (far) to 1 (near). */
  focus: number;
  /** Width of the sharp band around the focus, 0 to 1. */
  range: number;
  /** Blur radius in pixels for the most out-of-focus parts. */
  radius: number;
  /** Blur what's nearer than the focus as well as what's behind it. */
  near: boolean;
}

/** Blur radius per pixel, in pixels. */
export function circles(depth: Uint8Array, p: LensBlurParams): Float32Array {
  const out = new Float32Array(depth.length);
  const half = p.range / 2;
  const span = Math.max(0.05, 1 - half);
  for (let i = 0; i < depth.length; i++) {
    const d = depth[i] / 255 - p.focus;
    if (d > 0 && !p.near) continue;
    const a = Math.abs(d) - half;
    if (a > 0) out[i] = Math.min(1, a / span) * p.radius;
  }
  return out;
}

/** The depth most of the central subject sits at: where focus starts before the user picks. */
export function defaultFocus(depth: Uint8Array, w: number, h: number): { x: number; y: number; focus: number } {
  const hist = new Uint32Array(256);
  const x0 = Math.floor(w * 0.2);
  const x1 = Math.ceil(w * 0.8);
  const y0 = Math.floor(h * 0.2);
  const y1 = Math.ceil(h * 0.8);
  let n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) (hist[depth[y * w + x]]++, n++);
  // The nearest twentieth of the centre.
  let acc = 0;
  let t = 255;
  for (; t > 0; t--) {
    acc += hist[t];
    if (acc >= n * 0.05) break;
  }
  let sx = 0;
  let sy = 0;
  let c = 0;
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++)
      if (depth[y * w + x] >= t) {
        sx += x;
        sy += y;
        c++;
      }
  return c ? { x: sx / c, y: sy / c, focus: t / 255 } : { x: w / 2, y: h / 2, focus: depth[Math.floor(h / 2) * w + Math.floor(w / 2)] / 255 };
}

/** Apply the blur to an opaque picture. `progress` gets 0..1 as layers finish. */
export function lensBlur(img: ImageData, depth: Uint8Array, p: LensBlurParams, progress?: (f: number) => void): ImageData {
  const { width: W, height: H } = img;
  const coc = circles(depth, p);
  const out = new ImageData(new Uint8ClampedArray(img.data), W, H);
  if (p.radius < 0.5) return out;
  const src = new OffscreenCanvas(W, H);
  const sg = src.getContext('2d', { willReadFrequently: true })!;
  const dst = new OffscreenCanvas(W, H);
  const dg = dst.getContext('2d', { willReadFrequently: true })!;
  // Radii of the layers: the first is the sharp picture itself.
  const levels = Math.min(8, Math.max(2, Math.ceil(p.radius / 4) + 1));
  const radii = Array.from({ length: levels }, (_, k) => (p.radius * k) / (levels - 1));
  const cut = new ImageData(W, H);
  let prev: Uint8ClampedArray = img.data;
  for (let k = 1; k < levels; k++) {
    const r = radii[k];
    // Only pixels at least half this blurred take part in this layer.
    const keep = r * 0.5;
    for (let i = 0; i < coc.length; i++) {
      const j = i * 4;
      const on = coc[i] >= keep;
      cut.data[j] = img.data[j];
      cut.data[j + 1] = img.data[j + 1];
      cut.data[j + 2] = img.data[j + 2];
      cut.data[j + 3] = on ? 255 : 0;
    }
    sg.putImageData(cut, 0, 0);
    dg.clearRect(0, 0, W, H);
    dg.filter = `blur(${r / 2}px)`;
    dg.drawImage(src, 0, 0);
    dg.filter = 'none';
    const cur = dg.getImageData(0, 0, W, H).data;
    // Pixels whose radius falls between the previous layer and this one mix the two.
    const r0 = radii[k - 1];
    for (let i = 0; i < coc.length; i++) {
      const c = coc[i];
      if (c <= r0 || (c > r && k < levels - 1)) continue;
      const f = Math.min(1, (c - r0) / (r - r0));
      const j = i * 4;
      const a = k === 1 || prev[j + 3] > 8 ? prev : img.data;
      const b = cur[j + 3] > 8 ? cur : a;
      out.data[j] = a[j] + (b[j] - a[j]) * f;
      out.data[j + 1] = a[j + 1] + (b[j + 1] - a[j + 1]) * f;
      out.data[j + 2] = a[j + 2] + (b[j + 2] - a[j + 2]) * f;
    }
    prev = cur;
    progress?.(k / (levels - 1));
  }
  return out;
}
