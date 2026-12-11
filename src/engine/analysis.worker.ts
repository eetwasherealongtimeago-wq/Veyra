/// <reference lib="webworker" />
/** Background media analysis: probing, thumbnails, filmstrips, waveform peaks. */
import { AudioSampleSink, CanvasSink, type InputVideoTrack } from 'mediabunny';
import { openInput } from './decode/inputs';
import { parseAudioKey } from '@core/audiostreams';
import { frameMotion, pyramid, toGray, type Gray, type Level } from './track/motion';
import { stepRegion, type RegionState } from './track/region';
import type { Sim } from '@core/tracking';
import type { SourceColor } from '@core/hdr';
import { canDrawHdr, hdrThumbnails } from './hdrThumbs';
import { frameChange, hsvFrame, type FrameChanges } from '@core/scenes';

export type AnalysisRequest =
  | { id: number; type: 'probe'; path: string }
  | { id: number; type: 'thumbs'; path: string; times: number[]; height: number; color?: SourceColor }
  | { id: number; type: 'peaks'; path: string; binsPerSec: number }
  /** Camera motion between consecutive frames, for stabilization. */
  | { id: number; type: 'motion'; path: string; fps: number; first: number; count: number }
  /** Follow a box from source frame `from` to `to` (either direction); poses are fractions of the frame from its centre. */
  | { id: number; type: 'track'; path: string; fps: number; from: number; to: number; start: TrackPose }
  /** How much each frame changes from the three before it, for scene cut detection. */
  | { id: number; type: 'scenes'; path: string; fps: number; first: number; count: number }
  | { id: number; type: 'cancel'; target: number };

export interface TrackPose {
  x: number;
  y: number;
  /** Box size as drawn, fractions of the frame width and height. */
  w: number;
  h: number;
  scale: number;
  angle: number;
}

export interface TrackResult {
  /** Last frame tracked. */
  last: number;
  /** The region couldn't be found after `last`. */
  lost: boolean;
}

export interface MotionResult {
  /** `steps[k]` moves frame k's picture to frame k + 1: centred, in frame-width units. */
  steps: Sim[];
  /** Height / width of the analyzed (unrotated) frames. */
  aspect: number;
  /** Share of steps measured with confidence; the rest are taken as no motion. */
  measured: number;
}

export interface MbProbe {
  container: string;
  duration: number;
  video: null | { codec: string | null; width: number; height: number; rotation: number; fps: number; canDecode: boolean; hasAlpha: boolean };
  audio: null | { codec: string | null; sampleRate: number; channels: number; canDecode: boolean };
  /** Every audio track in file order (the same order as FFmpeg's audio stream indices). */
  audioTracks?: { codec: string | null; channels: number; canDecode: boolean; default: boolean }[];
}

const ctx = self as unknown as DedicatedWorkerGlobalScope;

const sinks = new Map<string, Promise<CanvasSink | null>>();
function canvasSink(path: string, height: number): Promise<CanvasSink | null> {
  const key = `${path}|${height}`;
  let s = sinks.get(key);
  if (!s) {
    s = (async () => {
      const track = (await openInput(path).video) as InputVideoTrack | null;
      if (!track || !(await track.canDecode())) return null;
      return new CanvasSink(track, { height, fit: 'contain', poolSize: 0 } as never);
    })().catch(() => null);
    sinks.set(key, s);
    if (sinks.size > 64) sinks.delete(sinks.keys().next().value!);
  }
  return s;
}

async function probe(path: string): Promise<MbProbe> {
  const e = openInput(path);
  const fmt = await e.input.getFormat();
  const duration = await e.input.computeDuration();
  const v = await e.video;
  const a = await e.audio;
  let video: MbProbe['video'] = null;
  if (v) {
    const stats = await v.computePacketStats(120).catch(() => null);
    video = {
      codec: await v.getCodec(),
      width: await v.getDisplayWidth(),
      height: await v.getDisplayHeight(),
      rotation: await v.getRotation(),
      fps: stats?.averagePacketRate ?? 30,
      canDecode: await v.canDecode(),
      hasAlpha: false,
    };
  }
  let audio: MbProbe['audio'] = null;
  if (a) audio = { codec: await a.getCodec(), sampleRate: a.sampleRate, channels: a.numberOfChannels, canDecode: await a.canDecode() };
  const all = await e.input.getAudioTracks().catch(() => []);
  const audioTracks = await Promise.all(
    all.map(async (t) => ({
      codec: await t.getCodec(),
      channels: t.numberOfChannels,
      canDecode: await t.canDecode().catch(() => false),
      default: (await t.getDisposition().catch(() => null))?.default ?? false,
    })),
  );
  return { container: fmt.name, duration, video, audio, audioTracks };
}

