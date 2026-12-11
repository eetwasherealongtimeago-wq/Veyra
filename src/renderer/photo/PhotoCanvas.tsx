/**
 * The photo canvas: the rendered picture, an overlay for selections and tool feedback, and the
 * pointer handling for every tool. Space pans, Ctrl+wheel (or a pinch) zooms around the pointer.
 */
import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { canvas, layerOfClip } from '@core/photo';
import { floodMask } from '@core/pixels';
import { actSeq, store, useProject } from '../state/project';
import { editor, toast, useEditor } from '../state/editor';
import { useEngineCanvas, viewerEngine } from '../panels/Viewer';
import { TransformOverlay } from '../panels/TransformOverlay';
import * as selection from './selection';
import { mapping, parseRatio, toCanvas, zoomAround, type IRect, type Mapping } from './geometry';
import { isBrushTool, photoState, usePhoto, type PhotoTool, type SelectOp } from './state';
import { getCloneOffset, getCloneSource, lastStrokeEnd, onCloneSource, paintTarget, setCloneSource, Stroke } from './paint';
import { compositePixels, pixelsOf, renderLayers } from './render';
import { gradient, paintBucket, rasterizeSelected } from './ops';
import { cropTo } from './image';
import { setStageSize, zoomStep, zoomFit, zoomActual } from './view';
import { addTextLayer } from '../services/photo';
import { clearObjectPreview, hoverObject, objectEmbedding, objectPreview, onObjectPreview, removeStroke, selectObject } from './ai';
import { TaskBar } from './TaskBar';

type Pt = { x: number; y: number };

type Drag =
  | { kind: 'pan'; sx: number; sy: number; panX: number; panY: number; zoom: number }
  | { kind: 'stroke'; stroke: Stroke | null; pending: { p: Pt; pressure: number }[]; ended: boolean }
  | { kind: 'marquee'; a: Pt; b: Pt; op: SelectOp; ellipse: boolean; opFromKeys: boolean }
  | { kind: 'lasso'; pts: Pt[]; op: SelectOp }
  | { kind: 'move'; start: Pt; clipId: string; t0: Pt; m0: Pt | null; gesture: string | null }
  | { kind: 'gradient'; a: Pt; b: Pt }
  | { kind: 'eyedrop' }
  | { kind: 'crop'; mode: CropHit; start: Pt; r0: IRect }
  | { kind: 'objbox'; a: Pt; b: Pt; op: SelectOp; sa: Pt; sb: Pt }
  | { kind: 'remove'; pts: Pt[]; size: number };

type CropHit = 'new' | 'move' | 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

/** Selection op from modifier keys when a selection exists (Shift adds, Alt subtracts, both intersect). */
function opFrom(e: { shiftKey: boolean; altKey: boolean }): { op: SelectOp; fromKeys: boolean } {
  if (selection.has()) {
    if (e.shiftKey && e.altKey) return { op: 'intersect', fromKeys: true };
    if (e.shiftKey) return { op: 'add', fromKeys: true };
    if (e.altKey) return { op: 'subtract', fromKeys: true };
  }
  return { op: photoState().options.selectOp, fromKeys: false };
}

/** Average color of a square around p in RGBA pixels, as #rrggbb. */
function sampleColor(img: ImageData, p: Pt, size: number): string | null {
  const r = Math.floor(size / 2);
  let n = 0;
  const sum = [0, 0, 0];
  for (let y = Math.floor(p.y) - r; y <= Math.floor(p.y) + r; y++)
    for (let x = Math.floor(p.x) - r; x <= Math.floor(p.x) + r; x++) {
      if (x < 0 || y < 0 || x >= img.width || y >= img.height) continue;
      const i = (y * img.width + x) * 4;
      if (img.data[i + 3] === 0) continue;
      sum[0] += img.data[i];
      sum[1] += img.data[i + 1];
      sum[2] += img.data[i + 2];
      n++;
    }
  if (!n) return null;
  return `#${sum.map((v) => Math.round(v / n).toString(16).padStart(2, '0')).join('')}`;
}

export async function pickColor(p: Pt, bg = false) {
  const img = await compositePixels();
  const c = sampleColor(img, p, photoState().options.sampleSize);
  if (c) usePhoto.setState(bg ? { bg: c } : { fg: c });
}

/** Constrain a rectangle drag: square/ratio and from the centre. */
function dragRect(a: Pt, b: Pt, ratio: number | null, fromCentre: boolean): IRect {
  let w = b.x - a.x;
  let h = b.y - a.y;
  if (ratio) {
    const s = Math.max(Math.abs(w), Math.abs(h) * ratio);
    w = Math.sign(w || 1) * s;
    h = (Math.sign(h || 1) * s) / ratio;
  }
  if (fromCentre) return { x: a.x - Math.abs(w), y: a.y - Math.abs(h), w: Math.abs(w) * 2, h: Math.abs(h) * 2 };
  return { x: Math.min(a.x, a.x + w), y: Math.min(a.y, a.y + h), w: Math.abs(w), h: Math.abs(h) };
}

