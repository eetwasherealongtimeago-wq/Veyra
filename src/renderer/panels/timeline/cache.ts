/** Thumbnail and waveform caches for the timeline (shared with the media pool). */
import type { MediaItem } from '@core/model';
import { sourceColor, type SourceColor } from '@core/hdr';
import { thumbnails } from '@engine/analysis';
import type { Peaks } from '@engine/analysis';
import { peaksFor, playablePath } from '../../services/media';

type Listener = () => void;
const listeners = new Set<Listener>();
export function onCacheUpdate(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
let notifyQueued = false;
function notify() {
  if (notifyQueued) return;
  notifyQueued = true;
  requestAnimationFrame(() => {
    notifyQueued = false;
    for (const l of listeners) l();
  });
}

/* ---- thumbnails: keyed by path + quantized time ---- */
const THUMB_H = 54;
const thumbs = new Map<string, ImageBitmap>();
const pending = new Set<string>();
const MAX_THUMBS = 600;
const queue = new Map<string, Set<number>>();
let flushScheduled = false;

function thumbPath(m: MediaItem): string | null {
  if (m.kind === 'audio') return null;
  if (m.kind === 'image') return m.decodable ? m.path : (m.optimized?.path ?? null);
  if (m.proxy) return m.proxy.path;
  if (!m.decodable) return m.optimized?.path ?? null;
  return m.path;
}

/** Get a cached thumbnail at media time `sec` (quantized to `step`), requesting it if missing. */
export function thumbAt(m: MediaItem, sec: number, step: number): ImageBitmap | null {
  const path = thumbPath(m);
  if (!path) return null;
  const q = m.kind === 'image' ? 0 : Math.max(0, Math.round(sec / step) * step);
  const key = `${path}@${q.toFixed(3)}`;
  const hit = thumbs.get(key);
  if (hit) {
    thumbs.delete(key);
    thumbs.set(key, hit);
    return hit;
  }
  if (!pending.has(key)) {
    pending.add(key);
    if (m.kind === 'image') {
      void loadImageThumb(path, key);
    } else {
      let s = queue.get(path);
      if (!s) queue.set(path, (s = new Set()));
      colors.set(path, sourceColor(m.video));
      s.add(q);
      if (!flushScheduled) {
        flushScheduled = true;
        setTimeout(flushQueue, 30);
      }
    }
  }
  // nearest available as a stand-in
  return nearestThumb(path, q);
}

function nearestThumb(path: string, q: number): ImageBitmap | null {
  let best: ImageBitmap | null = null;
  let bd = Infinity;
  for (const [k, v] of thumbs) {
    const at = k.lastIndexOf('@');
    if (k.slice(0, at) !== path) continue;
    const d = Math.abs(Number(k.slice(at + 1)) - q);
    if (d < bd) {
      bd = d;
      best = v;
    }
  }
  return best;
}

async function loadImageThumb(path: string, key: string) {
  try {
    const blob = await fetch(window.veyra.fs.mediaUrl(path)).then((r) => r.blob());
    const full = await createImageBitmap(blob);
    const bmp = await createImageBitmap(full, { resizeHeight: THUMB_H * 2, resizeQuality: 'medium' });
    full.close();
    put(key, bmp);
  } catch {
    /* leave missing */
  }
}

/** Drop every thumbnail of a file that changed on disk, so it's drawn again from the new one. */
export function forgetThumbs(path: string) {
  const prefix = `${path}@`;
  for (const [k, bmp] of thumbs)
    if (k.startsWith(prefix)) {
      bmp.close();
      thumbs.delete(k);
    }
  for (const k of [...pending]) if (k.startsWith(prefix)) pending.delete(k);
  notify();
}

function put(key: string, bmp: ImageBitmap) {
  thumbs.set(key, bmp);
  pending.delete(key);
  while (thumbs.size > MAX_THUMBS) {
    const first = thumbs.keys().next().value as string;
    thumbs.get(first)?.close();
    thumbs.delete(first);
  }
  notify();
}

/** How each queued file's frames are converted for display (HDR to SDR). */
const colors = new Map<string, SourceColor>();

function flushQueue() {
  flushScheduled = false;
  const jobs = [...queue.entries()];
  queue.clear();
  for (const [path, set] of jobs) {
    const times = [...set].sort((a, b) => a - b).slice(0, 60);
    void thumbnails(path, times, THUMB_H * 2, (t, bmp) => put(`${path}@${t.toFixed(3)}`, bmp), colors.get(path)).catch(() => {
      for (const t of times) pending.delete(`${path}@${t.toFixed(3)}`);
    });
  }
}

/* ---- waveform peaks ---- */
const peaks = new Map<string, Peaks | null>();
export function peaksOf(m: MediaItem, stream = 0): Peaks | null {
  const key = `${m.fingerprint}:${playablePath(m)}:${stream}`;
  if (peaks.has(key)) return peaks.get(key) ?? null;
  peaks.set(key, null);
  void peaksFor(m, stream).then((p) => {
    if (p) {
      peaks.set(key, p);
      notify();
    }
  });
  return null;
}
