/**
 * Painting on photo layers and masks: brush, eraser, clone stamp and healing brush.
 *
 * A stroke stamps dabs into a stroke buffer (flow sets how much each dab adds); every frame the
 * touched area of the raster is rebuilt from a copy taken when the stroke began, with the buffer
 * drawn over it at the stroke opacity and limited to the selection. So a stroke never builds up
 * past its opacity, and the whole stroke is one undo step.
 */
import type { Clip } from '@core/model';
import { canvas, layerOfClip } from '@core/photo';
import { actSeq, store } from '../state/project';
import { editor } from '../state/editor';
import * as rasters from './raster';
import * as selection from './selection';
import { layerMatrix, maskMatrix, type IRect, intersectRect, unionRect } from './geometry';
import { photoState, type BrushOptions, type BrushTool } from './state';
import { compositePixels } from './render';

export interface PaintTarget {
  kind: 'pixels' | 'mask';
  clipId: string;
  rasterId: string;
  /** Raster pixel → canvas pixel. */
  toCanvas: DOMMatrix;
  layerName: string;
}

export type TargetResult = { ok: true; target: PaintTarget } | { ok: false; reason: string; rasterize?: boolean };

/** What painting changes now: the selected layer's mask (when chosen) or its pixels. */
export function paintTarget(): TargetResult {
  const seq = canvas(store.state);
  const id = editor().selection[0];
  const layer = seq && id ? layerOfClip(seq, id) : null;
  if (!seq || !layer?.clip) return { ok: false, reason: 'Select a layer to paint on, or add a new layer with Layer, New layer.' };
  const clip = layer.clip;
  if (layer.track.locked) return { ok: false, reason: `${layer.track.name} is locked. Unlock it in the Layers panel to paint on it.` };
  const W = seq.settings.width;
  const H = seq.settings.height;
  if (photoState().target === 'mask' && clip.video?.mask) {
    const m = clip.video.mask;
    return { ok: true, target: { kind: 'mask', clipId: clip.id, rasterId: m.raster.id, toCanvas: maskMatrix(m, W, H), layerName: layer.track.name } };
  }
  if (clip.type === 'raster' && clip.raster) {
    return { ok: true, target: { kind: 'pixels', clipId: clip.id, rasterId: clip.raster.id, toCanvas: layerMatrix(clip, W, H, clip.raster.width, clip.raster.height), layerName: layer.track.name } };
  }
  const what = clip.type === 'text' ? 'a text layer' : clip.type === 'color' ? 'a color fill layer' : clip.type === 'adjustment' ? 'an adjustment layer' : 'an image layer';
  return { ok: false, reason: `${layer.track.name} is ${what}, which can't be painted on directly. Rasterize it first, or paint on a new layer.`, rasterize: clip.type !== 'adjustment' };
}

/** Point the document at a raster's new revision. */
export function setRev(t: PaintTarget, rev: string, label: string) {
  actSeq(label, (s) => {
    const c = s.clips[t.clipId];
    if (!c) return;
    if (t.kind === 'mask' && c.video?.mask) c.video.mask.raster.rev = rev;
    else if (c.raster) c.raster.rev = rev;
  });
}

/** A color as the gray a mask stores (its luminance). */
export function maskGray(color: string): string {
  const c = parseHex(color);
  const y = Math.round(0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]);
  return `rgb(${y},${y},${y})`;
}

export function parseHex(color: string): [number, number, number, number] {
  const m = /^#?([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color.trim());
  if (!m) return [0, 0, 0, 255];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, m[2] ? parseInt(m[2], 16) : 255];
}

// ─── clone source ───────────────────────────────────────────────────────────

let cloneSource: { x: number; y: number } | null = null;
let cloneOffset: { x: number; y: number } | null = null;
const sourceListeners = new Set<() => void>();

/** Alt-click with the clone stamp or healing brush: where pixels are copied from (canvas pixels). */
export function setCloneSource(p: { x: number; y: number }) {
  cloneSource = { ...p };
  cloneOffset = null;
  for (const l of sourceListeners) l();
}
export const getCloneSource = () => cloneSource;
export const getCloneOffset = () => cloneOffset;
export function onCloneSource(fn: () => void) {
  sourceListeners.add(fn);
  return () => sourceListeners.delete(fn);
}

/** Shift-click draws a straight line from where the last stroke ended (canvas pixels). */
let lastEnd: { x: number; y: number } | null = null;
export const lastStrokeEnd = () => lastEnd;

