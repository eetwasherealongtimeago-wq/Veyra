/**
 * Photo edits that change pixels or layers as a whole: fill, clear, paint bucket, gradient, layer
 * via copy, merge, flatten, rasterize, and layer masks. Each is one undo step.
 */
import { createRasterClip } from '@core/factory';
import type { Clip, RasterRef } from '@core/model';
import { addLayer, canvas, layerOfClip, layers, LAYER_DURATION } from '@core/photo';
import { floodMask } from '@core/pixels';
import { actSeq, store } from '../state/project';
import { editor, toast, useEditor } from '../state/editor';
import * as rasters from './raster';
import * as selection from './selection';
import { isPlain, transformRect, intersectRect, type IRect } from './geometry';
import { maskGray, paintTarget, setRev, type PaintTarget } from './paint';
import { compositePixels, pixelsOf, renderLayers } from './render';
import { photoState, usePhoto } from './state';

const seqNow = () => canvas(store.state)!;

export function selectClip(id: string | null) {
  useEditor.setState({ selection: id ? [id] : [], selectedTransition: null });
}

/** The selected layer's paint target, or a toast saying why there isn't one. */
function target(): PaintTarget | null {
  const r = paintTarget();
  if (!r.ok) {
    toast(r.reason, 'warn', r.rasterize ? { label: 'Rasterize', run: () => void rasterizeSelected() } : undefined);
    return null;
  }
  return r.target;
}

/**
 * The part of a raster an edit can touch, from canvas pixels mapped to the raster: `area`, or with
 * it undefined the selection's bounds; all of it when that's null.
 */
function editRect(t: PaintTarget, e: { width: number; height: number }, area?: IRect | null): IRect | null {
  const all = { x: 0, y: 0, w: e.width, h: e.height };
  const b = area === undefined ? selection.bounds() : area;
  if (!b) return all;
  return intersectRect(transformRect(t.toCanvas.inverse(), b), all);
}

export interface DrawOptions {
  /** Keep the drawing inside the selection (default true). */
  clip?: boolean;
  /** Canvas pixels the drawing can touch, so only that much is kept for undo. */
  area?: IRect;
}

/**
 * Draw over a raster (in canvas pixels via `draw`), limited to the selection, as one undo step.
 * `mode` is how the drawing combines with the pixels already there.
 */