const CURSORS: Partial<Record<PhotoTool, string>> = {
  move: 'move',
  marquee: 'crosshair',
  ellipse: 'crosshair',
  lasso: 'crosshair',
  polygon: 'crosshair',
  wand: 'crosshair',
  object: 'crosshair',
  fill: 'crosshair',
  gradient: 'crosshair',
  eyedropper: 'crosshair',
  crop: 'crosshair',
  text: 'text',
  hand: 'grab',
  zoom: 'zoom-in',
};

/** The crop box, for the options bar's buttons (set while the canvas is mounted). */
export const cropControl: { apply: (() => void) | null; reset: (() => void) | null } = { apply: null, reset: null };

export function PhotoCanvas() {
  const holder = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const { rect, size } = useEngineCanvas('program', holder);
  const view = usePhoto((s) => s.view);
  const tool = usePhoto((s) => s.tool);
  const selVersion = usePhoto((s) => s.selectionVersion);
  const options = usePhoto((s) => s.options);
  const projectId = useProject((p) => p.id);
  const dims = useProject((p) => {
    const s = canvas(p);
    return s ? `${s.settings.width}x${s.settings.height}` : '1x1';
  });
  const [W, H] = dims.split('x').map(Number);
  const [space, setSpace] = useState(false);
  const [alt, setAlt] = useState(false);
  const [dragging, setDragging] = useState<Drag['kind'] | null>(null);
  const [crop, setCrop] = useState<IRect | null>(null);
  const drag = useRef<Drag | null>(null);
  const poly = useRef<{ pts: Pt[]; op: SelectOp } | null>(null);
  const hover = useRef<Pt | null>(null);
  const ants = useRef(0);
  const raf = useRef(0);
  /** Remove strokes waiting for the AI fill, still shown where they were painted. */
  const removing = useRef<{ pts: Pt[]; size: number }[]>([]);

  const m: Mapping = mapping(view, size.w, size.h, W, H);
  const mRef = useRef(m);
  mRef.current = m;
  const effTool: PhotoTool = space ? 'hand' : tool;

  useEffect(() => setStageSize(size.w, size.h), [size.w, size.h]);
  useEffect(() => {
    // "fit" is resolved here (with a margin), so the engine and the overlay agree on where the canvas is
    viewerEngine('program')?.setView({ zoom: view.zoom || m.z, panX: view.panX, panY: view.panY, checker: true, quality: 'full' });
  }, [view, m.z]);
  useEffect(() => {
    usePhoto.setState({ scale: m.z });
  }, [m.z]);
  useEffect(() => selection.ensureSize(W, H), [W, H]);
  useEffect(() => {
    selection.clear();
    poly.current = null;
    setCrop(null);
  }, [projectId]);
  // The crop box starts as the whole canvas.
  useEffect(() => setCrop(tool === 'crop' ? { x: 0, y: 0, w: W, h: H } : null), [tool, W, H]);
  // Object select analyzes the picture as soon as it's chosen (when its model is already here).
  useEffect(() => {
    if (tool === 'object') void objectEmbedding(false).catch(() => undefined);
    else clearObjectPreview();
  }, [tool]);

  // ─── overlay ─────────────────────────────────────────────────────────────
  // Listeners registered once (clone source, object preview) hold the first requestDraw, so it
  // draws through a ref to the latest render's draw (its size and canvas are current).
  const drawRef = useRef(draw);
  drawRef.current = draw;
  const requestDraw = () => {
    if (!raf.current) raf.current = requestAnimationFrame(() => drawRef.current());
  };
  const cropRef = useRef(crop);
  cropRef.current = crop;
  const toolRef = useRef(effTool);
  toolRef.current = effTool;

  function draw() {
    raf.current = 0;
    const c = overlay.current;
    if (!c) return;
    const mm = mRef.current;
    const dpr = mm.dpr;
    const cw = Math.round(size.w * dpr);
    const ch = Math.round(size.h * dpr);
    if (c.width !== cw || c.height !== ch) {
      c.width = cw;
      c.height = ch;
    }
    const g = c.getContext('2d')!;
    g.clearRect(0, 0, cw, ch);
    const toDev = new DOMMatrix([mm.z, 0, 0, mm.z, mm.x0, mm.y0]);
    const antsPath = (p: Path2D) => {
      const q = new Path2D();
      q.addPath(p, toDev);
      g.lineWidth = dpr;
      g.setLineDash([]);
      g.strokeStyle = '#ffffff';
      g.stroke(q);
      g.setLineDash([4 * dpr, 4 * dpr]);
      g.lineDashOffset = -ants.current * dpr;
      g.strokeStyle = '#000000';
      g.stroke(q);
      g.setLineDash([]);
    };
    const d = drag.current;
    const pv = objectPreview();
    if (pv && toolRef.current === 'object' && !d) {
      g.imageSmoothingEnabled = true;
      g.drawImage(pv.image, mm.x0, mm.y0, W * mm.z, H * mm.z);
    }
    const sel = selection.outline();
    if (sel) antsPath(sel);
    if (d?.kind === 'objbox') {
      const p = new Path2D();
      p.rect(Math.min(d.a.x, d.b.x), Math.min(d.a.y, d.b.y), Math.abs(d.b.x - d.a.x), Math.abs(d.b.y - d.a.y));
      antsPath(p);
    }
    const strokes = [...removing.current, ...(d?.kind === 'remove' ? [d] : [])];
    for (const st of strokes) {
      g.save();
      g.setTransform(toDev);
      g.strokeStyle = g.fillStyle = 'rgba(242,85,142,0.5)';
      g.lineWidth = st.size;
      g.lineCap = g.lineJoin = 'round';
      g.beginPath();
      if (st.pts.length === 1) {
        g.arc(st.pts[0].x, st.pts[0].y, st.size / 2, 0, Math.PI * 2);
        g.fill();
      } else {
        g.moveTo(st.pts[0].x, st.pts[0].y);
        for (const q of st.pts) g.lineTo(q.x, q.y);
        g.stroke();
      }
      g.restore();
    }
    if (d?.kind === 'marquee') {
      const r = marqueeRect(d);
      const p = new Path2D();
      if (d.ellipse) p.ellipse(r.x + r.w / 2, r.y + r.h / 2, Math.max(0.01, r.w / 2), Math.max(0.01, r.h / 2), 0, 0, Math.PI * 2);
      else p.rect(r.x, r.y, r.w, r.h);
      antsPath(p);
    }
    if (d?.kind === 'lasso' && d.pts.length > 1) {
      const p = new Path2D();
      p.moveTo(d.pts[0].x, d.pts[0].y);
      for (const q of d.pts) p.lineTo(q.x, q.y);
      antsPath(p);
    }
    if (poly.current && poly.current.pts.length) {
      const p = new Path2D();
      const pts = poly.current.pts;
      p.moveTo(pts[0].x, pts[0].y);
      for (const q of pts) p.lineTo(q.x, q.y);
      if (hover.current) p.lineTo(hover.current.x, hover.current.y);
      antsPath(p);
      // The first point: click it to close.
      const f = toDev.transformPoint(pts[0]);
      g.strokeStyle = '#fff';
      g.lineWidth = dpr;
      g.strokeRect(f.x - 4 * dpr, f.y - 4 * dpr, 8 * dpr, 8 * dpr);
    }
    if (d?.kind === 'gradient') {
      const a = toDev.transformPoint(d.a);
      const b = toDev.transformPoint(d.b);
      g.lineWidth = 3 * dpr;
      g.strokeStyle = 'rgba(0,0,0,0.6)';
      g.beginPath();
      g.moveTo(a.x, a.y);
      g.lineTo(b.x, b.y);
      g.stroke();
      g.lineWidth = dpr;
      g.strokeStyle = '#fff';
      g.stroke();
      for (const q of [a, b]) {
        g.beginPath();
        g.arc(q.x, q.y, 4 * dpr, 0, Math.PI * 2);
        g.fillStyle = '#fff';
        g.fill();
      }
    }
    const cr = cropRef.current;
    if (cr && toolRef.current === 'crop') {
      const a = toDev.transformPoint({ x: cr.x, y: cr.y });
      const b = toDev.transformPoint({ x: cr.x + cr.w, y: cr.y + cr.h });
      g.fillStyle = 'rgba(0,0,0,0.55)';
      g.beginPath();
      g.rect(0, 0, cw, ch);
      g.rect(a.x, a.y, b.x - a.x, b.y - a.y);
      g.fill('evenodd');
      g.strokeStyle = 'rgba(255,255,255,0.35)';
      g.lineWidth = dpr;
      g.beginPath();
      for (const f of [1 / 3, 2 / 3]) {
        g.moveTo(a.x + (b.x - a.x) * f, a.y);
        g.lineTo(a.x + (b.x - a.x) * f, b.y);
        g.moveTo(a.x, a.y + (b.y - a.y) * f);
        g.lineTo(b.x, a.y + (b.y - a.y) * f);
      }
      g.stroke();
      g.strokeStyle = '#fff';
      g.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
      const hs = 7 * dpr;
      g.fillStyle = '#fff';
      for (const [hx, hy] of [
        [a.x, a.y],
        [(a.x + b.x) / 2, a.y],
        [b.x, a.y],
        [b.x, (a.y + b.y) / 2],
        [b.x, b.y],
        [(a.x + b.x) / 2, b.y],
        [a.x, b.y],
        [a.x, (a.y + b.y) / 2],
      ])
        g.fillRect(hx - hs / 2, hy - hs / 2, hs, hs);
      g.fillStyle = 'rgba(0,0,0,0.7)';
      g.font = `${11 * dpr}px "IBM Plex Sans Condensed", sans-serif`;
      const label = `${Math.round(cr.w)} × ${Math.round(cr.h)}`;
      const tw = g.measureText(label).width + 10 * dpr;
      g.fillRect(a.x, b.y + 6 * dpr, tw, 18 * dpr);
      g.fillStyle = '#fff';
      g.fillText(label, a.x + 5 * dpr, b.y + 19 * dpr);
    }
    const t = toolRef.current;
    const h = hover.current;
    if ((t === 'clone' || t === 'heal') && getCloneSource()) {
      // Where pixels come from: the source point, or during a stroke the point under the pointer plus the offset.
      const off = getCloneOffset();
      const s = d?.kind === 'stroke' && off && h ? { x: h.x + off.x, y: h.y + off.y } : getCloneSource()!;
      const q = toDev.transformPoint(s);
      g.lineWidth = dpr;
      for (const [col, w] of [
        ['rgba(0,0,0,0.7)', 3],
        ['#fff', 1],
      ] as const) {
        g.strokeStyle = col;
        g.lineWidth = w * dpr;
        g.beginPath();
        g.moveTo(q.x - 8 * dpr, q.y);
        g.lineTo(q.x + 8 * dpr, q.y);
        g.moveTo(q.x, q.y - 8 * dpr);
        g.lineTo(q.x, q.y + 8 * dpr);
        g.stroke();
      }
    }
    if (h && (t === 'remove' || (isBrushTool(t) && !(alt && (t === 'brush' || t === 'eraser'))))) {
      const q = toDev.transformPoint(h);
      const r = ((t === 'remove' ? photoState().options.removeSize : photoState().options[t as 'brush'].size) / 2) * mm.z;
      if (r >= 3 * dpr) {
        g.lineWidth = dpr;
        g.strokeStyle = 'rgba(0,0,0,0.75)';
        g.beginPath();
        g.arc(q.x, q.y, r + dpr, 0, Math.PI * 2);
        g.stroke();
        g.strokeStyle = '#fff';
        g.beginPath();
        g.arc(q.x, q.y, r, 0, Math.PI * 2);
        g.stroke();
      } else {
        g.strokeStyle = '#fff';
        g.lineWidth = dpr;
        g.beginPath();
        g.moveTo(q.x - 5 * dpr, q.y);
        g.lineTo(q.x + 5 * dpr, q.y);
        g.moveTo(q.x, q.y - 5 * dpr);
        g.lineTo(q.x, q.y + 5 * dpr);
        g.stroke();
      }
    }
  }

  useEffect(requestDraw);
  useEffect(() => {
    const off = onCloneSource(requestDraw);
    const off2 = onObjectPreview(requestDraw);
    return () => {
      off();
      off2();
    };
  }, []);
  // Marching ants.
  useEffect(() => {
    const id = setInterval(() => {
      if (!selection.has() && !drag.current && !poly.current) return;
      ants.current = (ants.current + 1) % 8;
      requestDraw();
    }, 110);
    return () => clearInterval(id);
  }, [size.w, size.h]);

  // ─── keys ────────────────────────────────────────────────────────────────
  useEffect(() => {
    const typing = (t: EventTarget | null) => {
      const el = t as HTMLElement | null;
      return !!el && (el.isContentEditable || el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !['checkbox', 'radio', 'range', 'button'].includes((el as HTMLInputElement).type)));
    };
    const down = (e: KeyboardEvent) => {
      if (e.key === 'Alt') setAlt(true);
      if (typing(e.target) || document.querySelector('.modal-backdrop')) return;
      if (e.code === 'Space' && !e.repeat) {
        setSpace(true);
        e.preventDefault();
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        return;
      }
      if (poly.current) {
        if (e.key === 'Escape') {
          poly.current = null;
          e.preventDefault();
          requestDraw();
        } else if (e.key === 'Enter') {
          closePolygon();
          e.preventDefault();
        } else if (e.key === 'Backspace' || e.key === 'Delete') {
          poly.current.pts.pop();
          if (!poly.current.pts.length) poly.current = null;
          e.preventDefault();
          requestDraw();
        }
        if (e.defaultPrevented) e.stopImmediatePropagation();
        return;
      }
      const d = drag.current;
      if (e.key === 'Escape' && d?.kind === 'stroke') {
        d.stroke?.cancel();
        d.ended = true;
        drag.current = null;
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      if (photoState().tool === 'crop' && cropRef.current) {
        if (e.key === 'Enter') {
          applyCrop();
          e.preventDefault();
          e.stopImmediatePropagation();
        } else if (e.key === 'Escape') {
          setCrop({ x: 0, y: 0, w: W, h: H });
          e.preventDefault();
          e.stopImmediatePropagation();
        }
        return;
      }
      if (photoState().tool === 'move' && e.key.startsWith('Arrow') && !e.metaKey && !e.ctrlKey) {
        const n = e.shiftKey ? 10 : 1;
        const dx = e.key === 'ArrowLeft' ? -n : e.key === 'ArrowRight' ? n : 0;
        const dy = e.key === 'ArrowUp' ? -n : e.key === 'ArrowDown' ? n : 0;
        if (nudge(dx, dy)) {
          e.preventDefault();
          e.stopImmediatePropagation();
        }
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === 'Alt') setAlt(false);
      if (e.code === 'Space') setSpace(false);
    };
    const blur = () => {
      setSpace(false);
      setAlt(false);
    };
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
      window.removeEventListener('blur', blur);
    };
  }, [W, H]);

  function nudge(dx: number, dy: number): boolean {
    const seq = canvas(store.state);
    const id = editor().selection[0];
    const l = seq && id ? layerOfClip(seq, id) : null;
    if (!l?.clip?.video || l.track.locked) return false;
    actSeq(
      'Nudge',
      (s) => {
        const v = s.clips[l.clip!.id].video!;
        v.transform.x.value += dx;
        v.transform.y.value += dy;
        if (v.mask) {
          v.mask.x = (v.mask.x ?? 0) + dx;
          v.mask.y = (v.mask.y ?? 0) + dy;
        }
      },
      { gesture: `nudge-${l.clip.id}` },
    );
    return true;
  }

  function applyCrop() {
    const r = cropRef.current;
    if (!r) return;
    cropTo(r, photoState().options.cropDelete);
  }
  cropControl.apply = applyCrop;
  cropControl.reset = () => setCrop({ x: 0, y: 0, w: W, h: H });

  function closePolygon() {
    const pl = poly.current;
    poly.current = null;
    requestDraw();
    if (!pl || pl.pts.length < 3) return;
    const o = photoState().options;
    selection.shape(
      pl.op,
      (g) => {
        g.beginPath();
        g.moveTo(pl.pts[0].x, pl.pts[0].y);
        for (const q of pl.pts) g.lineTo(q.x, q.y);
        g.closePath();
        g.fill();
      },
      { feather: o.feather, antiAlias: o.antiAlias },
    );
  }

  function marqueeRect(d: Extract<Drag, { kind: 'marquee' }>): IRect {
    const o = photoState().options;
    const ratio = parseRatio(o.marqueeRatio);
    return dragRect(d.a, d.b, ratio ?? (shiftHeld.current && !d.opFromKeys ? 1 : null), altHeld.current && !d.opFromKeys);
  }
  const shiftHeld = useRef(false);
  const altHeld = useRef(false);

  // ─── pointer ─────────────────────────────────────────────────────────────
  const at = (e: { clientX: number; clientY: number }): Pt => {
    const r = holder.current!.getBoundingClientRect();
    return toCanvas(mRef.current, e.clientX - r.left, e.clientY - r.top);
  };
  const stagePt = (e: { clientX: number; clientY: number }) => {
    const r = holder.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  function cropHit(p: Pt): CropHit {
    const r = cropRef.current;
    if (!r) return 'new';
    const tol = (8 * mRef.current.dpr) / mRef.current.z;
    const nearL = Math.abs(p.x - r.x) < tol;
    const nearR = Math.abs(p.x - (r.x + r.w)) < tol;
    const nearT = Math.abs(p.y - r.y) < tol;
    const nearB = Math.abs(p.y - (r.y + r.h)) < tol;
    const inX = p.x > r.x - tol && p.x < r.x + r.w + tol;
    const inY = p.y > r.y - tol && p.y < r.y + r.h + tol;
    if (nearT && nearL) return 'nw';
    if (nearT && nearR) return 'ne';
    if (nearB && nearL) return 'sw';
    if (nearB && nearR) return 'se';
    if (nearT && inX) return 'n';
    if (nearB && inX) return 's';
    if (nearL && inY) return 'w';
    if (nearR && inY) return 'e';
    if (p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h) return 'move';
    return 'new';
  }

  async function onDown(e: RPointerEvent<HTMLDivElement>) {
    if ((e.target as Element).closest('.xform-overlay polygon, .xform-overlay rect, .xform-overlay circle')) return;
    useEditor.setState({ focus: 'program' });
    if (e.button === 1 || (e.button === 0 && effTool === 'hand')) {
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, panX: view.panX, panY: view.panY, zoom: m.z };
      setDragging('pan');
      return;
    }
    if (e.button !== 0) return;
    const p = at(e);
    shiftHeld.current = e.shiftKey;
    altHeld.current = e.altKey;
    const t = effTool;
    const capture = () => e.currentTarget.setPointerCapture(e.pointerId);
    if (t === 'zoom') {
      zoomStep(e.altKey ? -1 : 1, stagePt(e));
      return;
    }
    if (t === 'eyedropper' || (e.altKey && (t === 'brush' || t === 'eraser' || t === 'fill' || t === 'gradient'))) {
      capture();
      drag.current = { kind: 'eyedrop' };
      setDragging('eyedrop');
      void pickColor(p, t === 'eyedropper' && e.altKey);
      return;
    }
    if ((t === 'clone' || t === 'heal') && e.altKey) {
      setCloneSource(p);
      toast('Source set. Paint to copy from it.', 'info');
      return;
    }
    if (isBrushTool(t)) {
      const r = paintTarget();
      if (!r.ok) return toast(r.reason, 'warn', r.rasterize ? { label: 'Rasterize', run: () => void rasterizeSelected() } : undefined);
      capture();
      const pressure = e.pointerType === 'pen' ? e.pressure || 0.5 : 1;
      const from = e.shiftKey ? lastStrokeEnd() : null;
      const d: Extract<Drag, { kind: 'stroke' }> = { kind: 'stroke', stroke: null, pending: from ? [{ p: from, pressure }, { p, pressure }] : [{ p, pressure }], ended: false };
      drag.current = d;
      setDragging('stroke');
      try {
        const s = await Stroke.begin(r.target, t, photoState().options[t]);
        s.startAt(d.pending[0].p);
        for (const q of d.pending) s.add(q.p, q.pressure);
        d.pending = [];
        d.stroke = s;
        if (d.ended) await s.end();
      } catch (err) {
        if (drag.current === d) drag.current = null;
        setDragging(null);
        toast((err as Error).message, 'warn');
      }
      return;
    }
    if (t === 'marquee' || t === 'ellipse') {
      capture();
      const { op, fromKeys } = opFrom(e);
      drag.current = { kind: 'marquee', a: p, b: p, op, ellipse: t === 'ellipse', opFromKeys: fromKeys };
      setDragging('marquee');
      return;
    }
    if (t === 'lasso') {
      capture();
      drag.current = { kind: 'lasso', pts: [p], op: opFrom(e).op };
      setDragging('lasso');
      return;
    }
    if (t === 'polygon') {
      if (!poly.current) poly.current = { pts: [p], op: opFrom(e).op };
      else {
        const f = poly.current.pts[0];
        const tol = (8 * m.dpr) / m.z;
        if (poly.current.pts.length > 2 && Math.hypot(p.x - f.x, p.y - f.y) < tol) closePolygon();
        else poly.current.pts.push(p);
      }
      requestDraw();
      return;
    }
    if (t === 'wand') {
      const { op } = opFrom(e);
      void magicWand(p, op);
      return;
    }
    if (t === 'object') {
      capture();
      const sp = stagePt(e);
      drag.current = { kind: 'objbox', a: p, b: p, op: opFrom(e).op, sa: sp, sb: sp };
      setDragging('objbox');
      clearObjectPreview();
      return;
    }
    if (t === 'remove') {
      capture();
      drag.current = { kind: 'remove', pts: [p], size: photoState().options.removeSize };
      setDragging('remove');
      return;
    }
    if (t === 'fill') {
      void paintBucket(p).catch((err) => toast((err as Error).message, 'error'));
      return;
    }
    if (t === 'gradient') {
      capture();
      drag.current = { kind: 'gradient', a: p, b: p };
      setDragging('gradient');
      return;
    }
    if (t === 'move') {
      const seq = canvas(store.state);
      const id = editor().selection[0];
      const l = seq && id ? layerOfClip(seq, id) : null;
      if (!l?.clip?.video) return toast('Select a layer to move it.', 'info');
      if (l.track.locked) return toast(`${l.track.name} is locked. Unlock it in the Layers panel to move it.`, 'warn');
      capture();
      const tr = l.clip.video.transform;
      const mk = l.clip.video.mask;
      drag.current = { kind: 'move', start: p, clipId: l.clip.id, t0: { x: tr.x.value, y: tr.y.value }, m0: mk ? { x: mk.x ?? 0, y: mk.y ?? 0 } : null, gesture: null };
      setDragging('move');
      return;
    }
    if (t === 'crop') {
      capture();
      const mode = cropHit(p);
      drag.current = { kind: 'crop', mode, start: p, r0: cropRef.current ?? { x: 0, y: 0, w: W, h: H } };
      setDragging('crop');
      return;
    }
    if (t === 'text') {
      const seq = canvas(store.state);
      if (!seq) return;
      store.beginGesture();
      try {
        addTextLayer();
        const id = editor().selection[0];
        actSeq('Add text layer', (s) => {
          const v = s.clips[id]?.video;
          if (!v) return;
          v.transform.x.value = Math.round(p.x - seq.settings.width / 2);
          v.transform.y.value = Math.round(p.y - seq.settings.height / 2);
        });
      } finally {
        store.endGesture();
      }
      usePhoto.setState({ dockTab: 'properties', tool: 'move' });
      // type right away: the new layer's words are selected in Properties
      requestAnimationFrame(() => {
        const ta = document.querySelector<HTMLTextAreaElement>('.inspector .insp-textarea');
        ta?.focus();
        ta?.select();
      });
    }
  }

  async function magicWand(p: Pt, op: SelectOp) {
    const o = photoState().options;
    try {
      const id = editor().selection[0];
      const img = o.wandSampleAll || !id ? await compositePixels() : pixelsOf(await renderLayers([id], true));
      const mk = floodMask(img.data, img.width, img.height, p.x, p.y, o.wandTolerance, o.wandContiguous);
      selection.fromMask(op, mk, { antiAlias: o.antiAlias, feather: o.feather });
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  }

  function onMove(e: RPointerEvent<HTMLDivElement>) {
    const p = at(e);
    hover.current = p;
    const inside = p.x >= 0 && p.y >= 0 && p.x < W && p.y < H;
    usePhoto.setState({ cursor: inside ? { x: Math.floor(p.x), y: Math.floor(p.y) } : null });
    shiftHeld.current = e.shiftKey;
    altHeld.current = e.altKey;
    const d = drag.current;
    if (d) {
      if (d.kind === 'pan') {
        const dpr = mRef.current.dpr;
        usePhoto.setState({ view: { zoom: view.zoom || d.zoom, panX: d.panX + (e.clientX - d.sx) * dpr, panY: d.panY + (e.clientY - d.sy) * dpr } });
      } else if (d.kind === 'stroke') {
        const events = (e.nativeEvent as PointerEvent).getCoalescedEvents?.() ?? [e.nativeEvent];
        for (const ev of events.length ? events : [e.nativeEvent]) {
          const q = at(ev);
          const pressure = e.pointerType === 'pen' ? ev.pressure || 0.5 : 1;
          if (d.stroke) d.stroke.add(q, pressure);
          else d.pending.push({ p: q, pressure });
        }
      } else if (d.kind === 'marquee') d.b = p;
      else if (d.kind === 'lasso') d.pts.push(p);
      else if (d.kind === 'gradient') {
        let b = p;
        if (e.shiftKey) {
          // 45° steps.
          const a = Math.round(Math.atan2(p.y - d.a.y, p.x - d.a.x) / (Math.PI / 4)) * (Math.PI / 4);
          const r = Math.hypot(p.x - d.a.x, p.y - d.a.y);
          b = { x: d.a.x + Math.cos(a) * r, y: d.a.y + Math.sin(a) * r };
        }
        d.b = b;
      } else if (d.kind === 'eyedrop') void pickColor(p, photoState().tool === 'eyedropper' && e.altKey);
      else if (d.kind === 'move') {
        let dx = Math.round(p.x - d.start.x);
        let dy = Math.round(p.y - d.start.y);
        if (e.shiftKey) {
          if (Math.abs(dx) > Math.abs(dy)) dy = 0;
          else dx = 0;
        }
        if (!d.gesture && (dx || dy)) d.gesture = store.beginGesture();
        if (d.gesture)
          actSeq('Move', (s) => {
            const v = s.clips[d.clipId]?.video;
            if (!v) return;
            v.transform.x.value = d.t0.x + dx;
            v.transform.y.value = d.t0.y + dy;
            if (v.mask && d.m0) {
              v.mask.x = d.m0.x + dx;
              v.mask.y = d.m0.y + dy;
            }
          });
      } else if (d.kind === 'crop') setCrop(cropDrag(d, p, e.shiftKey));
      else if (d.kind === 'objbox') {
        d.b = p;
        d.sb = stagePt(e);
      } else if (d.kind === 'remove') {
        const last = d.pts[d.pts.length - 1];
        if (Math.hypot(p.x - last.x, p.y - last.y) >= Math.max(1, d.size / 8)) d.pts.push(p);
      }
    } else if (effTool === 'object') hoverObject(inside ? p : null);
    requestDraw();
  }

  function cropDrag(d: Extract<Drag, { kind: 'crop' }>, p: Pt, shift: boolean): IRect {
    const ratio = parseRatio(photoState().options.cropRatio) ?? (shift ? d.r0.w / d.r0.h : null);
    const r = { ...d.r0 };
    const dx = p.x - d.start.x;
    const dy = p.y - d.start.y;
    if (d.mode === 'new') return dragRect(d.start, p, ratio, false);
    if (d.mode === 'move') return { ...r, x: r.x + dx, y: r.y + dy };
    let x0 = r.x;
    let y0 = r.y;
    let x1 = r.x + r.w;
    let y1 = r.y + r.h;
    if (d.mode.includes('w')) x0 += dx;
    if (d.mode.includes('e')) x1 += dx;
    if (d.mode.includes('n')) y0 += dy;
    if (d.mode.includes('s')) y1 += dy;
    if (ratio) {
      const w = Math.abs(x1 - x0);
      const h = w / ratio;
      if (d.mode.includes('n')) y0 = y1 - h;
      else y1 = y0 + h;
    }
    return { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.max(1, Math.abs(x1 - x0)), h: Math.max(1, Math.abs(y1 - y0)) };
  }

  async function onUp(e: RPointerEvent<HTMLDivElement>) {
    const d = drag.current;
    drag.current = null;
    setDragging(null);
    if (!d) return;
    const o = photoState().options;
    if (d.kind === 'stroke') {
      d.ended = true;
      if (d.stroke) await d.stroke.end();
    } else if (d.kind === 'marquee') {
      const r = marqueeRect(d);
      if (r.w < 1 || r.h < 1) {
        // A click without a drag drops the selection.
        if (d.op === 'new') selection.deselect();
      } else
        selection.shape(
          d.op,
          (g) => {
            g.beginPath();
            if (d.ellipse) g.ellipse(r.x + r.w / 2, r.y + r.h / 2, r.w / 2, r.h / 2, 0, 0, Math.PI * 2);
            else g.rect(r.x, r.y, r.w, r.h);
            g.fill();
          },
          { feather: o.feather, antiAlias: d.ellipse ? o.antiAlias : false },
        );
    } else if (d.kind === 'lasso') {
      if (d.pts.length < 3) {
        if (d.op === 'new') selection.deselect();
      } else
        selection.shape(
          d.op,
          (g) => {
            g.beginPath();
            g.moveTo(d.pts[0].x, d.pts[0].y);
            for (const q of d.pts) g.lineTo(q.x, q.y);
            g.closePath();
            g.fill();
          },
          { feather: o.feather, antiAlias: o.antiAlias },
        );
    } else if (d.kind === 'gradient') {
      if (Math.hypot(d.b.x - d.a.x, d.b.y - d.a.y) >= 1) gradient(d.a, d.b);
    } else if (d.kind === 'move') {
      if (d.gesture) store.endGesture();
    } else if (d.kind === 'objbox') {
      // A click picks the object under it; a drag picks the object inside the box.
      const box: [number, number, number, number] = [Math.min(d.a.x, d.b.x), Math.min(d.a.y, d.b.y), Math.max(d.a.x, d.b.x), Math.max(d.a.y, d.b.y)];
      const click = Math.hypot(d.sb.x - d.sa.x, d.sb.y - d.sa.y) < 4;
      void selectObject(click ? d.a : null, click ? null : box, d.op).catch((err) => toast((err as Error).message, 'error'));
    } else if (d.kind === 'remove') {
      const st = { pts: d.pts, size: d.size };
      removing.current.push(st);
      void removeStroke(st.pts, st.size)
        .catch((err) => toast((err as Error).message, 'error'))
        .finally(() => {
          removing.current = removing.current.filter((x) => x !== st);
          requestDraw();
        });
    } else if (d.kind === 'crop') {
      // A tiny drag outside the box resets it to the whole canvas.
      const r = cropRef.current;
      if (r && (r.w < 2 || r.h < 2)) setCrop({ x: 0, y: 0, w: W, h: H });
    }
    void e;
    requestDraw();
  }

  function onWheel(e: React.WheelEvent<HTMLDivElement>) {
    const sp = stagePt(e);
    const mm = mRef.current;
    if (e.ctrlKey || e.metaKey) {
      // Pinch on a trackpad arrives as Ctrl+wheel with small deltas.
      const f = Math.exp(-e.deltaY * (Math.abs(e.deltaY) < 20 ? 0.01 : 0.0025));
      const z = Math.min(32, Math.max(0.01, mm.z * f));
      usePhoto.setState({ view: zoomAround(mm, z, sp.x, sp.y, size.w, size.h, W, H) });
    } else {
      const dx = (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * mm.dpr;
      const dy = (e.shiftKey && !e.deltaX ? 0 : e.deltaY) * mm.dpr;
      usePhoto.setState({ view: { zoom: view.zoom || mm.z, panX: view.panX - dx, panY: view.panY - dy } });
    }
  }

  const brushCursor = effTool === 'remove' || (isBrushTool(effTool) && !(alt && (effTool === 'brush' || effTool === 'eraser')));
  const cursor = dragging === 'pan' ? 'grabbing' : effTool === 'zoom' && alt ? 'zoom-out' : brushCursor ? 'none' : alt && (effTool === 'brush' || effTool === 'eraser') ? 'crosshair' : (CURSORS[effTool] ?? 'default');
  void selVersion;
  void options;
  void rect;
  const frame = { x: m.x0, y: m.y0, w: W * m.z, h: H * m.z };
  return (
    <div className="panel pcanvas">
      <div
        className="pc-stage"
        ref={holder}
        style={{ cursor }}
        onPointerDown={(e) => void onDown(e)}
        onPointerMove={onMove}
        onPointerUp={(e) => void onUp(e)}
        onPointerCancel={(e) => void onUp(e)}
        onPointerLeave={() => {
          hover.current = null;
          usePhoto.setState({ cursor: null });
          clearObjectPreview();
          requestDraw();
        }}
        onWheel={onWheel}
        onDoubleClick={() => {
          if (effTool === 'hand') zoomFit();
          else if (effTool === 'zoom') zoomActual();
          else if (tool === 'crop') applyCrop();
        }}
        onContextMenu={(e) => e.preventDefault()}
      >
        <canvas ref={overlay} className="pc-overlay" style={{ width: size.w, height: size.h }} />
        {effTool === 'move' && !dragging && <TransformOverlay rect={frame} />}
      </div>
      <TaskBar hidden={!!dragging} />
    </div>
  );
}
