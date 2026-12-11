/**
 * AI tools in photo mode, on the same downloaded models video mode uses (services/ai.ts):
 * select subject, object select (with the object under the pointer outlined before a click),
 * remove (fill an area from its surroundings, on a layer of its own when the current one isn't a
 * pixel layer), remove background as a layer mask, upscale, clean-up and lens blur.
 */
import type { RasterRef } from '@core/model';
import { canvas, layerOfClip, layers, MAX_CANVAS } from '@core/photo';
import { growMask, maskBounds } from '@core/pixels';
import type { Img, Mask } from '@engine/ai/protocol';
import { aiHasGpu, aiStatus, runAi } from '../services/ai';
import { actSeq, store } from '../state/project';
import { editor, toast } from '../state/editor';
import * as rasters from './raster';
import * as selection from './selection';
import { paintTarget, type PaintTarget } from './paint';
import { compositePixels, pixelsOf, renderLayers } from './render';
import { drawOnTarget, insertPixelLayer, nextName, selectClip } from './ops';
import { photoState, usePhoto, type SelectOp } from './state';
import { matchEdges } from './seam';

type Pt = { x: number; y: number };
const seqNow = () => canvas(store.state)!;

// ─── pixels in and out of the models ────────────────────────────────────────

/** A worker result as ImageData. */
const toImageData = (r: Img) => new ImageData(r.data as Uint8ClampedArray<ArrayBuffer>, r.width, r.height);

function imageCanvas(img: ImageData): OffscreenCanvas {
  const c = new OffscreenCanvas(img.width, img.height);
  c.getContext('2d')!.putImageData(img, 0, 0);
  return c;
}

/** `src` (or its `area`) no larger than `max` on the long side, as model input. */
function fitImg(src: ImageData | OffscreenCanvas, max: number, area?: { x: number; y: number; w: number; h: number }): { img: Img; kx: number; ky: number } {
  const a = area ?? { x: 0, y: 0, w: src.width, h: src.height };
  const k = Math.min(1, max / Math.max(a.w, a.h));
  const w = Math.max(1, Math.round(a.w * k));
  const h = Math.max(1, Math.round(a.h * k));
  if (!area && k === 1 && src instanceof ImageData) return { img: { data: src.data, width: w, height: h }, kx: 1, ky: 1 };
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(src instanceof ImageData ? imageCanvas(src) : src, a.x, a.y, a.w, a.h, 0, 0, w, h);
  return { img: { data: g.getImageData(0, 0, w, h).data, width: w, height: h }, kx: w / a.w, ky: h / a.h };
}

/** A one-byte mask as the alpha of a canvas. */
function maskToCanvas(m: Uint8Array, w: number, h: number, rgb: [number, number, number] = [255, 255, 255], alpha = 1): OffscreenCanvas {
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext('2d')!;
  const d = g.createImageData(w, h);
  for (let i = 0; i < m.length; i++) {
    if (!m[i]) continue;
    const j = i * 4;
    d.data[j] = rgb[0];
    d.data[j + 1] = rgb[1];
    d.data[j + 2] = rgb[2];
    d.data[j + 3] = m[i] * alpha;
  }
  g.putImageData(d, 0, 0);
  return c;
}