export function drawOnTarget(t: PaintTarget, label: string, draw: (g: OffscreenCanvasRenderingContext2D) => void, mode: GlobalCompositeOperation = 'source-over', opts: DrawOptions = {}): boolean {
  const e = rasters.entry(t.rasterId);
  if (!e) return false;
  const clip = opts.clip ?? true;
  const r = editRect(t, e, opts.area ?? (clip ? undefined : null));
  if (!r) return false;
  const layer = new OffscreenCanvas(e.width, e.height);
  const g = layer.getContext('2d')!;
  g.setTransform(t.toCanvas);
  draw(g);
  g.setTransform(1, 0, 0, 1, 0, 0);
  if (clip) selection.clipTo(g, t.toCanvas);
  const before = e.ctx.getImageData(r.x, r.y, r.w, r.h);
  e.ctx.save();
  e.ctx.globalCompositeOperation = mode;
  e.ctx.drawImage(layer, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
  e.ctx.restore();
  const rev = rasters.commit(t.rasterId, r, before);
  void rasters.pushRect(t.rasterId, r);
  setRev(t, rev, label);
  return true;
}

const coverAll = (g: OffscreenCanvasRenderingContext2D) => {
  const seq = seqNow();
  // Generous bounds: the layer may extend past the canvas.
  const W = seq.settings.width;
  const H = seq.settings.height;
  g.fillRect(-W * 4, -H * 4, W * 9, H * 9);
};

/** Fill the selection (or the whole layer) with the foreground, background or a color. */
export function fill(what: 'fg' | 'bg' | string = 'fg') {
  const t = target();
  if (!t) return;
  const { fg, bg } = photoState();
  const color = what === 'fg' ? fg : what === 'bg' ? bg : what;
  drawOnTarget(t, 'Fill', (g) => {
    g.fillStyle = t.kind === 'mask' ? maskGray(color) : color;
    coverAll(g);
  });
}

/** Delete the selected pixels (a mask turns black there, hiding the layer). */
export function clearSelected(): boolean {
  if (!selection.has()) return false;
  const t = target();
  if (!t) return true;
  if (t.kind === 'mask')
    drawOnTarget(t, 'Clear', (g) => {
      g.fillStyle = '#000000';
      coverAll(g);
    });
  else
    drawOnTarget(
      t,
      'Clear',
      (g) => {
        g.fillStyle = '#ffffff';
        coverAll(g);
      },
      'destination-out',
    );
  return true;
}

/** Paint bucket at a canvas point: fill similar, connected pixels with the foreground color. */
export async function paintBucket(p: { x: number; y: number }) {
  const t = target();
  if (!t) return;
  const e = rasters.entry(t.rasterId);
  if (!e) return;
  const o = photoState().options;
  const seq = seqNow();
  const W = seq.settings.width;
  const H = seq.settings.height;
  const clip = seq.clips[t.clipId];
  const color = t.kind === 'mask' ? maskGray(photoState().fg) : photoState().fg;
  let region: OffscreenCanvas;
  if (!o.fillSampleAll && (t.kind === 'mask' || isPlain(clip))) {
    // Straight on the raster's own pixels.
    const rp = t.toCanvas.inverse().transformPoint(p);
    const img = e.ctx.getImageData(0, 0, e.width, e.height);
    region = maskCanvas(floodMask(img.data, e.width, e.height, rp.x, rp.y, o.fillTolerance, o.fillContiguous), e.width, e.height);
  } else {
    const img = o.fillSampleAll ? await compositePixels() : pixelsOf(await renderLayers([t.clipId], true));
    const m = floodMask(img.data, W, H, p.x, p.y, o.fillTolerance, o.fillContiguous);
    const c = maskCanvas(m, W, H);
    region = new OffscreenCanvas(e.width, e.height);
    const g = region.getContext('2d')!;
    g.setTransform(t.toCanvas.inverse());
    g.drawImage(c, 0, 0);
  }
  const rg = region.getContext('2d')!;
  rg.globalCompositeOperation = 'source-in';
  rg.fillStyle = color;
  rg.fillRect(0, 0, region.width, region.height);
  drawOnTarget(t, 'Paint bucket', (g) => {
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(region, 0, 0);
  });
}

/** White pixels with the mask as alpha. */
export function maskCanvas(m: Uint8Array, w: number, h: number): OffscreenCanvas {
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext('2d')!;
  const img = g.createImageData(w, h);
  for (let i = 0; i < m.length; i++) {
    const j = i * 4;
    img.data[j] = img.data[j + 1] = img.data[j + 2] = 255;
    img.data[j + 3] = m[i];
  }
  g.putImageData(img, 0, 0);
  return c;
}

/** Gradient from a to b (canvas pixels): foreground to background or to transparent. */
export function gradient(a: { x: number; y: number }, b: { x: number; y: number }) {
  const t = target();
  if (!t) return;
  const o = photoState().options;
  const { fg, bg } = photoState();
  const c0 = t.kind === 'mask' ? maskGray(fg) : fg;
  const c1 = o.gradientTo === 'transparent' ? 'rgba(0,0,0,0)' : t.kind === 'mask' ? maskGray(bg) : bg;
  drawOnTarget(t, 'Gradient', (g) => {
    const r = Math.hypot(b.x - a.x, b.y - a.y);
    const grad = o.gradientKind === 'radial' ? g.createRadialGradient(a.x, a.y, 0, a.x, a.y, Math.max(1, r)) : g.createLinearGradient(a.x, a.y, b.x, b.y);
    grad.addColorStop(0, c0);
    if (o.gradientTo === 'transparent' && c0.startsWith('#')) {
      const n = parseInt(c0.slice(1, 7), 16);
      grad.addColorStop(1, `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},0)`);
    } else grad.addColorStop(1, c1);
    g.fillStyle = grad;
    coverAll(g);
  });
}

// ─── layers ─────────────────────────────────────────────────────────────────

/** A raster the size of the canvas holding a bitmap. */
function rasterOf(bmp: ImageBitmap | OffscreenCanvas, w: number, h: number): RasterRef {
  return rasters.createRaster(w, h, (ctx) => ctx.drawImage(bmp, 0, 0, w, h));
}

export function nextName(base: string): string {
  const used = new Set(layers(seqNow()).map((l) => l.track.name));
  for (let i = 1; ; i++) if (!used.has(`${base} ${i}`)) return `${base} ${i}`;
}

/** Insert a pixel layer above `aboveTrackId` (or on top) and select it. Returns the new clip id. */
export function insertPixelLayer(label: string, raster: RasterRef, name: string, aboveTrackId: string | null): string | null {
  let id: string | null = null;
  actSeq(label, (s) => {
    id = addLayer(s, { kind: 'pixels', raster, name }, aboveTrackId);
  });
  selectClip(id);
  return id;
}

/** Ctrl+J: the selected pixels (or with nothing selected, the whole layer) as a new layer. `cut` also deletes them. */
export async function layerVia(cut: boolean) {
  const seq = seqNow();
  const id = editor().selection[0];
  const layer = id ? layerOfClip(seq, id) : null;
  if (!layer?.clip) return;
  if (!selection.has()) {
    if (!cut) (await import('../services/photo')).duplicateSelectedLayer();
    return;
  }
  const W = seq.settings.width;
  const H = seq.settings.height;
  const bmp = await renderLayers([layer.clip.id], true);
  const c = new OffscreenCanvas(W, H);
  const g = c.getContext('2d')!;
  g.drawImage(bmp, 0, 0);
  bmp.close();
  selection.clipTo(g, new DOMMatrix());
  const raster = rasterOf(c, W, H);
  store.beginGesture();
  try {
    if (cut) clearSelected();
    insertPixelLayer(cut ? 'Layer via cut' : 'Layer via copy', raster, nextName('Layer'), layer.track.id);
  } finally {
    store.endGesture();
  }
}

/** Replace a layer's content with pixels, keeping its name, opacity, blending and (optionally) its mask. */
export function replaceWithPixels(s: ReturnType<typeof seqNow>, old: Clip, raster: RasterRef, keepMask: boolean): string {
  const c = createRasterClip(old.trackId, 0, LAYER_DURATION, raster, old.name);
  c.video!.opacity = structuredClone({ value: old.video?.opacity.value ?? 100 });
  c.video!.blendMode = old.video?.blendMode ?? 'normal';
  if (keepMask && old.video?.mask) c.video!.mask = structuredClone({ ...old.video.mask, raster: { ...old.video.mask.raster } });
  delete s.clips[old.id];
  s.clips[c.id] = c;
  return c.id;
}

/** Turn a text, image or fill layer into pixels (effects and color are applied). */
export async function rasterizeSelected() {
  const seq = seqNow();
  const id = editor().selection[0];
  const layer = id ? layerOfClip(seq, id) : null;
  if (!layer?.clip || layer.clip.type === 'raster' || layer.clip.type === 'adjustment') return;
  const W = seq.settings.width;
  const H = seq.settings.height;
  const bmp = await renderLayers([layer.clip.id], true);
  const raster = rasterOf(bmp, W, H);
  bmp.close();
  let nid: string | null = null;
  actSeq('Rasterize layer', (s) => {
    const old = s.clips[layer.clip!.id];
    if (old) nid = replaceWithPixels(s, old as Clip, raster, true);
  });
  selectClip(nid);
}

/** Merge the selected layer into the one below it. */
export async function mergeDown() {
  const seq = seqNow();
  const id = editor().selection[0];
  const list = layers(seq);
  const i = list.findIndex((l) => l.clip?.id === id);
  const top = list[i];
  const below = list[i + 1];
  if (!top?.clip || !below?.clip) return;
  if (top.track.muted || below.track.muted) return toast('Both layers need to be visible to merge them. Show them in the Layers panel, then merge again.', 'warn');
  const W = seq.settings.width;
  const H = seq.settings.height;
  const bmp = await renderLayers([below.clip.id, top.clip.id], false);
  const raster = rasterOf(bmp, W, H);
  bmp.close();
  let nid: string | null = null;
  actSeq('Merge down', (s) => {
    const lower = s.clips[below.clip!.id] as Clip;
    nid = replaceWithPixels(s, lower, raster, false);
    const c = s.clips[nid];
    c.video!.opacity.value = 100;
    c.video!.blendMode = 'normal';
    for (const k of Object.keys(s.clips)) if (s.clips[k].trackId === top.track.id) delete s.clips[k];
    s.videoTracks = s.videoTracks.filter((t) => t.id !== top.track.id);
  });
  selectClip(nid);
}

/** Flatten every visible layer into one. Hidden layers are discarded. */
export async function flatten() {
  const seq = seqNow();
  const list = layers(seq).filter((l) => l.clip && !l.track.muted);
  if (!list.length) return;
  const W = seq.settings.width;
  const H = seq.settings.height;
  const bmp = await renderLayers(list.map((l) => l.clip!.id).reverse(), false);
  const raster = rasterOf(bmp, W, H);
  bmp.close();
  let nid: string | null = null;
  actSeq('Flatten image', (s) => {
    for (const k of Object.keys(s.clips)) delete s.clips[k];
    s.videoTracks = [];
    nid = addLayer(s, { kind: 'pixels', raster, name: 'Background' }, null);
  });
  selectClip(nid);
}

// ─── masks ──────────────────────────────────────────────────────────────────

export type MaskInit = 'reveal' | 'hide' | 'selection' | 'hideSelection';

/** Add a mask to the selected layer: showing all, hiding all, or from the selection. */
export function addMask(init: MaskInit = selection.has() ? 'selection' : 'reveal') {
  const seq = seqNow();
  const id = editor().selection[0];
  const layer = id ? layerOfClip(seq, id) : null;
  if (!layer?.clip?.video) return;
  if (layer.clip.video.mask) return toast(`${layer.track.name} already has a mask. Select the mask to paint on it, or delete it first.`, 'warn');
  const W = seq.settings.width;
  const H = seq.settings.height;
  const sel = selection.canvasOf();
  const raster = rasters.createRaster(W, H, (ctx) => {
    const hide = init === 'hide' || init === 'selection';
    ctx.fillStyle = hide ? '#000000' : '#ffffff';
    ctx.fillRect(0, 0, W, H);
    if (sel && (init === 'selection' || init === 'hideSelection')) {
      // Paint the selection white (or black) through its alpha.
      const tint = new OffscreenCanvas(W, H);
      const tg = tint.getContext('2d')!;
      tg.drawImage(sel, 0, 0);
      tg.globalCompositeOperation = 'source-in';
      tg.fillStyle = init === 'selection' ? '#ffffff' : '#000000';
      tg.fillRect(0, 0, W, H);
      ctx.drawImage(tint, 0, 0);
    }
  });
  const cid = layer.clip.id;
  actSeq('Add layer mask', (s) => {
    const c = s.clips[cid];
    if (c?.video) c.video.mask = { raster, enabled: true, invert: false, density: 1, feather: 0 };
  });
  if (init === 'selection' || init === 'hideSelection') selection.deselect();
  usePhoto.setState({ target: 'mask' });
}

function selectedMaskClip(): Clip | null {
  const seq = seqNow();
  const id = editor().selection[0];
  const c = id ? seq.clips[id] : null;
  return c?.video?.mask ? c : null;
}

export function deleteMask() {
  const c = selectedMaskClip();
  if (!c) return;
  actSeq('Delete layer mask', (s) => {
    delete s.clips[c.id].video!.mask;
  });
  usePhoto.setState({ target: 'pixels' });
}

export function setMask(patch: { enabled?: boolean; invert?: boolean; density?: number; feather?: number }, label = 'Layer mask', gesture?: string) {
  const c = selectedMaskClip();
  if (!c) return;
  actSeq(
    label,
    (s) => {
      Object.assign(s.clips[c.id].video!.mask!, patch);
    },
    gesture ? { gesture } : {},
  );
}

/** Invert the mask's pixels (black becomes white). */
export function invertMaskPixels() {
  const c = selectedMaskClip();
  if (!c) return;
  const m = c.video!.mask!;
  const e = rasters.entry(m.raster.id);
  if (!e) return;
  const rev = rasters.replace(m.raster.id, (ctx) => {
    ctx.save();
    ctx.globalCompositeOperation = 'difference';
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, e.width, e.height);
    ctx.restore();
  });
  actSeq('Invert mask', (s) => {
    s.clips[c.id].video!.mask!.raster.rev = rev;
  });
}