// ─── dabs ───────────────────────────────────────────────────────────────────

const dabCache = new Map<string, OffscreenCanvas>();

/** A round dab of the given diameter (raster pixels) and hardness (0 to 1), in `color`. */
function dab(diam: number, hardness: number, color: string): OffscreenCanvas {
  const d = Math.max(1, Math.round(diam * 4) / 4);
  const key = `${d}:${hardness}:${color}`;
  let c = dabCache.get(key);
  if (c) return c;
  if (dabCache.size > 64) dabCache.clear();
  const s = Math.ceil(d) + 2;
  c = new OffscreenCanvas(s, s);
  const g = c.getContext('2d')!;
  const r = d / 2;
  if (hardness >= 0.99 || d < 3) {
    g.fillStyle = color;
    g.beginPath();
    g.arc(s / 2, s / 2, Math.max(0.5, r), 0, Math.PI * 2);
    g.fill();
  } else {
    const grad = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, r);
    const rgb = /^rgb/.test(color) ? color.replace(/^rgb\((.*)\)$/, '$1') : parseHex(color).slice(0, 3).join(',');
    grad.addColorStop(0, `rgba(${rgb},1)`);
    grad.addColorStop(Math.min(0.98, hardness), `rgba(${rgb},1)`);
    // An eased fall-off looks closer to a Gaussian than a straight ramp.
    for (let i = 1; i <= 4; i++) {
      const k = i / 5;
      const pos = hardness + (1 - hardness) * k;
      const a = (1 - k) * (1 - k) * (3 - 2 * (1 - k));
      grad.addColorStop(Math.min(0.999, pos), `rgba(${rgb},${a.toFixed(3)})`);
    }
    grad.addColorStop(1, `rgba(${rgb},0)`);
    g.fillStyle = grad;
    g.fillRect(0, 0, s, s);
  }
  dabCache.set(key, c);
  return c;
}

// ─── strokes ────────────────────────────────────────────────────────────────

interface Sample {
  image: CanvasImageSource & { width: number; height: number };
  /** Sample pixel → canvas pixel. */
  toCanvas: DOMMatrix;
}

const LABELS: Record<BrushTool, string> = { brush: 'Brush', eraser: 'Eraser', clone: 'Clone stamp', heal: 'Healing brush' };

export class Stroke {
  private entry: NonNullable<ReturnType<typeof rasters.entry>>;
  private snapshot: OffscreenCanvas;
  private buffer: OffscreenCanvas;
  private bctx: OffscreenCanvasRenderingContext2D;
  private toRaster: DOMMatrix;
  /** Raster pixels per canvas pixel. */
  private k: number;
  private last: { x: number; y: number; p: number } | null = null;
  private carry = 0;
  private dirty: IRect | null = null;
  private frameDirty: IRect | null = null;
  private raf = 0;
  private color: string;
  private dabScratch: OffscreenCanvas | null = null;
  private lastCanvas: { x: number; y: number } | null = null;
  done = false;

  private constructor(
    readonly target: PaintTarget,
    readonly tool: BrushTool,
    private o: BrushOptions,
    private sample: Sample | null,
    private offset: { x: number; y: number },
  ) {
    const e = rasters.entry(target.rasterId);
    if (!e) throw new Error('The layer’s pixels are still loading. Try again in a moment');
    this.entry = e;
    this.snapshot = new OffscreenCanvas(e.width, e.height);
    this.snapshot.getContext('2d')!.drawImage(e.canvas, 0, 0);
    this.buffer = new OffscreenCanvas(e.width, e.height);
    this.bctx = this.buffer.getContext('2d')!;
    this.toRaster = target.toCanvas.inverse();
    const m = target.toCanvas;
    this.k = 1 / Math.sqrt(Math.abs(m.a * m.d - m.b * m.c) || 1);
    const { fg } = photoState();
    this.color = target.kind === 'mask' ? (tool === 'eraser' ? '#ffffff' : maskGray(fg)) : fg;
  }

