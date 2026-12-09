/** Shared mediabunny Input cache (one Input per file, reused by all readers in a worker). */
import { ALL_FORMATS, Input, UrlSource, type InputAudioTrack, type InputVideoTrack } from 'mediabunny';

export function mediaUrl(path: string): string {
  return `veyra-media://file/${encodeURIComponent(path)}`;
}

interface Entry {
  input: Input;
  video: Promise<InputVideoTrack | null>;
  audio: Promise<InputAudioTrack | null>;
  lastUsed: number;
}

const cache = new Map<string, Entry>();
const MAX_INPUTS = 48;

export function openInput(path: string): Entry {
  let e = cache.get(path);
  if (!e) {
    const input = new Input({ source: new UrlSource(mediaUrl(path), { maxCacheSize: 64 << 20 } as never), formats: ALL_FORMATS });
    e = {
      input,
      video: input.getPrimaryVideoTrack().catch(() => null),
      audio: input.getPrimaryAudioTrack().catch(() => null),
      lastUsed: performance.now(),
    };
    cache.set(path, e);
    evict();
  }
  e.lastUsed = performance.now();
  return e;
}

function evict() {
  if (cache.size <= MAX_INPUTS) return;
  const sorted = [...cache.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed);
  for (const [k, v] of sorted.slice(0, cache.size - MAX_INPUTS)) {
    try {
      (v.input as unknown as { dispose?: () => void }).dispose?.();
    } catch {
      /* ignore */
    }
    cache.delete(k);
  }
}

export function closeInput(path: string) {
  const e = cache.get(path);
  if (!e) return;
  try {
    (e.input as unknown as { dispose?: () => void }).dispose?.();
  } catch {
    /* ignore */
  }
  cache.delete(path);
}