/** A mask resampled smoothly to w × h (from `area` of it when given). */
function scaleMask(m: Mask, w: number, h: number, area?: { x: number; y: number; w: number; h: number }): Uint8Array {
  if (!area && m.width === w && m.height === h) return m.data;
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.imageSmoothingQuality = 'high';
  const a = area ?? { x: 0, y: 0, w: m.width, h: m.height };
  g.drawImage(maskToCanvas(m.data, m.width, m.height), a.x, a.y, a.w, a.h, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data;
  const out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = d[i * 4 + 3];
  return out;
}

const threshold = (m: Uint8Array, t = 128) => m.map((v) => (v >= t ? 255 : 0));
const anySet = (m: Uint8Array, w: number, h: number) => !!maskBounds(m, w, h, 1, 0, 127);

/** Transparent pixels over mid gray: the models see colour only. */
function overGray(img: ImageData): ImageData {
  const out = new ImageData(img.width, img.height);
  const s = img.data;
  const d = out.data;
  for (let i = 0; i < s.length; i += 4) {
    const a = s[i + 3] / 255;
    d[i] = s[i] * a + 128 * (1 - a);
    d[i + 1] = s[i + 1] * a + 128 * (1 - a);
    d[i + 2] = s[i + 2] * a + 128 * (1 - a);
    d[i + 3] = 255;
  }
  return out;
}

/** Colours spread into transparent pixels (alpha kept), so enlarged edges don't turn dark. */
function bleed(img: ImageData): ImageData {
  let clear = false;
  for (let i = 3; i < img.data.length; i += 4)
    if (img.data[i] < 255) {
      clear = true;
      break;
    }
  if (!clear) return img;
  const src = imageCanvas(img);
  const c = new OffscreenCanvas(img.width, img.height);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  for (const r of [48, 16, 6, 2]) {
    g.filter = `blur(${r}px)`;
    g.drawImage(src, 0, 0);
  }
  g.filter = 'none';
  g.drawImage(src, 0, 0);
  const out = g.getImageData(0, 0, img.width, img.height);
  for (let i = 3; i < out.data.length; i += 4) out.data[i] = img.data[i];
  return out;
}

function selectedLayer() {
  const seq = seqNow();
  const id = editor().selection[0];
  return id ? layerOfClip(seq, id) : null;
}

// ─── subject ────────────────────────────────────────────────────────────────

const SUBJECT_SIDE = 1024;

/** BiRefNet works at 1024 by 1024, which only fits in memory on a GPU. */
async function subjectModel(): Promise<'birefnet-lite' | 'modnet'> {
  const o = photoState().options.subjectModel;
  if (o !== 'auto') return o;
  return (await aiHasGpu()) ? 'birefnet-lite' : 'modnet';
}

async function subjectMask(img: ImageData, purpose: string, label: string): Promise<Uint8Array | null> {
  const { img: small } = fitImg(img, SUBJECT_SIDE);
  const m = await runAi({ task: 'segment', model: await subjectModel(), image: small }, { label, purpose });
  return m && scaleMask(m, img.width, img.height);
}

/** Select the main subject of the picture as shown. */
export async function selectSubject(op: SelectOp = 'new'): Promise<boolean> {
  const img = await compositePixels();
  const m = await subjectMask(img, 'Select subject', 'Finding the subject');
  if (!m) return false;
  if (!anySet(m, img.width, img.height)) {
    toast('No clear subject was found. Use Object select and click on what you want instead.', 'warn');
    return false;
  }
  selection.fromMask(op, m);
  return true;
}

/** Hide the selected layer's background with a layer mask (replacing a mask it has). */
export async function removeBackground(): Promise<boolean> {
  const layer = selectedLayer();
  if (!layer?.clip?.video || layer.clip.type === 'adjustment') {
    toast('Select an image or pixel layer to remove its background.', 'info');
    return false;
  }
  if (layer.track.locked) {
    toast(`${layer.track.name} is locked. Unlock it in the Layers panel, then try again.`, 'warn');
    return false;
  }
  const seq = seqNow();
  const W = seq.settings.width;
  const H = seq.settings.height;
  const own = pixelsOf(await renderLayers([layer.clip.id], true));
  const m = await subjectMask(overGray(own), 'Remove background', `Removing the background of ${layer.track.name}`);
  if (!m) return false;
  if (!anySet(m, W, H)) {
    toast(`No clear subject was found in ${layer.track.name}, so nothing was hidden.`, 'warn');
    return false;
  }
  const raster = rasters.createRaster(W, H, (ctx) => {
    const d = ctx.createImageData(W, H);
    for (let i = 0; i < m.length; i++) {
      d.data[i * 4] = d.data[i * 4 + 1] = d.data[i * 4 + 2] = m[i];
      d.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(d, 0, 0);
  });
  const cid = layer.clip.id;
  const had = !!layer.clip.video.mask;
  actSeq('Remove background', (s) => {
    const v = s.clips[cid]?.video;
    if (v) v.mask = { raster, enabled: true, invert: false, density: 1, feather: 0 };
  });
  usePhoto.setState({ target: 'mask' });
  toast(had ? 'Background removed. It replaced the layer’s mask; undo to get the old one back.' : 'Background removed with a layer mask. Paint on the mask to refine the edge.', 'ok');
  return true;
}

// ─── object select ──────────────────────────────────────────────────────────

const OBJECT_SIDE = 1024;

interface Embedding {
  /** The document state the picture was taken from. */
  key: unknown;
  id: string;
  kx: number;
  ky: number;
  job: Promise<boolean>;
}
let emb: Embedding | null = null;
let embedCount = 0;

/**
 * Analyze the picture for Object select, once per version of the picture. With `ask` false it
 * only runs when the model is already downloaded. Resolves false when nothing was analyzed.
 */
export function objectEmbedding(ask = true): Promise<boolean> {
  const key = store.state;
  if (emb && emb.key === key) return emb.job;
  const e: Embedding = { key, id: `object-${++embedCount}`, kx: 1, ky: 1, job: Promise.resolve(false) };
  emb = e;
  e.job = (async () => {
    if (!ask) {
      const s = await aiStatus();
      if (!s.runtime.installed || !s.models.find((m) => m.id === 'slimsam')?.installed) return false;
    }
    usePhoto.setState({ aiHint: 'Analyzing the picture' });
    try {
      const fit = fitImg(await compositePixels(), OBJECT_SIDE);
      e.kx = fit.kx;
      e.ky = fit.ky;
      return !!(await runAi({ task: 'samEmbed', key: e.id, image: fit.img }, { purpose: 'Object select', cachedStatus: !ask }));
    } finally {
      if (emb === e) usePhoto.setState({ aiHint: null });
    }
  })();
  e.job.then(
    (ok) => {
      if (!ok && emb === e) emb = null;
    },
    () => {
      if (emb === e) emb = null;
    },
  );
  return e.job;
}

/** SAM on the analyzed picture: points (and a box) in canvas pixels → a mask at the analyzed size. */
async function objectMask(points: (Pt & { positive: boolean })[], box: [number, number, number, number] | null, quick: boolean): Promise<(Mask & { score: number }) | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!(await objectEmbedding(!quick))) return null;
    const e = emb!;
    try {
      return await runAi(
        {
          task: 'samMask',
          key: e.id,
          points: points.map((p) => ({ x: p.x * e.kx, y: p.y * e.ky, positive: p.positive })),
          box: box ? [box[0] * e.kx, box[1] * e.ky, box[2] * e.kx, box[3] * e.ky] : undefined,
        },
        { purpose: 'Object select', cachedStatus: true },
      );
    } catch (err) {
      // The worker was unloaded (or analyzed something newer) since: analyze again once.
      if (attempt || !/picture changed/i.test((err as Error).message)) throw err;
      if (emb === e) emb = null;
    }
  }
  return null;
}