  /** Start a stroke at a canvas point. Clone and heal first fetch what they sample. */
  static async begin(target: PaintTarget, tool: BrushTool, o: BrushOptions): Promise<Stroke> {
    let sample: Sample | null = null;
    if (tool === 'clone' || tool === 'heal') {
      if (!cloneSource) throw new Error('Alt-click where to copy pixels from first.');
      if (photoState().options.sampleAll) {
        const img = await compositePixels();
        const c = new OffscreenCanvas(img.width, img.height);
        c.getContext('2d')!.putImageData(img, 0, 0);
        sample = { image: c, toCanvas: new DOMMatrix() };
      }
    }
    const s = new Stroke(target, tool, o, sample, { x: 0, y: 0 });
    // Sampling the layer itself reads the copy taken at the start, so a stroke never copies what it just painted.
    if ((tool === 'clone' || tool === 'heal') && !s.sample) s.sample = { image: s.snapshot, toCanvas: target.toCanvas };
    return s;
  }

  /** Clone and heal: tie the source to the first point of the stroke. */
  startAt(p: { x: number; y: number }) {
    if ((this.tool === 'clone' || this.tool === 'heal') && cloneSource) {
      if (!photoState().options.aligned || !cloneOffset) cloneOffset = { x: cloneSource.x - p.x, y: cloneSource.y - p.y };
      this.offset = { ...cloneOffset };
    }
  }

  /** Add a point (canvas pixels) with pen pressure (1 for a mouse). */
  add(p: { x: number; y: number }, pressure = 1) {
    if (this.done) return;
    this.lastCanvas = p;
    const r = this.toRaster.transformPoint(p);
    const pt = { x: r.x, y: r.y, p: pressure };
    const diam = (q: number) => Math.max(1, this.o.size * this.k * (this.o.pressureSize ? q : 1));
    if (!this.last) {
      this.last = pt;
      this.stamp(pt.x, pt.y, diam(pressure));
    } else {
      const dx = pt.x - this.last.x;
      const dy = pt.y - this.last.y;
      const dist = Math.hypot(dx, dy);
      let t = this.carry;
      while (true) {
        const q = this.last.p + (pt.p - this.last.p) * Math.min(1, t / (dist || 1));
        const step = Math.max(0.5, (diam(q) * this.o.spacing) / 100);
        if (t + step > dist) {
          this.carry = t - dist;
          break;
        }
        t += step;
        const f = t / dist;
        this.stamp(this.last.x + dx * f, this.last.y + dy * f, diam(q));
      }
      this.last = pt;
    }
    if (!this.raf) this.raf = requestAnimationFrame(() => this.flush());
  }

  private stamp(x: number, y: number, d: number) {
    const hard = this.o.hardness / 100;
    const shape = dab(d, hard, this.tool === 'clone' || this.tool === 'heal' ? '#ffffff' : this.color);
    const s = shape.width;
    const left = x - s / 2;
    const top = y - s / 2;
    this.bctx.globalAlpha = this.o.flow / 100;
    if (this.sample) {
      // Pixels from the source point, cut to the dab's shape.
      if (!this.dabScratch || this.dabScratch.width < s) this.dabScratch = new OffscreenCanvas(s, s);
      const g = this.dabScratch.getContext('2d')!;
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.globalCompositeOperation = 'copy';
      g.clearRect(0, 0, this.dabScratch.width, this.dabScratch.height);
      // dab pixel (u, v) ← raster (left + u, top + v) → canvas → + offset → sample pixel
      const m = new DOMMatrix().translate(-left, -top).multiply(this.toRaster).translate(-this.offset.x, -this.offset.y).multiply(this.sample.toCanvas);
      g.setTransform(m);
      g.globalCompositeOperation = 'source-over';
      g.drawImage(this.sample.image, 0, 0);
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.globalCompositeOperation = 'destination-in';
      g.drawImage(shape, 0, 0);
      this.bctx.drawImage(this.dabScratch, 0, 0, s, s, left, top, s, s);
    } else this.bctx.drawImage(shape, left, top);
    const rect = { x: Math.floor(left), y: Math.floor(top), w: s + 2, h: s + 2 };
    this.frameDirty = unionRect(this.frameDirty, rect);
  }

  /** Rebuild the touched area of the raster and send it to the canvas. */
  private flush() {
    this.raf = 0;
    const r = this.frameDirty && intersectRect(this.frameDirty, { x: 0, y: 0, w: this.entry.width, h: this.entry.height });
    this.frameDirty = null;
    if (!r) return;
    this.dirty = unionRect(this.dirty, r);
    this.compose(r, this.buffer);
    void rasters.pushRect(this.target.rasterId, r);
  }

