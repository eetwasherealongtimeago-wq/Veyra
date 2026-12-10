/**
 * Coordinates in photo mode. Canvas pixels have (0, 0) at the top left of the canvas. A pixel
 * layer's raster is placed like the renderer places it (centred, then moved, scaled and rotated
 * by the layer transform); a mask raster sits centred on the canvas, moved by its x, y.
 */
import type { Clip, LayerMask } from '@core/model';
import type { CanvasView } from './state';

/** Layer raster pixel → canvas pixel, matching the renderer's compositeLayer (fit 'none', at time 0). */
export function layerMatrix(clip: Clip, canvasW: number, canvasH: number, rw: number, rh: number): DOMMatrix {
  const tr = clip.video!.transform;
  const s = tr.scale.value / 100;
  const sx = s * (tr.scaleX.value / 100) * (tr.flipH ? -1 : 1);
  const sy = s * (tr.scaleY.value / 100) * (tr.flipV ? -1 : 1);
  return new DOMMatrix()
    .translate(canvasW / 2 + tr.x.value, canvasH / 2 + tr.y.value)
    .rotate(tr.rotation.value)
    .scale(sx || 1e-6, sy || 1e-6)
    .translate(-rw / 2 - tr.anchorX.value, -rh / 2 - tr.anchorY.value);
}

/** True when a layer is only moved (not scaled, rotated or flipped), so its pixels map 1:1 to the canvas. */
export function isPlain(clip: Clip): boolean {
  const tr = clip.video!.transform;
  return tr.scale.value === 100 && tr.scaleX.value === 100 && tr.scaleY.value === 100 && tr.rotation.value === 0 && !tr.flipH && !tr.flipV;
}

/** Mask raster pixel → canvas pixel. */
export function maskMatrix(mask: LayerMask, canvasW: number, canvasH: number): DOMMatrix {
  const r = mask.raster;
  return new DOMMatrix().translate((canvasW - r.width) / 2 + (mask.x ?? 0), (canvasH - r.height) / 2 + (mask.y ?? 0));
}

export interface Mapping {
  /** Device pixels per canvas pixel. */
  z: number;
  /** Top left of the canvas in the stage, in device pixels. */
  x0: number;
  y0: number;
  dpr: number;
}

/** Where the canvas sits in a stage of the given CSS size: the same arithmetic as the renderer's present(). */
export function mapping(view: CanvasView, stageW: number, stageH: number, canvasW: number, canvasH: number): Mapping {
  const dpr = window.devicePixelRatio || 1;
  const cw = Math.max(1, Math.round(stageW * dpr));
  const ch = Math.max(1, Math.round(stageH * dpr));
  const z = view.zoom || fitZoom(stageW, stageH, canvasW, canvasH);
  return { z, x0: (cw - canvasW * z) / 2 + view.panX, y0: (ch - canvasH * z) / 2 + view.panY, dpr };
}

export const toCanvas = (m: Mapping, cssX: number, cssY: number) => ({ x: (cssX * m.dpr - m.x0) / m.z, y: (cssY * m.dpr - m.y0) / m.z });
export const toStage = (m: Mapping, x: number, y: number) => ({ x: (x * m.z + m.x0) / m.dpr, y: (y * m.z + m.y0) / m.dpr });

/** Space kept around a fitted canvas, in CSS pixels, so its edges and handles stay reachable. */
export const FIT_MARGIN = 20;

/** Fit zoom for a canvas in a stage (device pixels per canvas pixel). */
export function fitZoom(stageW: number, stageH: number, canvasW: number, canvasH: number): number {
  const dpr = window.devicePixelRatio || 1;
  const m = Math.min(FIT_MARGIN, stageW / 8, stageH / 8);
  return Math.max(1e-4, Math.min(((stageW - 2 * m) * dpr) / canvasW, ((stageH - 2 * m) * dpr) / canvasH));
}

/** Zoom steps used by zoom in and out (device pixels per canvas pixel). */
export const ZOOM_STEPS = [0.02, 0.03, 0.05, 0.0667, 0.0833, 0.125, 0.1667, 0.25, 0.333, 0.5, 0.667, 1, 1.5, 2, 3, 4, 5, 6, 8, 12, 16, 24, 32];

export function nextZoom(z: number, dir: 1 | -1): number {
  if (dir > 0) return ZOOM_STEPS.find((s) => s > z * 1.01) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
  return [...ZOOM_STEPS].reverse().find((s) => s < z / 1.01) ?? ZOOM_STEPS[0];
}

/**
 * The view that keeps the canvas point under (cssX, cssY) in place at zoom z.
 * `m` is the current mapping.
 */
export function zoomAround(m: Mapping, z: number, cssX: number, cssY: number, stageW: number, stageH: number, canvasW: number, canvasH: number): CanvasView {
  const p = toCanvas(m, cssX, cssY);
  const cw = Math.round(stageW * m.dpr);
  const ch = Math.round(stageH * m.dpr);
  // x0' = cssX*dpr - p.x*z ; panX = x0' - (cw - W*z)/2
  const x0 = cssX * m.dpr - p.x * z;
  const y0 = cssY * m.dpr - p.y * z;
  return { zoom: z, panX: x0 - (cw - canvasW * z) / 2, panY: y0 - (ch - canvasH * z) / 2 };
}

export interface IRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Bounding box of a rectangle after a transform, rounded out to whole pixels. */
export function transformRect(m: DOMMatrix, r: IRect): IRect {
  const pts = [m.transformPoint({ x: r.x, y: r.y }), m.transformPoint({ x: r.x + r.w, y: r.y }), m.transformPoint({ x: r.x, y: r.y + r.h }), m.transformPoint({ x: r.x + r.w, y: r.y + r.h })];
  const x0 = Math.floor(Math.min(...pts.map((p) => p.x)));
  const y0 = Math.floor(Math.min(...pts.map((p) => p.y)));
  const x1 = Math.ceil(Math.max(...pts.map((p) => p.x)));
  const y1 = Math.ceil(Math.max(...pts.map((p) => p.y)));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function unionRect(a: IRect | null, b: IRect): IRect {
  if (!a) return { ...b };
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

export function intersectRect(a: IRect, b: IRect): IRect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w);
  const y1 = Math.min(a.y + a.h, b.y + b.h);
  return x1 > x && y1 > y ? { x, y, w: x1 - x, h: y1 - y } : null;
}

/** Parse "4:3" into a width/height ratio, or null for "free". */
export function parseRatio(r: string): number | null {
  const m = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(r);
  return m ? Number(m[1]) / Number(m[2]) : null;
}