/** Select the object at a point, or inside a box (canvas pixels). */
export async function selectObject(at: Pt | null, box: [number, number, number, number] | null, op: SelectOp): Promise<boolean> {
  const seq = seqNow();
  const W = seq.settings.width;
  const H = seq.settings.height;
  const p = at ?? (box ? { x: (box[0] + box[2]) / 2, y: (box[1] + box[3]) / 2 } : null);
  if (!p) return false;
  const m = await objectMask([{ ...p, positive: true }], box, false);
  if (!m) return false;
  const full = threshold(scaleMask(m, W, H));
  if (!anySet(full, W, H)) {
    toast('No object was found there. Click on an object, or drag a box around it.', 'info');
    return false;
  }
  clearObjectPreview();
  selection.fromMask(op, full, { antiAlias: true, feather: photoState().options.feather });
  return true;
}

// The object under the pointer, outlined before clicking. One preview runs at a time; the newest
// pointer position wins.
export interface ObjectPreview {
  at: Pt;
  /** Tinted mask at the analyzed size, drawn stretched over the canvas. */
  image: OffscreenCanvas;
}
let preview: ObjectPreview | null = null;
let previewNext: Pt | null = null;
let previewBusy = false;
let previewGen = 0;
const previewListeners = new Set<() => void>();
const notifyPreview = () => previewListeners.forEach((f) => f());

export const objectPreview = () => preview;
export function onObjectPreview(fn: () => void): () => void {
  previewListeners.add(fn);
  return () => previewListeners.delete(fn);
}

export function clearObjectPreview() {
  previewGen++;
  previewNext = null;
  if (preview) {
    preview = null;
    notifyPreview();
  }
}

/** Show the object under `p` (canvas pixels); null hides the preview. */
export function hoverObject(p: Pt | null) {
  if (!p || !photoState().options.objectHover) return clearObjectPreview();
  previewNext = p;
  if (!previewBusy) void runPreview();
}

/** The hovered object: a rose tint with a white edge, so it reads on any colour. */
function previewCanvas(m: Uint8Array, w: number, h: number): OffscreenCanvas {
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext('2d')!;
  const d = g.createImageData(w, h);
  const on = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && m[y * w + x] >= 128;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!on(x, y)) continue;
      const j = (y * w + x) * 4;
      const edge = !on(x - 1, y) || !on(x + 1, y) || !on(x, y - 1) || !on(x, y + 1);
      d.data.set(edge ? [255, 255, 255, 235] : [242, 85, 142, 105], j);
    }
  g.putImageData(d, 0, 0);
  return c;
}