async function thumbs(id: number, path: string, times: number[], height: number, color?: SourceColor) {
  if (color && color.transfer !== 0 && canDrawHdr()) {
    const track = (await openInput(path).video) as InputVideoTrack | null;
    if (track && (await track.canDecode())) {
      for await (const { i, bitmap } of hdrThumbnails(track, times, height, color)) ctx.postMessage({ id, partial: true, t: times[i], bitmap }, [bitmap]);
      ctx.postMessage({ id, done: true });
      return;
    }
  }
  const sink = await canvasSink(path, height);
  if (!sink) {
    ctx.postMessage({ id, done: true, error: 'not decodable' });
    return;
  }
  let i = 0;
  for await (const wc of sink.canvasesAtTimestamps(times)) {
    const t = times[i++];
    if (!wc) continue;
    const bmp = (wc.canvas as OffscreenCanvas).transferToImageBitmap?.() ?? (await createImageBitmap(wc.canvas));
    ctx.postMessage({ id, partial: true, t, bitmap: bmp }, [bmp]);
  }
  ctx.postMessage({ id, done: true });
}

async function peaks(id: number, key: string, binsPerSec: number) {
  const { path, stream } = parseAudioKey(key);
  const e = openInput(path);
  const track = stream === null ? await e.audio : ((await e.input.getAudioTracks())[stream] ?? null);
  if (!track || !(await track.canDecode())) {
    ctx.postMessage({ id, done: true, result: null });
    return;
  }
  const duration = await e.input.computeDuration();
  const bins = Math.max(1, Math.ceil(duration * binsPerSec));
  const out = new Float32Array(bins * 2); // min, max interleaved
  for (let i = 0; i < bins; i++) {
    out[i * 2] = 1;
    out[i * 2 + 1] = -1;
  }
  const sink = new AudioSampleSink(track);
  let lastPost = performance.now();
  let buf = new Float32Array(0);
  for await (const sample of sink.samples()) {
    const frames = sample.numberOfFrames;
    const chans = sample.numberOfChannels;
    const sr = sample.sampleRate;
    if (buf.length < frames) buf = new Float32Array(frames);
    const mono = new Float32Array(frames);
    for (let c = 0; c < chans; c++) {
      sample.copyTo(buf, { planeIndex: c, format: 'f32-planar' } as never);
      for (let i = 0; i < frames; i++) mono[i] += buf[i] / chans;
    }
    const t0 = sample.timestamp;
    for (let i = 0; i < frames; i++) {
      const b = Math.floor((t0 + i / sr) * binsPerSec);
      if (b < 0 || b >= bins) continue;
      const v = mono[i];
      if (v < out[b * 2]) out[b * 2] = v;
      if (v > out[b * 2 + 1]) out[b * 2 + 1] = v;
    }
    sample.close();
    if (performance.now() - lastPost > 400) {
      lastPost = performance.now();
      ctx.postMessage({ id, partial: true, progress: Math.min(1, t0 / Math.max(duration, 1e-3)) });
    }
  }
  for (let i = 0; i < bins; i++) {
    if (out[i * 2] > out[i * 2 + 1]) {
      out[i * 2] = 0;
      out[i * 2 + 1] = 0;
    }
  }
  ctx.postMessage({ id, done: true, result: { binsPerSec, data: out } }, [out.buffer]);
}

const cancelled = new Set<number>();

/** Analysis height: enough detail for sub-pixel accuracy, small enough to run faster than real time. */
const MOTION_HEIGHT = 360;

