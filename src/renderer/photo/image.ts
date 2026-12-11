/**
 * Changes to the whole image: crop, rotate, flip and resize. Pixel layers that are only moved are
 * transformed pixel for pixel (rotating by 90° and flipping lose nothing); other layers get the
 * same change through their transform, so they stay editable. Masks follow their layers.
 */
import type { Clip, Param, RasterRef } from '@core/model';
import { canvas, MAX_CANVAS } from '@core/photo';
import { maskBounds } from '@core/pixels';
import { actSeq, store } from '../state/project';
import { toast } from '../state/editor';
import * as rasters from './raster';
import * as selection from './selection';
import { isPlain, layerMatrix, type IRect } from './geometry';
import { compositePixels } from './render';
import { replaceWithPixels } from './ops';

const seqNow = () => canvas(store.state)!;

function shiftParam(p: Param, d: number) {
  p.value += d;
  for (const k of p.keys ?? []) k.v += d;
}
function scaleParam(p: Param, f: number) {
  p.value *= f;
  for (const k of p.keys ?? []) k.v *= f;
}

/**
 * Image layers scaled to fit the canvas would re-fit to a new canvas size: pin them at the scale
 * they have now, so they keep their size on screen. Call inside the edit, before resizing.
 */
function pinFit(s: ReturnType<typeof seqNow>, media: typeof store.state.media) {
  const W = s.settings.width;
  const H = s.settings.height;
  for (const c of Object.values(s.clips)) {
    const v = c.video;
    if (!v || c.type !== 'media' || v.fit === 'none' || !c.mediaId) continue;
    const info = media[c.mediaId]?.video;
    if (!info) continue;
    const rot90 = Math.abs(info.rotation ?? 0) % 180 === 90;
    const nw = rot90 ? info.height : info.width;
    const nh = rot90 ? info.width : info.height;
    if (v.fit === 'stretch') {
      scaleParam(v.transform.scaleX, W / nw);
      scaleParam(v.transform.scaleY, H / nh);
    } else scaleParam(v.transform.scale, v.fit === 'fill' ? Math.max(W / nw, H / nh) : Math.min(W / nw, H / nh));
    v.fit = 'none';
  }
}

/** Draw a raster into a new one of size w × h through `place` (raster pixels → new pixels). */
function redraw(ref: RasterRef, w: number, h: number, place: DOMMatrix, background?: string): RasterRef {
  const e = rasters.entry(ref.id);
  return rasters.createRaster(w, h, (ctx) => {
    if (background) {
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, w, h);
    }
    if (!e) return;
    ctx.imageSmoothingQuality = 'high';
    ctx.setTransform(place);
    ctx.drawImage(e.canvas, 0, 0);
  });
}

/**
 * Crop the canvas to r (canvas pixels). With `deletePixels`, pixel layers and masks keep only
 * what's inside; otherwise everything stays and can be brought back by enlarging the canvas.
 */
export function cropTo(r0: IRect, deletePixels: boolean) {
  const seq = seqNow();
  const W = seq.settings.width;
  const H = seq.settings.height;
  const r = { x: Math.round(r0.x), y: Math.round(r0.y), w: Math.max(1, Math.round(r0.w)), h: Math.max(1, Math.round(r0.h)) };
  if (r.x === 0 && r.y === 0 && r.w === W && r.h === H) return;
  // Layers are placed from the canvas centre: keep each where it was relative to the crop.
  const dx = r.x + r.w / 2 - W / 2;
  const dy = r.y + r.h / 2 - H / 2;
  const pixels = new Map<string, RasterRef>();
  const masks = new Map<string, RasterRef>();
  if (deletePixels) {
    for (const c of Object.values(seq.clips)) {
      if (c.type === 'raster' && c.raster && isPlain(c)) {
        const m = layerMatrix(c, W, H, c.raster.width, c.raster.height);
        pixels.set(c.id, redraw(c.raster, r.w, r.h, new DOMMatrix().translate(m.e - r.x, m.f - r.y)));
      }
      const mk = c.video?.mask;
      if (mk) masks.set(c.id, redraw(mk.raster, r.w, r.h, new DOMMatrix().translate((W - mk.raster.width) / 2 + (mk.x ?? 0) - r.x, (H - mk.raster.height) / 2 + (mk.y ?? 0) - r.y), '#ffffff'));
    }
  }
  actSeq('Crop', (s, p) => {
    pinFit(s, p.media);
    s.settings.width = r.w;
    s.settings.height = r.h;
    for (const c of Object.values(s.clips)) {
      const v = c.video;
      if (!v) continue;
      const px = pixels.get(c.id);
      if (px) {
        c.raster = px;
        v.transform.x.value = 0;
        v.transform.y.value = 0;
      } else {
        shiftParam(v.transform.x, -dx);
        shiftParam(v.transform.y, -dy);
      }
      if (v.mask) {
        const mr = masks.get(c.id);
        if (mr) {
          v.mask.raster = mr;
          v.mask.x = 0;
          v.mask.y = 0;
        } else {
          v.mask.x = (v.mask.x ?? 0) - dx;
          v.mask.y = (v.mask.y ?? 0) - dy;
        }
      }
    }
  });
  selection.ensureSize(r.w, r.h);
}