/** Bake the mask into the layer's pixels and remove it. */
export async function applyMask() {
  const c = selectedMaskClip();
  if (!c) return;
  const seq = seqNow();
  const W = seq.settings.width;
  const H = seq.settings.height;
  const bmp = await renderLayers([c.id], true, true);
  const raster = rasterOf(bmp, W, H);
  bmp.close();
  let nid: string | null = null;
  actSeq('Apply layer mask', (s) => {
    nid = replaceWithPixels(s, s.clips[c.id] as Clip, raster, false);
  });
  selectClip(nid);
  usePhoto.setState({ target: 'pixels' });
}

/** Select a layer's opaque pixels (Ctrl-click its thumbnail). */
export async function selectLayerPixels(clipId: string, op: Parameters<typeof selection.fromMask>[0] = 'new') {
  const img = pixelsOf(await renderLayers([clipId], true));
  const m = new Uint8Array(img.width * img.height);
  for (let i = 0; i < m.length; i++) m[i] = img.data[i * 4 + 3];
  selection.fromMask(op, m);
}

/** Select from a mask raster's gray values (Ctrl-click a mask thumbnail). */
export function selectMaskPixels(clipId: string) {
  const seq = seqNow();
  const mk = seq.clips[clipId]?.video?.mask;
  const e = mk && rasters.entry(mk.raster.id);
  if (!mk || !e) return;
  const W = seq.settings.width;
  const H = seq.settings.height;
  const c = new OffscreenCanvas(W, H);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, W, H);
  g.drawImage(e.canvas, (W - e.width) / 2 + (mk.x ?? 0), (H - e.height) / 2 + (mk.y ?? 0));
  const img = g.getImageData(0, 0, W, H).data;
  const m = new Uint8Array(W * H);
  for (let i = 0; i < m.length; i++) m[i] = img[i * 4];
  selection.fromMask('new', m);
}