async function runPreview() {
  previewBusy = true;
  try {
    while (previewNext) {
      const p = previewNext;
      previewNext = null;
      const gen = previewGen;
      const m = await objectMask([{ ...p, positive: true }], null, true).catch(() => null);
      if (gen !== previewGen) continue;
      preview = m ? { at: p, image: previewCanvas(m.data, m.width, m.height) } : null;
      notifyPreview();
    }
  } finally {
    previewBusy = false;
  }
}

// ─── remove ─────────────────────────────────────────────────────────────────

/** The most pixels the fill model sees on the long side of the area around a hole. */
const FILL_SIDE = 1280;

/** Where removal fills go: the selected pixel layer, or a new layer above the selected one. */
function removalTarget(label: string): PaintTarget | null {
  const r = paintTarget();
  if (r.ok && r.target.kind === 'pixels') return r.target;
  const seq = seqNow();
  const layer = selectedLayer();
  insertPixelLayer(label, rasters.createRaster(seq.settings.width, seq.settings.height), nextName('Remove'), layer?.track.id ?? null);
  const r2 = paintTarget();
  return r2.ok && r2.target.kind === 'pixels' ? r2.target : null;
}

/**
 * Fill `hole` (canvas sized, 255 = remove) from its surroundings, as one undo step. The fill is
 * painted on the selected pixel layer; on any other layer it goes on a new layer above it, so the
 * original stays untouched.
 */
export async function removeArea(hole: Uint8Array, label = 'Remove'): Promise<boolean> {
  const seq = seqNow();
  const W = seq.settings.width;
  const H = seq.settings.height;
  const o = photoState().options;
  // A little wider than painted, so soft edges and halos go too.
  const grown = growMask(threshold(hole, 64), W, H, Math.max(3, Math.round(Math.max(W, H) / 500)));
  const b = maskBounds(grown, W, H, 1, 0, 127);
  if (!b) return false;
  const margin = Math.max(32, Math.round(Math.max(b.w, b.h) * 0.75));
  const x0 = Math.max(0, b.x - margin);
  const y0 = Math.max(0, b.y - margin);
  const area = { x: x0, y: y0, w: Math.min(W, b.x + b.w + margin) - x0, h: Math.min(H, b.y + b.h + margin) - y0 };
  const id = editor().selection[0];
  const src = o.removeSampleAll || !id ? await compositePixels() : overGray(pixelsOf(await renderLayers([id], true)));
  const { img } = fitImg(src, FILL_SIDE, area);
  const holeMask: Mask = { data: grown, width: W, height: H };
  const small = threshold(scaleMask(holeMask, img.width, img.height, area), 1);
  const out = await runAi({ task: 'inpaint', model: o.removeModel, image: img, mask: { data: small, width: img.width, height: img.height } }, { label: 'Removing', purpose: 'Remove' });
  if (!out) return false;
  // The result back at full size, kept only inside the hole with a soft edge.
  const fill = new OffscreenCanvas(area.w, area.h);
  const fg = fill.getContext('2d', { willReadFrequently: true })!;
  fg.imageSmoothingQuality = 'high';
  fg.drawImage(imageCanvas(toImageData(out)), 0, 0, area.w, area.h);
  // The fill's colours meet the picture at the hole's edge, with no outline.
  const fd = fg.getImageData(0, 0, area.w, area.h);
  const orig = new Uint8ClampedArray(area.w * area.h * 4);
  const rim = new Uint8Array(area.w * area.h);
  for (let y = 0; y < area.h; y++) {
    const from = ((area.y + y) * W + area.x) * 4;
    orig.set(src.data.subarray(from, from + area.w * 4), y * area.w * 4);
    rim.set(grown.subarray((area.y + y) * W + area.x, (area.y + y) * W + area.x + area.w), y * area.w);
  }
  matchEdges(fd.data, orig, rim, area.w, area.h);
  fg.putImageData(fd, 0, 0);
  const edge = new OffscreenCanvas(area.w, area.h);
  const eg = edge.getContext('2d')!;
  eg.filter = 'blur(1px)';
  eg.drawImage(maskToCanvas(grown, W, H), area.x, area.y, area.w, area.h, 0, 0, area.w, area.h);
  fg.globalCompositeOperation = 'destination-in';
  fg.drawImage(edge, 0, 0);
  store.beginGesture();
  try {
    const t = removalTarget(label);
    if (!t) return false;
    return drawOnTarget(t, label, (g) => g.drawImage(fill, area.x, area.y), 'source-over', { clip: false, area });
  } finally {
    store.endGesture();
  }
}

