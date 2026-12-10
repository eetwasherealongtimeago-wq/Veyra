/// <reference lib="webworker" />
/**
 * Export worker: renders every frame exactly (waiting for decoders, never dropping),
 * then either encodes with WebCodecs and muxes with mediabunny, or hands raw RGBA
 * frames back for FFmpeg (ProRes, DNxHR…).
 */
import { Output, Mp4OutputFormat, MovOutputFormat, WebMOutputFormat, MkvOutputFormat, StreamTarget, VideoSampleSource, VideoSample, AudioSampleSource, AudioSample, canEncodeAudio, type StreamTargetChunk } from 'mediabunny';
import { registerAacEncoder } from '@mediabunny/aac-encoder';
import type { Project } from '@core/model';
import { FLICKS, frameDuration, type Rational, type Time } from '@core/time';
import { Renderer } from './render/renderer';
import { loadWorkerFonts } from './render/fonts';

/** Frames go to the encoder as I420 in this space, so files are tagged like the source video. */
const REC709: VideoColorSpaceInit = { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false };

export interface ExportJob {
  project: Project;
  seqId: string;
  start: Time;
  end: Time;
  width: number;
  height: number;
  fps: Rational;
  mode: 'webcodecs' | 'raw';
  container: 'mp4' | 'mov' | 'webm' | 'mkv';
  video: { codec: 'avc' | 'hevc' | 'vp9' | 'av1'; bitrate: number; hw: 'no-preference' | 'prefer-hardware' | 'prefer-software'; keyFrameSec: number } | null;
  audio: { codec: 'aac' | 'opus' | 'pcm-s16' | 'pcm-f32'; bitrate: number; sampleRate: number; channels: number } | null;
}

/**
 * Audio is pulled in segments (worker posts `needAudio`, the page renders the next
 * slice of the mix offline and answers with `audio`, or `audio` with null at the end),
 * so memory stays bounded for long programmes.
 */
export type ExportIn =
  | { type: 'start'; job: ExportJob }
  | { type: 'audio'; data: Float32Array[] | null }
  | { type: 'ack'; id: number }
  | { type: 'cancel' };