async function motion(id: number, path: string, fps: number, first: number, count: number) {
  const track = (await openInput(path).video) as InputVideoTrack | null;
  if (!track) throw new Error('This clip has no video to analyze');
  if (!(await track.canDecode())) throw new Error("This clip's video can't be decoded here. Create optimized media for it first");
  // Effects see the frame as stored, before the file's rotation is applied: analyze it the same way.
  const cw = await track.getCodedWidth();
  const ch = await track.getCodedHeight();
  const h = Math.min(MOTION_HEIGHT, ch);
  const w = Math.max(16, Math.round((cw * h) / ch));
  const sink = new CanvasSink(track, { width: w, height: h, fit: 'fill', rotation: 0, poolSize: 1 } as never);
  const times = Array.from({ length: count }, (_, i) => (first + i + 0.5) / fps);
  const steps: Sim[] = [];
  let prev: Level[] | null = null;
  let good = 0;
  let lastPost = 0;
  let i = 0;
  for await (const wc of sink.canvasesAtTimestamps(times)) {
    if (cancelled.has(id)) throw new Error('cancelled');
    let cur: Level[] | null = null;
    if (wc) {
      const px = (wc.canvas as OffscreenCanvas).getContext('2d', { willReadFrequently: true } as never) as OffscreenCanvasRenderingContext2D;
      cur = pyramid(toGray(px.getImageData(0, 0, w, h).data, w, h), 4);
    }
    if (i > 0) {
      // A cut, a flash or a missing frame: no trustworthy motion, so assume none.
      let step: Sim = { a: 1, b: 0, tx: 0, ty: 0 };
      if (prev && cur) {
        const r = frameMotion(prev, cur);
        if (r.confidence >= 0.2) {
          step = { a: r.m.a, b: r.m.b, tx: r.m.tx / w, ty: r.m.ty / w };
          good++;
        }
      }
      steps.push(step);
    }
    prev = cur ?? prev;
    i++;
    if (performance.now() - lastPost > 150) {
      lastPost = performance.now();
      ctx.postMessage({ id, partial: true, progress: i / count });
    }
  }
  while (steps.length < count - 1) steps.push({ a: 1, b: 0, tx: 0, ty: 0 });
  const result: MotionResult = { steps, aspect: h / w, measured: steps.length ? good / steps.length : 1 };
  ctx.postMessage({ id, done: true, result });
}

/** Scene cuts need the picture's layout and colour, not detail. */
const SCENE_HEIGHT = 72;

async function scenes(id: number, path: string, fps: number, first: number, count: number) {
  const track = (await openInput(path).video) as InputVideoTrack | null;
  if (!track) throw new Error('This clip has no video to analyze');
  if (!(await track.canDecode())) throw new Error("This clip's video can't be decoded here. Create optimized media for it first");
  const cw = await track.getCodedWidth();
  const ch = await track.getCodedHeight();
  const h = Math.min(SCENE_HEIGHT, ch);
  const w = Math.max(16, Math.round((cw * h) / ch));
  const sink = new CanvasSink(track, { width: w, height: h, fit: 'fill', rotation: 0, poolSize: 1 } as never);
  const times = Array.from({ length: count }, (_, i) => (first + i + 0.5) / fps);
  const out: FrameChanges = { back1: new Float32Array(count).fill(NaN), back2: new Float32Array(count).fill(NaN), back3: new Float32Array(count).fill(NaN) };
  const recent: (Uint8Array | null)[] = [];
  let lastPost = 0;
  let i = 0;
  for await (const wc of sink.canvasesAtTimestamps(times)) {
    if (cancelled.has(id)) throw new Error('cancelled');
    let cur: Uint8Array | null = null;
    if (wc) {
      const g = (wc.canvas as OffscreenCanvas).getContext('2d', { willReadFrequently: true } as never) as OffscreenCanvasRenderingContext2D;
      cur = hsvFrame(g.getImageData(0, 0, w, h).data, w * h);
    }
    // A frame that didn't decode repeats the one before, as playback shows it.
    cur ??= recent[0] ?? null;
    if (cur) {
      const arrs = [out.back1, out.back2, out.back3];
      for (let k = 0; k < 3; k++) if (recent[k]) arrs[k][i] = frameChange(recent[k]!, cur);
    }
    recent.unshift(cur);
    recent.length = Math.min(recent.length, 3);
    i++;
    if (performance.now() - lastPost > 150) {
      lastPost = performance.now();
      ctx.postMessage({ id, partial: true, progress: i / count });
    }
  }
  ctx.postMessage({ id, done: true, result: out }, [out.back1.buffer, out.back2.buffer, out.back3.buffer]);
}

/** Analysis height for the object tracker: small objects need more detail than camera motion. */
const TRACK_HEIGHT = 540;

/**
 * Frames in the order asked, as grey images. Going backward, chunks are decoded forward (as
 * video decodes) and handed out in reverse.
 */