  /** Draw `src` (raster sized) over the start copy inside r, at the stroke opacity, limited to the selection. */
  private compose(r: IRect, src: OffscreenCanvas) {
    const scratch = new OffscreenCanvas(r.w, r.h);
    const s = scratch.getContext('2d')!;
    s.drawImage(src, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
    const sel = selection.canvasOf();
    if (sel) {
      s.globalCompositeOperation = 'destination-in';
      s.setTransform(new DOMMatrix().translate(-r.x, -r.y).multiply(this.toRaster));
      s.drawImage(sel, 0, 0);
      s.setTransform(1, 0, 0, 1, 0, 0);
    }
    const ctx = this.entry.ctx;
    ctx.save();
    ctx.clearRect(r.x, r.y, r.w, r.h);
    ctx.drawImage(this.snapshot, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
    ctx.globalAlpha = this.o.opacity / 100;
    ctx.globalCompositeOperation = this.tool === 'eraser' && this.target.kind === 'pixels' ? 'destination-out' : 'source-over';
    ctx.drawImage(scratch, r.x, r.y);
    ctx.restore();
  }

  /** Finish: one undo step for the whole stroke. Returns false when nothing was painted. */
  async end(): Promise<boolean> {
    if (this.done) return false;
    this.done = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.flush();
    if (this.lastCanvas) lastEnd = this.lastCanvas;
    const r = this.dirty;
    if (!r) return false;
    if (this.tool === 'heal') {
      this.heal(r);
      await rasters.pushRect(this.target.rasterId, r);
    }
    const before = this.snapshot.getContext('2d')!.getImageData(r.x, r.y, r.w, r.h);
    const rev = rasters.commit(this.target.rasterId, r, before);
    setRev(this.target, rev, this.target.kind === 'mask' ? 'Paint mask' : LABELS[this.tool]);
    return true;
  }

  /** Throw the stroke away (Escape, or the layer went away). */
  cancel() {
    if (this.done) return;
    this.done = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    if (!this.dirty) return;
    const r = this.dirty;
    const ctx = this.entry.ctx;
    ctx.clearRect(r.x, r.y, r.w, r.h);
    ctx.drawImage(this.snapshot, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
    void rasters.pushRect(this.target.rasterId, r);
  }

  /**
   * Healing: the copied texture keeps its detail but takes on the light and color around where
   * it lands (copied + blur(destination) − blur(copied)).
   */
  private heal(r0: IRect) {
    const pad = Math.ceil(Math.max(4, this.o.size * this.k * 0.5));
    const r = intersectRect({ x: r0.x - pad, y: r0.y - pad, w: r0.w + pad * 2, h: r0.h + pad * 2 }, { x: 0, y: 0, w: this.entry.width, h: this.entry.height })!;
    const read = (draw: (g: OffscreenCanvasRenderingContext2D) => void, blur = 0) => {
      const c = new OffscreenCanvas(r.w, r.h);
      const g = c.getContext('2d', { willReadFrequently: true })!;
      if (blur) g.filter = `blur(${blur}px)`;
      draw(g);
      return { c, d: g.getImageData(0, 0, r.w, r.h).data };
    };
    const sample = this.sample!;
    const copied = (g: OffscreenCanvasRenderingContext2D) => {
      g.setTransform(new DOMMatrix().translate(-r.x, -r.y).multiply(this.toRaster).translate(-this.offset.x, -this.offset.y).multiply(sample.toCanvas));
      g.drawImage(sample.image, 0, 0);
    };
    const dest = (g: OffscreenCanvasRenderingContext2D) => g.drawImage(this.snapshot, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
    const sigma = Math.max(2, (this.o.size * this.k) / 6);
    const S = read(copied);
    const lowS = read(copied, sigma).d;
    const lowD = read(dest, sigma).d;
    const out = new ImageData(r.w, r.h);
    for (let i = 0; i < out.data.length; i++) out.data[i] = S.d[i] + lowD[i] - lowS[i];
    const healed = new OffscreenCanvas(this.entry.width, this.entry.height);
    const hg = healed.getContext('2d')!;
    hg.putImageData(out, r.x, r.y);
    // Keep only where the stroke painted, with the stroke's soft edges.
    hg.globalCompositeOperation = 'destination-in';
    hg.drawImage(this.buffer, 0, 0);
    this.compose(r, healed);
  }
}

/** True if the clip is the one a stroke is painting (to cancel it when the layer changes). */
export const strokeOn = (s: Stroke | null, c: Clip | undefined) => !!s && !!c && s.target.clipId === c.id;
