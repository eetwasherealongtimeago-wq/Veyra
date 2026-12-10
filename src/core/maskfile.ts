/**
 * Per-frame masks of a clip (from AI analysis), in one file with random access by frame:
 *
 *   0  'VMSK'          4  u16 version (1)   6  u16 width   8  u16 height   10 u16 filter
 *   12 f64 frame rate  20 u32 first frame   24 u32 frame count
 *   28 u32 offsets[count + 1] (from the start of the file), then each frame as 8-bit
 *      coverage (0 to 255), width × height, compressed with raw deflate. With filter 1, each
 *      byte holds the difference from the pixel above (see packMaskFrame).
 *
 * Frames are numbered at the media's frame rate from its start, so trims and speed changes
 * look up the right mask from the clip's source time.
 */
import type { Clip, MediaItem } from './model';
import { FLICKS, type Time } from './time';

export const MASK_MAGIC = 0x4b534d56; // 'VMSK' little-endian
export const MASK_HEADER = 28;

export interface MaskHeader {
  width: number;
  height: number;
  fps: number;
  first: number;
  count: number;
  /** 0: plain coverage; 1: rows stored as differences from the row above. */
  filter: number;
  offsets: Uint32Array;
}

export function parseMaskHeader(buf: ArrayBuffer): MaskHeader {
  const v = new DataView(buf);
  if (buf.byteLength < MASK_HEADER || v.getUint32(0, true) !== MASK_MAGIC) throw new Error('not a Veyra mask file');
  if (v.getUint16(4, true) !== 1) throw new Error('mask file from a newer version');
  const count = v.getUint32(24, true);
  const need = MASK_HEADER + 4 * (count + 1);
  if (buf.byteLength < need) throw new Error('mask file is truncated');
  const offsets = new Uint32Array(count + 1);
  for (let i = 0; i <= count; i++) offsets[i] = v.getUint32(MASK_HEADER + 4 * i, true);
  return { width: v.getUint16(6, true), height: v.getUint16(8, true), fps: v.getFloat64(12, true), first: v.getUint32(20, true), count, filter: v.getUint16(10, true), offsets };
}

/** Bytes to read for the header of a file with `count` frames. */
export const maskHeaderSize = (count: number) => MASK_HEADER + 4 * (count + 1);

export function buildMaskFile(h: Omit<MaskHeader, 'offsets' | 'count'>, frames: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const head = maskHeaderSize(frames.length);
  const total = head + frames.reduce((a, f) => a + f.length, 0);
  const out = new Uint8Array(total);
  const v = new DataView(out.buffer);
  v.setUint32(0, MASK_MAGIC, true);
  v.setUint16(4, 1, true);
  v.setUint16(6, h.width, true);
  v.setUint16(8, h.height, true);
  v.setUint16(10, h.filter, true);
  v.setFloat64(12, h.fps, true);
  v.setUint32(20, h.first, true);
  v.setUint32(24, frames.length, true);
  let pos = head;
  frames.forEach((f, i) => {
    v.setUint32(MASK_HEADER + 4 * i, pos, true);
    out.set(f, pos);
    pos += f.length;
  });
  v.setUint32(MASK_HEADER + 4 * frames.length, pos, true);
  return out;
}

/**
 * A mask frame ready to deflate (filter 1). Coverage within about 6 % of empty or full snaps to
 * it and the soft edge between keeps 64 levels: no visible change once the edge is feathered, but
 * long runs of equal bytes. Each row is then stored as its difference from the row above, which
 * turns the inside and outside of the subject into zeros. About 2.5× smaller than the raw mask.
 */
export function packMaskFrame(px: Uint8Array, width: number): Uint8Array {
  const q = new Uint8Array(px.length);
  for (let i = 0; i < px.length; i++) {
    const v = px[i];
    q[i] = v <= 16 ? 0 : v >= 230 ? 255 : Math.min(255, Math.round(((v - 16) * 255) / 214 / 4) * 4);
  }
  const out = new Uint8Array(px.length);
  for (let i = 0; i < px.length; i++) out[i] = (q[i] - (i >= width ? q[i - width] : 0)) & 255;
  return out;
}

/** Undoes packMaskFrame's row filter, in place. */
export function unpackMaskFrame(data: Uint8Array, width: number): Uint8Array {
  for (let i = width; i < data.length; i++) data[i] = (data[i] + data[i - width]) & 255;
  return data;
}

/** Frame index for a source time in seconds, or -1 outside the analyzed range. */
export function maskFrameAt(h: Pick<MaskHeader, 'fps' | 'first' | 'count'>, seconds: number): number {
  const i = Math.floor(seconds * h.fps + 1e-4) - h.first;
  return i >= 0 && i < h.count ? i : -1;
}

async function pipe(data: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array<ArrayBuffer>> {
  const s = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(stream as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
  return new Uint8Array(await new Response(s).arrayBuffer());
}
export const deflate = (d: Uint8Array) => pipe(d, new CompressionStream('deflate-raw'));
export const inflate = (d: Uint8Array) => pipe(d, new DecompressionStream('deflate-raw'));

/** Frame rate mask frames are numbered at: the media's own. */
export const mediaFps = (m: MediaItem) => (m.video ? m.video.frameRate.num / m.video.frameRate.den : 30);

/**
 * Frames of the media a clip shows (at the media's frame rate), [first, first + count), including
 * `before` and `after` of timeline time past its ends that transitions show from its handles.
 */
export function clipFrames(clip: Clip, m: MediaItem, before: Time = 0, after: Time = 0): { first: number; count: number } {
  const fps = mediaFps(m);
  if (clip.freezeAt != null) {
    const f = Math.floor((clip.freezeAt / FLICKS) * fps + 1e-4);
    return { first: f, count: 1 };
  }
  const s = Math.abs(clip.speed);
  // A reversed clip reads the handle before its in point at its end.
  const [pre, post] = clip.speed < 0 ? [after, before] : [before, after];
  const a = (clip.in - pre * s) / FLICKS;
  const b = (clip.in + (clip.duration + post) * s) / FLICKS;
  const last = Math.max(0, Math.ceil(Math.min(b, m.duration / FLICKS) * fps - 1e-4));
  const first = Math.max(0, Math.floor(a * fps + 1e-4));
  return { first, count: Math.max(1, last - first) };
}

/** What a mask file name says about it: …-<model>-<first>-<count>-<stamp>.vmask */
export function maskInfo(path: string): { model: string; first: number; count: number } | null {
  const m = /-(modnet|birefnet-lite)-(\d+)-(\d+)-\d+\.vmask$/.exec(path);
  return m ? { model: m[1], first: Number(m[2]), count: Number(m[3]) } : null;
}

/** A picture shown turned clockwise by `rotation`, turned back to how it was stored. */
export function unrotate(px: Uint8Array, w: number, h: number, rotation: 0 | 90 | 180 | 270): Uint8Array {
  if (!rotation) return px;
  const out = new Uint8Array(px.length);
  const [cw, ch] = rotation === 180 ? [w, h] : [h, w];
  for (let y = 0; y < ch; y++)
    for (let x = 0; x < cw; x++) {
      // Where stored pixel (x, y) is shown.
      const [dx, dy] = rotation === 90 ? [ch - 1 - y, x] : rotation === 180 ? [cw - 1 - x, ch - 1 - y] : [y, cw - 1 - x];
      out[y * cw + x] = px[dy * w + dx];
    }
  return out;
}