async function* grayFrames(sink: CanvasSink, frames: number[], fps: number, w: number, h: number): AsyncGenerator<{ frame: number; g: Gray | null }> {
  const read = (c: { canvas: unknown } | null) => (c ? toGray((c.canvas as OffscreenCanvas).getContext('2d', { willReadFrequently: true } as never)!.getImageData(0, 0, w, h).data, w, h) : null);
  if (frames.length < 2 || frames[1] > frames[0]) {
    let i = 0;
    for await (const c of sink.canvasesAtTimestamps(frames.map((f) => (f + 0.5) / fps))) yield { frame: frames[i++], g: read(c) };
    return;
  }
  for (let i = 0; i < frames.length; i += 24) {
    const chunk = frames.slice(i, i + 24).reverse();
    const out: { frame: number; g: Gray | null }[] = [];
    let k = 0;
    for await (const c of sink.canvasesAtTimestamps(chunk.map((f) => (f + 0.5) / fps))) out.push({ frame: chunk[k++], g: read(c) });
    for (let j = out.length - 1; j >= 0; j--) yield out[j];
  }
}

async function track(id: number, path: string, fps: number, from: number, to: number, start: TrackPose) {
  const vt = (await openInput(path).video) as InputVideoTrack | null;
  if (!vt) throw new Error('This clip has no video to track');
  if (!(await vt.canDecode())) throw new Error("This clip's video can't be decoded here. Create optimized media for it first");
  const cw = await vt.getCodedWidth();
  const ch = await vt.getCodedHeight();
  const h = Math.min(TRACK_HEIGHT, ch);
  const w = Math.max(16, Math.round((cw * h) / ch));
  const sink = new CanvasSink(vt, { width: w, height: h, fit: 'fill', rotation: 0, poolSize: 1 } as never);
  const dir = to >= from ? 1 : -1;
  const frames: number[] = [];
  for (let f = from; dir > 0 ? f <= to : f >= to; f += dir) frames.push(f);
  let st: RegionState = { x: (start.x + 0.5) * w, y: (start.y + 0.5) * h, w: start.w * w, h: start.h * h, scale: start.scale, angle: start.angle, vx: 0, vy: 0 };
  let prev: Level[] | null = null;
  let last = from;
  let lost = false;
  let batch: number[][] = [];
  let lastPost = performance.now();
  const flush = (done: number) => {
    ctx.postMessage({ id, partial: true, progress: done / frames.length, samples: batch });
    batch = [];
    lastPost = performance.now();
  };
  let n = 0;
  for await (const { frame, g } of grayFrames(sink, frames, fps, w, h)) {
    if (cancelled.has(id)) break;
    n++;
    if (!g) continue;
    const cur = pyramid(g, 4);
    if (prev) {
      const r = stepRegion(prev, cur, st);
      const { hw, hh } = { hw: (st.w * st.scale) / 2, hh: (st.h * st.scale) / 2 };
      // Lost: it can't be found, or it left the frame.
      if (!r || r.state.x < -hw / 2 || r.state.y < -hh / 2 || r.state.x > w + hw / 2 || r.state.y > h + hh / 2) {
        lost = true;
        break;
      }
      st = r.state;
      batch.push([frame, round(st.x / w - 0.5), round(st.y / h - 0.5), round(st.scale), round(st.angle)]);
      last = frame;
    }
    prev = cur;
    if (performance.now() - lastPost > 120) flush(n);
  }
  flush(n);
  const result: TrackResult = { last, lost };
  ctx.postMessage({ id, done: true, result });
}

const round = (v: number) => Math.round(v * 1e6) / 1e6;

ctx.onmessage = async (e: MessageEvent<AnalysisRequest>) => {
  const r = e.data;
  if (r.type === 'cancel') {
    cancelled.add(r.target);
    return;
  }
  try {
    if (r.type === 'probe') ctx.postMessage({ id: r.id, done: true, result: await probe(r.path) });
    else if (r.type === 'thumbs') await thumbs(r.id, r.path, r.times, r.height, r.color);
    else if (r.type === 'peaks') await peaks(r.id, r.path, r.binsPerSec);
    else if (r.type === 'motion') await motion(r.id, r.path, r.fps, r.first, r.count);
    else if (r.type === 'track') await track(r.id, r.path, r.fps, r.from, r.to, r.start);
    else if (r.type === 'scenes') await scenes(r.id, r.path, r.fps, r.first, r.count);
  } catch (err) {
    ctx.postMessage({ id: r.id, done: true, error: (err as Error).message ?? String(err) });
  } finally {
    cancelled.delete(r.id);
  }
};
