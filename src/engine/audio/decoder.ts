/**
 * Chunked audio decoding with an LRU cache. Long media are never decoded whole:
 * playback and export pull 2-second chunks around the playhead.
 */
import { AudioBufferSink, type InputAudioTrack } from 'mediabunny';
import { openInput } from '../decode/inputs';
import { parseAudioKey } from '@core/audiostreams';

export const CHUNK_SEC = 2;
const MAX_CHUNKS = 160;

interface TrackInfo {
  track: InputAudioTrack;
  sink: AudioBufferSink;
  sampleRate: number;
  channels: number;
  duration: number;
}

const tracks = new Map<string, Promise<TrackInfo | null>>();
const chunks = new Map<string, AudioBuffer | Promise<AudioBuffer | null> | null>();

/** `key` is a file path, or a path naming one of its streams (see `audioKey`). */
function trackFor(key: string): Promise<TrackInfo | null> {
  let p = tracks.get(key);
  if (!p) {
    const { path, stream } = parseAudioKey(key);
    p = (async () => {
      try {
        const entry = openInput(path);
        const track = stream === null ? await entry.audio : ((await entry.input.getAudioTracks())[stream] ?? null);
        if (!track) return null;
        if (!(await track.canDecode())) return null;
        const duration = await entry.input.computeDuration();
        return { track, sink: new AudioBufferSink(track), sampleRate: track.sampleRate, channels: track.numberOfChannels, duration };
      } catch (err) {
        console.warn('audio open failed', path, stream, err);
        return null;
      }
    })();
    tracks.set(key, p);
  }
  return p;
}

export async function audioInfo(path: string) {
  const t = await trackFor(path);
  return t ? { sampleRate: t.sampleRate, channels: t.channels, duration: t.duration } : null;
}

function touch(key: string, v: AudioBuffer | Promise<AudioBuffer | null> | null) {
  chunks.delete(key);
  chunks.set(key, v);
  while (chunks.size > MAX_CHUNKS) {
    const first = chunks.keys().next().value!;
    chunks.delete(first);
  }
}

/** Synchronous lookup: returns the chunk if decoded, otherwise starts decoding and returns undefined. */
export function peekChunk(ctx: BaseAudioContext, path: string, index: number): AudioBuffer | null | undefined {
  const key = `${path}|${index}`;
  const v = chunks.get(key);
  if (v instanceof AudioBuffer) {
    touch(key, v);
    return v;
  }
  if (v === null) return null;
  if (!v) void getChunk(ctx, path, index);
  return undefined;
}

export function getChunk(ctx: BaseAudioContext, path: string, index: number): Promise<AudioBuffer | null> {
  const key = `${path}|${index}`;
  const v = chunks.get(key);
  if (v instanceof AudioBuffer) return Promise.resolve(v);
  if (v === null) return Promise.resolve(null);
  if (v) return v;
  const p = (async (): Promise<AudioBuffer | null> => {
    const info = await trackFor(path);
    if (!info) return null;
    const start = index * CHUNK_SEC;
    if (start >= info.duration) return null;
    const end = Math.min(info.duration, start + CHUNK_SEC);
    const sr = info.sampleRate;
    const length = Math.max(1, Math.round((end - start) * sr));
    const out = ctx.createBuffer(Math.max(1, Math.min(info.channels, 8)), length, sr);
    try {
      for await (const wrapped of info.sink.buffers(start, end)) {
        const b = wrapped.buffer;
        const offset = Math.round((wrapped.timestamp - start) * sr);
        for (let c = 0; c < out.numberOfChannels; c++) {
          const src = b.getChannelData(Math.min(c, b.numberOfChannels - 1));
          const dst = out.getChannelData(c);
          let s0 = 0;
          let d0 = offset;
          if (d0 < 0) {
            s0 = -d0;
            d0 = 0;
          }
          const n = Math.min(src.length - s0, dst.length - d0);
          if (n > 0) dst.set(src.subarray(s0, s0 + n), d0);
        }
      }
    } catch (err) {
      console.warn('audio decode failed', path, index, err);
    }
    touch(key, out);
    return out;
  })();
  touch(key, p);
  return p;
}

/** Decode a whole range into one buffer at the context rate (used by waveform analysis). */
export async function decodeRange(ctx: BaseAudioContext, path: string, start: number, end: number): Promise<AudioBuffer | null> {
  const info = await trackFor(path);
  if (!info) return null;
  const first = Math.floor(start / CHUNK_SEC);
  const last = Math.floor(Math.max(start, end - 1e-6) / CHUNK_SEC);
  const parts = await Promise.all(Array.from({ length: last - first + 1 }, (_, i) => getChunk(ctx, path, first + i)));
  const sr = info.sampleRate;
  const len = Math.max(1, Math.round((end - start) * sr));
  const out = ctx.createBuffer(Math.max(1, Math.min(info.channels, 8)), len, sr);
  parts.forEach((p, i) => {
    if (!p) return;
    const offset = Math.round(((first + i) * CHUNK_SEC - start) * sr);
    for (let c = 0; c < out.numberOfChannels; c++) {
      const src = p.getChannelData(Math.min(c, p.numberOfChannels - 1));
      const dst = out.getChannelData(c);
      let s0 = 0;
      let d0 = offset;
      if (d0 < 0) {
        s0 = -d0;
        d0 = 0;
      }
      const n = Math.min(src.length - s0, dst.length - d0);
      if (n > 0) dst.set(src.subarray(s0, s0 + n), d0);
    }
  });
  return out;
}

export function forgetAudio(path?: string) {
  if (!path) {
    tracks.clear();
    chunks.clear();
    return;
  }
  for (const k of [...tracks.keys()]) if (parseAudioKey(k).path === path) tracks.delete(k);
  for (const k of [...chunks.keys()]) if (parseAudioKey(k.slice(0, k.lastIndexOf('|'))).path === path) chunks.delete(k);
}