export function cropToSelection() {
  const b = selection.bounds();
  if (!b) return toast('Make a selection first, then crop to it.', 'warn');
  cropTo(b, true);
}

/** Crop away transparent edges. */
export async function trim() {
  const seq = seqNow();
  const img = await compositePixels();
  const b = maskBounds(img.data, img.width, img.height, 4, 3);
  if (!b) return toast('The image is fully transparent, so there is nothing to trim to.', 'warn');
  if (b.w === seq.settings.width && b.h === seq.settings.height) return toast('There are no transparent edges to trim.', 'info');
  cropTo(b, true);
}

/** Rotate the whole image by 90° steps (clockwise when positive). */
export function rotateCanvas(deg: 90 | -90 | 180) {
  const seq = seqNow();
  const W = seq.settings.width;
  const H = seq.settings.height;
  const quarter = deg !== 180;
  const NW = quarter ? H : W;
  const NH = quarter ? W : H;
  // A point (x, y) from the centre, y down, rotated clockwise by deg.
  const rot = (x: number, y: number): [number, number] => (deg === 90 ? [-y, x] : deg === -90 ? [y, -x] : [-x, -y]);
  /** Raster turned in place, the same way. */
  const turned = (ref: RasterRef) => {
    const w = quarter ? ref.height : ref.width;
    const h = quarter ? ref.width : ref.height;
    return redraw(ref, w, h, new DOMMatrix().translate(w / 2, h / 2).rotate(deg).translate(-ref.width / 2, -ref.height / 2));
  };
  const pixels = new Map<string, RasterRef>();
  const masks = new Map<string, RasterRef>();
  for (const c of Object.values(seq.clips)) {
    if (c.type === 'raster' && c.raster && isPlain(c)) pixels.set(c.id, turned(c.raster));
    if (c.video?.mask) masks.set(c.id, turned(c.video.mask.raster));
  }
  actSeq(deg === 180 ? 'Rotate 180°' : deg === 90 ? 'Rotate 90° clockwise' : 'Rotate 90° counterclockwise', (s, p) => {
    pinFit(s, p.media);
    s.settings.width = NW;
    s.settings.height = NH;
    for (const c of Object.values(s.clips)) {
      const v = c.video;
      if (!v) continue;
      const [x, y] = rot(v.transform.x.value, v.transform.y.value);
      v.transform.x.value = x;
      v.transform.y.value = y;
      const px = pixels.get(c.id);
      if (px) c.raster = px;
      else v.transform.rotation.value += deg;
      if (v.mask) {
        const [mx, my] = rot(v.mask.x ?? 0, v.mask.y ?? 0);
        v.mask.raster = masks.get(c.id) ?? v.mask.raster;
        v.mask.x = mx;
        v.mask.y = my;
      }
    }
  });
  selection.ensureSize(NW, NH);
}

