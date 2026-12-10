/**
 * The pixel selection of the open photo: a canvas-sized mask (alpha 0 to 255, white pixels) that
 * painting, filling, deleting and copying are limited to. Shapes are added, subtracted or
 * intersected; the outline (marching ants) is traced from the mask, so any shape works.
 */
import { growMask, maskBounds, outlineSegments } from '@core/pixels';
import { bumpSelection, type SelectOp } from './state';
import type { IRect } from './geometry';

let sel: OffscreenCanvas | null = null;
let selCtx: OffscreenCanvasRenderingContext2D | null = null;
let last: OffscreenCanvas | null = null;
let W = 0;
let H = 0;
let cache: { alpha: Uint8ClampedArray; bounds: IRect | null; outline: Path2D | null } | null = null;

function canvas2d(w: number, h: number) {
  const c = new OffscreenCanvas(w, h);
  return { c, ctx: c.getContext('2d', { willReadFrequently: true })! };
}

function changed() {
  cache = null;
  bumpSelection();
}

/** Match the canvas size; a different size drops the selection. */
export function ensureSize(w: number, h: number) {
  if (w === W && h === H) return;
  W = w;
  H = h;
  sel = null;
  selCtx = null;
  last = null;
  changed();
}

export const has = () => !!sel;
export const canvasOf = () => sel;
export const size = () => ({ w: W, h: H });

function ensureSel() {
  if (!sel) {
    const { c, ctx } = canvas2d(W, H);
    sel = c;
    selCtx = ctx;
  }
  return selCtx!;
}

function data(): NonNullable<typeof cache> {
  if (cache) return cache;
  if (!sel) return (cache = { alpha: new Uint8ClampedArray(0), bounds: null, outline: null });
  const alpha = selCtx!.getImageData(0, 0, W, H).data;
  cache = { alpha, bounds: maskBounds(alpha, W, H, 4, 3), outline: null };
  return cache;
}

/** The selection as one byte per pixel, or null when nothing is selected. */
export function mask(): Uint8Array | null {
  if (!sel) return null;
  const a = data().alpha;
  const out = new Uint8Array(W * H);
  for (let p = 0; p < out.length; p++) out[p] = a[p * 4 + 3];
  return out;
}

/** Bounds of the selected pixels, or null when nothing is selected. */
export function bounds(): IRect | null {
  return sel ? data().bounds : null;
}

/** Trace the outline for the marching ants (cached until the selection changes). */
export function outline(): Path2D | null {
  if (!sel) return null;
  const d = data();
  if (d.outline) return d.outline;
  // Large canvases trace a reduced copy; the ants are a guide, so a pixel of error is fine.
  const big = W * H > 8_000_000;
  const s = big ? Math.sqrt(8_000_000 / (W * H)) : 1;
  let alpha = d.alpha;
  let w = W;
  let h = H;
  if (big) {
    w = Math.max(1, Math.round(W * s));
    h = Math.max(1, Math.round(H * s));
    const { ctx } = canvas2d(w, h);
    ctx.drawImage(sel, 0, 0, w, h);
    alpha = ctx.getImageData(0, 0, w, h).data;
  }
  const segs = outlineSegments(alpha, w, h, 4, 3);
  const p = new Path2D();
  const k = 1 / s;
  for (let i = 0; i < segs.length; i += 4) {
    p.moveTo(segs[i] * k, segs[i + 1] * k);
    p.lineTo(segs[i + 2] * k, segs[i + 3] * k);
  }
  d.outline = p;
  return p;
}

function keepLast() {
  if (!sel) return;
  const { c, ctx } = canvas2d(W, H);
  ctx.drawImage(sel, 0, 0);
  last = c;
}

/** Combine a shape (white with alpha, canvas sized) into the selection. */
export function combine(op: SelectOp, shape: OffscreenCanvas) {
  if (op === 'new' || (!sel && op !== 'subtract' && op !== 'intersect')) {
    const ctx = ensureSel();
    ctx.globalCompositeOperation = 'copy';
    ctx.drawImage(shape, 0, 0);
  } else if (!sel) {
    return; // subtracting or intersecting with nothing leaves nothing
  } else {
    const ctx = ensureSel();
    ctx.globalCompositeOperation = op === 'add' ? 'source-over' : op === 'subtract' ? 'destination-out' : 'destination-in';
    ctx.drawImage(shape, 0, 0);
  }
  selCtx!.globalCompositeOperation = 'source-over';
  dropIfEmpty();
  changed();
}

function dropIfEmpty() {
  if (!sel) return;
  cache = null;
  if (!data().bounds) {
    sel = null;
    selCtx = null;
  }
}