/** Remove what's selected and fill it from its surroundings. */
export async function removeSelection(): Promise<boolean> {
  const m = selection.mask();
  if (!m) {
    toast('Select what to remove first, with any selection tool.', 'info');
    return false;
  }
  const done = await removeArea(m, 'Remove selected area');
  if (done) selection.deselect();
  return done;
}

/** The Remove tool's stroke (canvas pixels): remove what was painted over. */
export function removeStroke(pts: Pt[], size: number): Promise<boolean> {
  const seq = seqNow();
  const W = seq.settings.width;
  const H = seq.settings.height;
  const c = new OffscreenCanvas(W, H);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.strokeStyle = g.fillStyle = '#fff';
  g.lineWidth = size;
  g.lineCap = g.lineJoin = 'round';
  if (pts.length === 1) {
    g.beginPath();
    g.arc(pts[0].x, pts[0].y, size / 2, 0, Math.PI * 2);
    g.fill();
  } else {
    g.beginPath();
    g.moveTo(pts[0].x, pts[0].y);
    for (const p of pts) g.lineTo(p.x, p.y);
    g.stroke();
  }
  const d = g.getImageData(0, 0, W, H).data;
  const hole = new Uint8Array(W * H);
  for (let i = 0; i < hole.length; i++) hole[i] = d[i * 4 + 3];
  return removeArea(hole, 'Remove');
}

// ─── upscale and clean-up ───────────────────────────────────────────────────

/** Whether a layer has pixels the model can enlarge (pixel and image layers). */
const enlargeable = (type: string) => type === 'raster' || type === 'media';

/**
 * Enlarge the whole image 2× or 4×. Pixel and image layers are enlarged by Real-ESRGAN (image
 * layers become pixel layers); text and fill layers are scaled and stay editable.
 */
export async function upscaleImage(f: 2 | 4): Promise<boolean> {
  const seq = seqNow();
  const W = seq.settings.width;
  const H = seq.settings.height;
  if (W * f > MAX_CANVAS || H * f > MAX_CANVAS) {
    toast(`${f}× would make the image larger than ${MAX_CANVAS} pixels on a side. Choose 2×, or crop first.`, 'warn');
    return false;
  }
  const list = layers(seq).filter((l) => l.clip && enlargeable(l.clip.type));
  const pixels = new Map<string, RasterRef>();
  let i = 0;
  for (const l of list) {
    i++;
    const own = pixelsOf(await renderLayers([l.clip!.id], true));
    const out = await runAi({ task: 'upscale', image: bleed(own), scale: f }, { label: list.length > 1 ? `Upscaling ${l.track.name}, ${i} of ${list.length}` : `Upscaling ${l.track.name}`, purpose: 'Upscale' });
    if (!out) return false;
    const img = toImageData(out);
    pixels.set(l.clip!.id, rasters.createRaster(out.width, out.height, (ctx) => ctx.putImageData(img, 0, 0)));
  }
  const { resizeImage } = await import('./image');
  const ids = resizeImage(W * f, H * f, { label: `Upscale ${f}× with AI`, pixels });
  const sel = editor().selection[0];
  if (sel && ids.has(sel)) selectClip(ids.get(sel)!);
  return true;
}

/**
 * Clean up noise and compression in the selected layer with Real-ESRGAN at the same size. The
 * result is a new layer above it, so the original stays for comparison.
 */
export async function restoreLayer(): Promise<boolean> {
  const layer = selectedLayer();
  if (!layer?.clip || !enlargeable(layer.clip.type)) {
    toast('Select an image or pixel layer to clean up.', 'info');
    return false;
  }
  const seq = seqNow();
  const own = pixelsOf(await renderLayers([layer.clip.id], true));
  const out = await runAi({ task: 'upscale', image: bleed(own), scale: 1 }, { label: `Cleaning up ${layer.track.name}`, purpose: 'Clean up noise and compression' });
  if (!out) return false;
  const img = toImageData(out);
  const raster = rasters.createRaster(seq.settings.width, seq.settings.height, (ctx) => ctx.putImageData(img, 0, 0));
  insertPixelLayer('Clean up noise and compression', raster, `${layer.track.name} cleaned up`, layer.track.id);
  return true;
}

// ─── depth ──────────────────────────────────────────────────────────────────

/** How near each pixel of `img` is (255 = nearest), at the size of `img`. */
export async function depthMap(img: ImageData): Promise<Uint8Array | null> {
  const { img: small } = fitImg(img, 1024);
  const m = await runAi({ task: 'depth', image: small }, { label: 'Estimating depth', purpose: 'Lens blur' });
  return m && scaleMask(m, img.width, img.height);
}