/** Mirror the whole image horizontally or vertically. */
export function flipCanvas(dir: 'h' | 'v') {
  const seq = seqNow();
  const flipped = (ref: RasterRef) => redraw(ref, ref.width, ref.height, dir === 'h' ? new DOMMatrix([-1, 0, 0, 1, ref.width, 0]) : new DOMMatrix([1, 0, 0, -1, 0, ref.height]));
  const pixels = new Map<string, RasterRef>();
  const masks = new Map<string, RasterRef>();
  for (const c of Object.values(seq.clips)) {
    if (c.type === 'raster' && c.raster && isPlain(c)) pixels.set(c.id, flipped(c.raster));
    if (c.video?.mask) masks.set(c.id, flipped(c.video.mask.raster));
  }
  actSeq(dir === 'h' ? 'Flip horizontal' : 'Flip vertical', (s) => {
    for (const c of Object.values(s.clips)) {
      const v = c.video;
      if (!v) continue;
      const t = v.transform;
      if (dir === 'h') t.x.value = -t.x.value;
      else t.y.value = -t.y.value;
      const px = pixels.get(c.id);
      if (px) c.raster = px;
      else {
        t.rotation.value = -t.rotation.value;
        if (dir === 'h') t.flipH = !t.flipH;
        else t.flipV = !t.flipV;
      }
      if (v.mask) {
        v.mask.raster = masks.get(c.id) ?? v.mask.raster;
        if (dir === 'h') v.mask.x = -(v.mask.x ?? 0);
        else v.mask.y = -(v.mask.y ?? 0);
      }
    }
  });
  if (selection.has()) selection.clear();
}

/**
 * Resample the whole image to w × h pixels. `pixels` gives finished pictures (canvas sized at the
 * new size) for some layers, which then become pixel layers with them (AI upscaling). Returns the
 * new ids of layers that were replaced.
 */
export function resizeImage(w: number, h: number, opts: { label?: string; pixels?: Map<string, RasterRef> } = {}): Map<string, string> {
  const seq = seqNow();
  const W = seq.settings.width;
  const H = seq.settings.height;
  const replaced = new Map<string, string>();
  w = Math.round(Math.min(MAX_CANVAS, Math.max(1, w)));
  h = Math.round(Math.min(MAX_CANVAS, Math.max(1, h)));
  if (w === W && h === H) return replaced;
  const sx = w / W;
  const sy = h / H;
  const scaled = (ref: RasterRef) => {
    const nw = Math.max(1, Math.round(ref.width * sx));
    const nh = Math.max(1, Math.round(ref.height * sy));
    return redraw(ref, nw, nh, new DOMMatrix().scale(nw / ref.width, nh / ref.height));
  };
  const given = opts.pixels ?? new Map<string, RasterRef>();
  const pixels = new Map<string, RasterRef>();
  const masks = new Map<string, RasterRef>();
  for (const c of Object.values(seq.clips)) {
    if (c.type === 'raster' && c.raster && isPlain(c) && !given.has(c.id)) pixels.set(c.id, scaled(c.raster));
    if (c.video?.mask) masks.set(c.id, scaled(c.video.mask.raster));
  }
  actSeq(opts.label ?? 'Image size', (s, p) => {
    pinFit(s, p.media);
    s.settings.width = w;
    s.settings.height = h;
    for (const c of Object.values(s.clips) as Clip[]) {
      const v = c.video;
      if (!v) continue;
      scaleParam(v.transform.x, sx);
      scaleParam(v.transform.y, sy);
      const px = pixels.get(c.id);
      if (px) c.raster = px;
      else {
        scaleParam(v.transform.scaleX, sx);
        scaleParam(v.transform.scaleY, sy);
      }
      if (v.mask) {
        v.mask.raster = masks.get(c.id) ?? v.mask.raster;
        v.mask.x = (v.mask.x ?? 0) * sx;
        v.mask.y = (v.mask.y ?? 0) * sy;
        v.mask.feather *= Math.sqrt(sx * sy);
      }
      const done = given.get(c.id);
      if (done) replaced.set(c.id, replaceWithPixels(s, c, done, true));
    }
  });
  selection.ensureSize(w, h);
  return replaced;
}