/** Draw a shape with `draw` (any fill, in canvas pixels) and combine it. */
export function shape(op: SelectOp, draw: (ctx: OffscreenCanvasRenderingContext2D) => void, opts: { feather?: number; antiAlias?: boolean } = {}) {
  keepLast();
  const { c, ctx } = canvas2d(W, H);
  ctx.fillStyle = '#ffffff';
  draw(ctx);
  if (opts.antiAlias === false) hardEdge(ctx);
  if (opts.feather && opts.feather > 0) blurInPlace(c, ctx, opts.feather);
  combine(op, c);
}

/** Combine a one-byte-per-pixel mask (magic wand, AI subject, layer transparency). */
export function fromMask(op: SelectOp, m: Uint8Array, opts: { feather?: number; antiAlias?: boolean } = {}) {
  keepLast();
  const { c, ctx } = canvas2d(W, H);
  const img = ctx.createImageData(W, H);
  for (let p = 0; p < m.length; p++) {
    const i = p * 4;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = 255;
    img.data[i + 3] = m[p];
  }
  ctx.putImageData(img, 0, 0);
  // A hard mask gets a half-pixel soft edge when anti-aliasing is on, like a drawn shape.
  if (opts.antiAlias) blurInPlace(c, ctx, 0.8);
  if (opts.feather && opts.feather > 0) blurInPlace(c, ctx, opts.feather);
  combine(op, c);
}

function hardEdge(ctx: OffscreenCanvasRenderingContext2D) {
  const img = ctx.getImageData(0, 0, W, H);
  for (let i = 3; i < img.data.length; i += 4) img.data[i] = img.data[i] >= 128 ? 255 : 0;
  ctx.putImageData(img, 0, 0);
}

/** Blur a canvas by a feather radius in pixels (Gaussian, sigma about half the radius). */
function blurInPlace(c: OffscreenCanvas, ctx: OffscreenCanvasRenderingContext2D, radius: number) {
  const { c: tmp, ctx: t } = canvas2d(W, H);
  t.drawImage(c, 0, 0);
  ctx.save();
  ctx.globalCompositeOperation = 'copy';
  ctx.filter = `blur(${Math.max(0.3, radius / 2)}px)`;
  ctx.drawImage(tmp, 0, 0);
  ctx.restore();
}

export function selectAll() {
  shape('new', (ctx) => ctx.fillRect(0, 0, W, H));
}

export function deselect() {
  if (!sel) return;
  keepLast();
  sel = null;
  selCtx = null;
  changed();
}

export function reselect() {
  if (!last) return;
  const prev = last;
  keepLast();
  const ctx = ensureSel();
  ctx.globalCompositeOperation = 'copy';
  ctx.drawImage(prev, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
  changed();
}

export const canReselect = () => !!last;

export function invert() {
  keepLast();
  const { c, ctx } = canvas2d(W, H);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);
  if (sel) {
    ctx.globalCompositeOperation = 'destination-out';
    ctx.drawImage(sel, 0, 0);
  }
  if (sel) {
    selCtx!.globalCompositeOperation = 'copy';
    selCtx!.drawImage(c, 0, 0);
    selCtx!.globalCompositeOperation = 'source-over';
    dropIfEmpty();
    changed();
  } else combine('new', c);
}

export function feather(radius: number) {
  if (!sel || radius <= 0) return;
  keepLast();
  blurInPlace(sel, selCtx!, radius);
  dropIfEmpty();
  changed();
}

/** Expand (px > 0) or contract (px < 0) the selection. The result has a hard edge. */
export function grow(px: number) {
  const m = mask();
  if (!m || !px) return;
  fromMask('new', growMask(m, W, H, px), { antiAlias: true });
}

/** A band px wide around the selection edge. */
export function border(px: number) {
  const m = mask();
  if (!m || px <= 0) return;
  const outer = growMask(m, W, H, Math.ceil(px / 2));
  const inner = growMask(m, W, H, -Math.floor(px / 2));
  const band = new Uint8Array(m.length);
  for (let p = 0; p < m.length; p++) band[p] = outer[p] && !inner[p] ? 255 : 0;
  fromMask('new', band, { antiAlias: true });
}

/** Forget the selection and the copy kept for Reselect (another document was opened). */
export function clear() {
  sel = null;
  selCtx = null;
  last = null;
  changed();
}

/**
 * Limit drawing on `ctx` (a layer's raster, or a buffer the size of `area`) to the selection.
 * `toCanvas` maps the target's pixels to canvas pixels.
 */
export function clipTo(ctx: OffscreenCanvasRenderingContext2D, toCanvas: DOMMatrix) {
  if (!sel) return;
  ctx.save();
  ctx.globalCompositeOperation = 'destination-in';
  ctx.setTransform(toCanvas.inverse());
  ctx.drawImage(sel, 0, 0);
  ctx.restore();
}
