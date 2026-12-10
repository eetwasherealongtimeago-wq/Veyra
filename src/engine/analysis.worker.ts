/// <reference lib="webworker" />
/** Background media analysis: probing, thumbnails, filmstrips, waveform peaks. */
import { AudioSampleSink, CanvasSink, type InputVideoTrack } from 'mediabunny';
import { openInput } from './decode/inputs';
import { parseAudioKey } from '@core/audiostreams';

export type AnalysisRequest =
  | { id: number; type: 'probe'; path: string }
  | { id: number; type: 'thumbs'; path: string; times: number[]; height: number }
  | { id: number; type: 'peaks'; path: string; binsPerSec: number };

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

async function thumbs(id: number, path: string, times: number[], height: number) {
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

ctx.onmessage = async (e: MessageEvent<AnalysisRequest>) => {
  const r = e.data;
  try {
    if (r.type === 'probe') ctx.postMessage({ id: r.id, done: true, result: await probe(r.path) });
    else if (r.type === 'thumbs') await thumbs(r.id, r.path, r.times, r.height);
    else if (r.type === 'peaks') await peaks(r.id, r.path, r.binsPerSec);
  } catch (err) {
    ctx.postMessage({ id: r.id, done: true, error: (err as Error).message ?? String(err) });
  }
};