export type ExportOut =
  | { type: 'data'; id: number; data: Uint8Array; position: number }
  | { type: 'frame'; id: number; data: Uint8Array; index: number }
  | { type: 'needAudio' }
  | { type: 'progress'; frame: number; total: number; fps: number }
  | { type: 'done'; frames: number; encoder: string }
  | { type: 'error'; message: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const post = (m: ExportOut, t: Transferable[] = []) => ctx.postMessage(m, t);
let cancelled = false;
const acks = new Map<number, () => void>();
let nextId = 1;
let audioWaiter: ((d: Float32Array[] | null) => void) | null = null;

function nextAudio(): Promise<Float32Array[] | null> {
  return new Promise((res) => {
    audioWaiter = res;
    post({ type: 'needAudio' });
  });
}

function waitAck(id: number): Promise<void> {
  return new Promise((res) => acks.set(id, res));
}

async function run(job: ExportJob) {
  cancelled = false;
  const seq = job.project.sequences[job.seqId];
  if (!seq) throw new Error('Sequence not found');
  const fd = frameDuration(job.fps);
  const total = Math.max(1, Math.round((job.end - job.start) / fd));
  const canvas = new OffscreenCanvas(job.width, job.height);
  let renderer: Renderer | null = null;
  if (job.video || job.mode === 'raw') {
    await loadWorkerFonts();
    renderer = new Renderer(canvas);
    renderer.project = job.project;
    renderer.preferProxies = false;
    renderer.playing = true; // sequential decoding
  }
  const scale = job.width / seq.settings.width;
  let encoderName = 'ffmpeg';

  let output: Output | null = null;
  let vsrc: VideoSampleSource | null = null;
  let asrc: AudioSampleSource | null = null;
  if (job.mode === 'webcodecs') {
    const writable = new WritableStream<StreamTargetChunk>({
      async write(chunk) {
        const id = nextId++;
        const copy = chunk.data.slice();
        const p = waitAck(id);
        post({ type: 'data', id, data: copy, position: chunk.position }, [copy.buffer]);
        await p;
      },
    });
    const format = job.container === 'mov' ? new MovOutputFormat() : job.container === 'webm' ? new WebMOutputFormat() : job.container === 'mkv' ? new MkvOutputFormat() : new Mp4OutputFormat();
    output = new Output({ format, target: new StreamTarget(writable, { chunked: true, chunkSize: 4 * 1024 * 1024 }) });
    if (job.video) {
      vsrc = new VideoSampleSource({
        codec: job.video.codec,
        bitrate: job.video.bitrate,
        keyFrameInterval: job.video.keyFrameSec,
        latencyMode: 'quality',
        hardwareAcceleration: job.video.hw,
        onEncoderConfig: (c) => {
          encoderName = `${c.codec}${c.hardwareAcceleration ? ` (${c.hardwareAcceleration})` : ''}`;
        },
      });
      output.addVideoTrack(vsrc, { frameRate: job.fps.num / job.fps.den });
    }
    if (job.audio) {
      if (job.audio.codec === 'aac' && !(await canEncodeAudio('aac'))) registerAacEncoder();
      asrc = new AudioSampleSource({ codec: job.audio.codec, bitrate: job.audio.bitrate });
      output.addAudioTrack(asrc);
    }
    await output.start();
  }

  // Audio runs alongside the frame loop; the muxer interleaves by timestamp.
  const totalSamples = job.audio ? Math.round(((job.end - job.start) / FLICKS) * job.audio.sampleRate) : 0;
  let fed = 0;
  const feedAudio = async () => {
    if (!asrc || !job.audio) return;
    const sr = job.audio.sampleRate;
    const block = sr; // one second per AudioSample
    for (;;) {
      if (cancelled) return;
      const seg = await nextAudio();
      if (!seg || cancelled) return;
      const chans = seg.length;
      const len = Math.min(seg[0].length, totalSamples - fed);
      for (let off = 0; off < len; off += block) {
        if (cancelled) return;
        const n = Math.min(block, len - off);
        const planar = new Float32Array(n * chans);
        for (let c = 0; c < chans; c++) planar.set(seg[c].subarray(off, off + n), c * n);
        const s = new AudioSample({ data: planar, format: 'f32-planar', numberOfChannels: chans, sampleRate: sr, timestamp: (fed + off) / sr });
        await asrc.add(s);
        s.close();
      }
      fed += len;
      if (!renderer) post({ type: 'progress', frame: Math.round((fed / Math.max(1, totalSamples)) * total), total, fps: 0 });
      if (fed >= totalSamples) return;
    }
  };

  const t0 = performance.now();
  let audioDone: Promise<void> | null = null;
  if (!renderer) audioDone = feedAudio();
  for (let i = 0; renderer && i < total; i++) {
    if (cancelled) break;
    const t = job.start + Math.round(i * fd);
    await renderer.prepare(seq, t, 30000);
    const tgt = renderer.renderSequence(seq, t, scale);
    if (job.mode === 'webcodecs') {
      if (tgt.width !== job.width || tgt.height !== job.height) throw new Error(`Rendered ${tgt.width}×${tgt.height} for a ${job.width}×${job.height} export.`);
      const { data, layout } = renderer.readI420(tgt);
      renderer.releaseTarget(tgt);
      if (vsrc) {
        const sample = new VideoSample(data, { format: 'I420', codedWidth: job.width, codedHeight: job.height, timestamp: i * (fd / FLICKS), duration: fd / FLICKS, colorSpace: REC709, layout });
        await vsrc.add(sample);
        sample.close();
      }
      if (i === 0 && asrc) audioDone = feedAudio();
    } else {
      const px = renderer.readPixels(tgt);
      renderer.releaseTarget(tgt);
      const id = nextId++;
      const p = waitAck(id);
      post({ type: 'frame', id, data: px, index: i }, [px.buffer]);
      await p;
    }
    if (i % 4 === 0 || i === total - 1) post({ type: 'progress', frame: i + 1, total, fps: (i + 1) / ((performance.now() - t0) / 1000) });
    if (i % 60 === 59) renderer.gc();
  }
  if (!audioDone && asrc) audioDone = feedAudio();
  await audioDone;
  if (output) {
    if (cancelled) await output.cancel();
    else await output.finalize();
  }
  renderer?.dispose();
  if (cancelled) throw new Error('Cancelled');
  post({ type: 'done', frames: total, encoder: encoderName });
}

ctx.onmessage = (e: MessageEvent<ExportIn>) => {
  const m = e.data;
  if (m.type === 'ack') {
    acks.get(m.id)?.();
    acks.delete(m.id);
  } else if (m.type === 'audio') {
    const w = audioWaiter;
    audioWaiter = null;
    w?.(m.data);
  } else if (m.type === 'cancel') {
    cancelled = true;
    for (const r of acks.values()) r();
    acks.clear();
    audioWaiter?.(null);
    audioWaiter = null;
  } else if (m.type === 'start') {
    run(m.job).catch((err) => post({ type: 'error', message: (err as Error).message ?? String(err) }));
  }
};
