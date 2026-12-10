/**
 * The raster store: pixels of photo layers and masks, kept on canvases in this window.
 *
 * Every edit makes a new revision. The document names the revision it shows (RasterRef.rev), so
 * an undo or redo in the project history just changes that name; this store then moves the
 * raster there by applying the changed rectangles it kept (instant), or by loading the revision's
 * PNG from disk. Each revision is written as <raster id>.<rev>.png in the document's raster folder
 * shortly after it's made, which is what crash recovery, version history and saving read.
 */
import { uid } from '@core/ids';
import type { Project, RasterRef } from '@core/model';
import { projectRasters } from '@core/photo';

export interface RasterEngine {
  setRaster(id: string, width: number, height: number, bitmap: ImageBitmap | null): void;
  patchRaster(id: string, x: number, y: number, bitmap: ImageBitmap): void;
  dropRaster(id: string): void;
}

interface Entry {
  id: string;
  width: number;
  height: number;
  rev: string;
  canvas: OffscreenCanvas;
  ctx: OffscreenCanvasRenderingContext2D;
}

interface Rev {
  id: string;
  rev: string;
  parent: string | null;
  x: number;
  y: number;
  before: ImageData | null;
  after: ImageData | null;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const entries = new Map<string, Entry>();
const revs = new Map<string, Rev>();
const engines = new Set<RasterEngine>();
const persisted = new Set<string>();
const persistTimers = new Map<string, ReturnType<typeof setTimeout>>();
const writing = new Map<string, Promise<void>>();
let dir: string | null = null;
let docId: string | null = null;
let keptBytes = 0;
/** Undo data kept in memory; older steps fall back to their PNGs on disk. */
const KEEP_BYTES = 768 << 20;
let chain: Promise<unknown> = Promise.resolve();

export const rasterFile = (id: string, rev: string) => `${id}.${rev}.png`;
const pathOf = (id: string, rev: string) => `${dir}/${rasterFile(id, rev)}`;

function makeCanvas(w: number, h: number) {
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', { willReadFrequently: false })!;
  return { canvas, ctx };
}

export function entry(id: string): Entry | undefined {
  return entries.get(id);
}

// ─── engines ────────────────────────────────────────────────────────────────

export function attachEngine(e: RasterEngine) {
  engines.add(e);
  for (const x of entries.values()) void sendFull(x, [e]);
}

export function detachEngine(e: RasterEngine) {
  engines.delete(e);
}

async function sendFull(x: Entry, to: Iterable<RasterEngine> = engines) {
  for (const e of to) e.setRaster(x.id, x.width, x.height, await createImageBitmap(x.canvas, { premultiplyAlpha: 'premultiply' }));
  changed(x.id);
}

const listeners = new Set<(id: string) => void>();
/** Called whenever a raster's pixels change (thumbnails). */
export function onRasterChange(fn: (id: string) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function changed(id: string) {
  for (const f of listeners) f(id);
}

/** Send a changed rectangle of a raster to every viewer. */
export async function pushRect(id: string, r: Rect) {
  const x = entries.get(id);
  if (!x) return;
  const c = clampRect(r, x.width, x.height);
  if (!c) return;
  for (const e of engines) e.patchRaster(id, c.x, c.y, await createImageBitmap(x.canvas, c.x, c.y, c.w, c.h, { premultiplyAlpha: 'premultiply' }));
  changed(id);
}

export function clampRect(r: Rect, w: number, h: number): Rect | null {
  const x0 = Math.max(0, Math.floor(r.x));
  const y0 = Math.max(0, Math.floor(r.y));
  const x1 = Math.min(w, Math.ceil(r.x + r.w));
  const y1 = Math.min(h, Math.ceil(r.y + r.h));
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

// ─── documents ──────────────────────────────────────────────────────────────

/** Switch to a document: forget the previous one's rasters and load this one's. */
export async function bindDocument(p: Project | null): Promise<void> {
  for (const t of persistTimers.values()) clearTimeout(t);
  persistTimers.clear();
  await Promise.all(writing.values());
  for (const x of entries.values()) for (const e of engines) e.dropRaster(x.id);
  entries.clear();
  revs.clear();
  persisted.clear();
  keptBytes = 0;
  docId = p && p.mode === 'photo' ? p.id : null;
  dir = docId ? await window.veyra.photo.rasterDir(docId) : null;
  if (p && docId) await sync(p);
}

/** Bring every raster the document refers to to the revision it names. */
export function sync(p: Project): Promise<void> {
  const run = async () => {
    if (!docId || p.id !== docId) return;
    for (const ref of projectRasters(p)) await moveTo(ref);
  };
  const next = chain.then(run, run);
  chain = next.catch(() => undefined);
  return next;
}

async function moveTo(ref: RasterRef) {
  let x = entries.get(ref.id);
  if (x && x.rev === ref.rev) return;
  if (x) {
    const path = pathBetween(x.rev, ref.rev);
    if (path) {
      const dirty: Rect[] = [];
      for (const r of path.undo) {
        x.ctx.putImageData(r.before!, r.x, r.y);
        dirty.push({ x: r.x, y: r.y, w: r.before!.width, h: r.before!.height });
      }
      for (const r of path.redo) {
        x.ctx.putImageData(r.after!, r.x, r.y);
        dirty.push({ x: r.x, y: r.y, w: r.after!.width, h: r.after!.height });
      }
      x.rev = ref.rev;
      for (const d of dirty) await pushRect(x.id, d);
      return;
    }
  }
  // Not reachable from memory: load the revision's PNG.
  const bmp = await loadRev(ref);
  if (!x || x.width !== ref.width || x.height !== ref.height) {
    x = { id: ref.id, width: ref.width, height: ref.height, rev: ref.rev, ...makeCanvas(ref.width, ref.height) };
    entries.set(ref.id, x);
  }
  x.ctx.clearRect(0, 0, x.width, x.height);
  if (bmp) {
    x.ctx.drawImage(bmp, 0, 0);
    bmp.close();
  }
  x.rev = ref.rev;
  persisted.add(ref.rev);
  await sendFull(x);
}

async function loadRev(ref: RasterRef): Promise<ImageBitmap | null> {
  const tryLoad = async (path: string) => {
    const res = await fetch(window.veyra.fs.mediaUrl(path));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return createImageBitmap(await res.blob(), { premultiplyAlpha: 'premultiply', colorSpaceConversion: 'none' });
  };
  try {
    return await tryLoad(pathOf(ref.id, ref.rev));
  } catch {
    // A crash right after a stroke can leave the newest revision unwritten: use the newest one there is.
    const list = (await window.veyra.fs.list(dir!).catch(() => [])).filter((f) => f.name.startsWith(`${ref.id}.`) && f.name.endsWith('.png')).sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const f of list) {
      try {
        const b = await tryLoad(f.path);
        missing.push(ref.id);
        return b;
      } catch {
        /* try the next */
      }
    }
    missing.push(ref.id);
    return null;
  }
}

/** Rasters that couldn't be loaded at their exact revision since the last call. */
const missing: string[] = [];
export function takeMissing(): string[] {
  return missing.splice(0);
}

function pathBetween(from: string, to: string): { undo: Rev[]; redo: Rev[] } | null {
  const up: Rev[] = [];
  const depth = new Map<string, number>();
  let cur: string | null = from;
  while (cur) {
    depth.set(cur, up.length);
    if (cur === to) return { undo: up, redo: [] };
    const r = revs.get(cur);
    if (!r || !r.before) break;
    up.push(r);
    cur = r.parent;
  }
  const down: Rev[] = [];
  let t: string | null = to;
  while (t) {
    const d = depth.get(t);
    if (d !== undefined) return { undo: up.slice(0, d), redo: down.reverse() };
    const r = revs.get(t);
    if (!r || !r.after) return null;
    down.push(r);
    t = r.parent;
  }
  return null;
}

// ─── edits ──────────────────────────────────────────────────────────────────

/** A new raster (blank, or drawn by `init`), stored right away. */
export function createRaster(width: number, height: number, init?: (ctx: OffscreenCanvasRenderingContext2D) => void): RasterRef {
  const id = uid('px');
  const rev = uid('r');
  const x: Entry = { id, width, height, rev, ...makeCanvas(width, height) };
  init?.(x.ctx);
  entries.set(id, x);
  revs.set(rev, { id, rev, parent: null, x: 0, y: 0, before: null, after: null });
  void sendFull(x);
  schedulePersist(id, 0);
  return { id, rev, width, height };
}

/** A copy of a raster as a new one (duplicating a layer or mask). */
export function cloneRaster(ref: RasterRef): RasterRef {
  const src = entries.get(ref.id);
  return createRaster(ref.width, ref.height, (ctx) => src && ctx.drawImage(src.canvas, 0, 0));
}

/**
 * Record an edit already drawn on a raster's canvas: `before` holds the pixels of `rect` as they
 * were. Returns the new revision for the document to point at.
 */
export function commit(id: string, rect: Rect, before: ImageData): string {
  const x = entries.get(id)!;
  const after = x.ctx.getImageData(rect.x, rect.y, before.width, before.height);
  const rev = uid('r');
  revs.set(rev, { id, rev, parent: x.rev, x: rect.x, y: rect.y, before, after });
  keptBytes += before.data.byteLength * 2;
  x.rev = rev;
  trim();
  schedulePersist(id);
  return rev;
}

/** Replace a raster's whole picture (a filter, an AI result). Returns the new revision. */
export function replace(id: string, draw: (ctx: OffscreenCanvasRenderingContext2D) => void): string {
  const x = entries.get(id)!;
  const before = x.ctx.getImageData(0, 0, x.width, x.height);
  draw(x.ctx);
  const rev = commit(id, { x: 0, y: 0, w: x.width, h: x.height }, before);
  void sendFull(x);
  return rev;
}

function trim() {
  if (keptBytes <= KEEP_BYTES) return;
  for (const r of revs.values()) {
    if (keptBytes <= KEEP_BYTES * 0.8) break;
    if (!r.before) continue;
    keptBytes -= r.before.data.byteLength * 2;
    r.before = null;
    r.after = null;
  }
}

// ─── persistence ────────────────────────────────────────────────────────────

function schedulePersist(id: string, delay = 1000) {
  const t = persistTimers.get(id);
  if (t) clearTimeout(t);
  persistTimers.set(
    id,
    setTimeout(() => {
      persistTimers.delete(id);
      void persist(id);
    }, delay),
  );
}

function persist(id: string): Promise<void> {
  const x = entries.get(id);
  if (!x || !dir || persisted.has(x.rev)) return writing.get(id) ?? Promise.resolve();
  const rev = x.rev;
  const path = pathOf(id, rev);
  // convertToBlob copies the canvas now, so later strokes don't leak into this revision.
  const blob = x.canvas.convertToBlob({ type: 'image/png' });
  const prev = writing.get(id) ?? Promise.resolve();
  const job = prev
    .then(async () => {
      const bytes = new Uint8Array(await (await blob).arrayBuffer());
      await window.veyra.fs.writeBinary(path, bytes);
      persisted.add(rev);
    })
    .finally(() => {
      if (writing.get(id) === job) writing.delete(id);
    });
  writing.set(id, job);
  return job;
}

/**
 * Write every raster the document uses at its current revision; returns their file names for
 * saving. Throws if one isn't at the revision the document names (it never is, unless a load failed).
 */
export async function flush(p: Project): Promise<string[]> {
  await sync(p);
  const names: string[] = [];
  for (const ref of projectRasters(p)) {
    const x = entries.get(ref.id);
    if (!x || x.rev !== ref.rev) throw new Error('A layer’s pixels are still loading. Try saving again in a moment');
    const t = persistTimers.get(ref.id);
    if (t) {
      clearTimeout(t);
      persistTimers.delete(ref.id);
    }
    await persist(ref.id);
    names.push(rasterFile(ref.id, ref.rev));
  }
  return [...new Set(names)];
}

export const rasterDirectory = () => dir;
