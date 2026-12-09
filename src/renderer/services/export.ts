/**
 * Render queue. Each job renders every frame exactly in a dedicated worker (no dropped
 * or repeated frames), mixes audio offline in bounded segments, writes to
 * `<name>.partial.<ext>`, verifies the result (streams, size, duration, decoded frames)
 * and only then moves it into place. The project is snapshotted when the job is queued,
 * so later edits never leak into a running or queued export.
 */
import { create } from 'zustand';
import { canEncodeAudio, canEncodeVideo } from 'mediabunny';
import type { MediaItem, Project, Sequence } from '@core/model';
import { FLICKS, frameDuration, rateToFloat, type Time } from '@core/time';
import { sequenceDuration } from '@core/timeline';
import type { ExportIn, ExportJob, ExportOut } from '@engine/export.worker';
import { renderMix } from '@engine/audio/graph';
import { verifyDecode } from '@engine/analysis';
import type { ProbeResult } from '@shared/ipc';
import { getProject } from '../state/project';
import { editor, removeJob, toast, upsertJob } from '../state/editor';
import { ffmpeg } from './media';

// ─── presets ──────────────────────────────────────────────────────────────

export type PresetId = 'h264-high' | 'h264-small' | 'x264' | 'hevc' | 'av1' | 'vp9' | 'prores-hq' | 'prores' | 'dnxhr-hq' | 'ffv1' | 'wav' | 'm4a';

export interface Preset {
  id: PresetId;
  name: string;
  group: 'Delivery' | 'Mastering' | 'Audio only';
  ext: string;
  description: string;
  kind: 'webcodecs' | 'ffmpeg' | 'wav';
  hasVideo: boolean;
  container?: ExportJob['container'];
  videoCodec?: 'avc' | 'hevc' | 'vp9' | 'av1';
  audioCodec?: 'aac' | 'opus';
  /** Default video bitrate in bits per pixel per frame (WebCodecs presets). */
  bpp?: number;
  audioBitrate?: number;
  /** FFmpeg presets: the encoder that must be present, plus codec arguments. */
  ffEncoder?: string;
  ffVideo?: string[];
  ffAudio?: string[];
  ffPixFmt?: string;
  /** Keep RGB (no YUV matrix) for lossless RGB codecs. */
  ffRgb?: boolean;
}

export const PRESETS: Preset[] = [
  { id: 'h264-high', name: 'H.264, high quality', group: 'Delivery', ext: 'mp4', kind: 'webcodecs', hasVideo: true, container: 'mp4', videoCodec: 'avc', audioCodec: 'aac', bpp: 0.2, audioBitrate: 320_000, description: 'Plays everywhere. A good master for review and upload.' },
  { id: 'h264-small', name: 'H.264, small file', group: 'Delivery', ext: 'mp4', kind: 'webcodecs', hasVideo: true, container: 'mp4', videoCodec: 'avc', audioCodec: 'aac', bpp: 0.07, audioBitrate: 160_000, description: 'For sharing drafts by chat or email.' },
  { id: 'x264', name: 'H.264 (x264, constant quality)', group: 'Delivery', ext: 'mp4', kind: 'ffmpeg', hasVideo: true, ffEncoder: 'libx264', ffVideo: ['-c:v', 'libx264', '-preset', 'slow', '-crf', '17', '-profile:v', 'high', '-movflags', '+faststart'], ffAudio: ['-c:a', 'aac', '-b:a', '320k'], ffPixFmt: 'yuv420p', description: 'Software encoder. Smaller files at the same quality, slower to render.' },
  { id: 'hevc', name: 'H.265 / HEVC', group: 'Delivery', ext: 'mp4', kind: 'webcodecs', hasVideo: true, container: 'mp4', videoCodec: 'hevc', audioCodec: 'aac', bpp: 0.1, audioBitrate: 320_000, description: 'About half the size of H.264 at similar quality. Needs a hardware encoder.' },
  { id: 'av1', name: 'AV1', group: 'Delivery', ext: 'mp4', kind: 'webcodecs', hasVideo: true, container: 'mp4', videoCodec: 'av1', audioCodec: 'aac', bpp: 0.07, audioBitrate: 320_000, description: 'Most efficient codec for the web. Slow without a hardware encoder.' },
  { id: 'vp9', name: 'VP9 WebM', group: 'Delivery', ext: 'webm', kind: 'webcodecs', hasVideo: true, container: 'webm', videoCodec: 'vp9', audioCodec: 'opus', bpp: 0.1, audioBitrate: 192_000, description: 'Open format for browsers and web players.' },
  { id: 'prores-hq', name: 'ProRes 422 HQ', group: 'Mastering', ext: 'mov', kind: 'ffmpeg', hasVideo: true, ffEncoder: 'prores_ks', ffVideo: ['-c:v', 'prores_ks', '-profile:v', '3', '-vendor', 'apl0'], ffAudio: ['-c:a', 'pcm_s24le'], ffPixFmt: 'yuv422p10le', description: '10-bit intraframe master for finishing and archiving.' },
  { id: 'prores', name: 'ProRes 422', group: 'Mastering', ext: 'mov', kind: 'ffmpeg', hasVideo: true, ffEncoder: 'prores_ks', ffVideo: ['-c:v', 'prores_ks', '-profile:v', '2', '-vendor', 'apl0'], ffAudio: ['-c:a', 'pcm_s24le'], ffPixFmt: 'yuv422p10le', description: '10-bit intermediate, about two thirds the size of HQ.' },
  { id: 'dnxhr-hq', name: 'DNxHR HQ', group: 'Mastering', ext: 'mov', kind: 'ffmpeg', hasVideo: true, ffEncoder: 'dnxhd', ffVideo: ['-c:v', 'dnxhd', '-profile:v', 'dnxhr_hq'], ffAudio: ['-c:a', 'pcm_s24le'], ffPixFmt: 'yuv422p', description: '8-bit intermediate for Avid and broadcast workflows.' },
  { id: 'ffv1', name: 'FFV1 lossless', group: 'Mastering', ext: 'mkv', kind: 'ffmpeg', hasVideo: true, ffEncoder: 'ffv1', ffVideo: ['-c:v', 'ffv1', '-level', '3', '-g', '1', '-slicecrc', '1'], ffAudio: ['-c:a', 'flac'], ffPixFmt: 'bgr0', ffRgb: true, description: 'Mathematically lossless RGB archive. Very large files.' },
  { id: 'wav', name: 'WAV, 24-bit', group: 'Audio only', ext: 'wav', kind: 'wav', hasVideo: false, description: 'Uncompressed mix for mastering or a DAW.' },
  { id: 'm4a', name: 'AAC (M4A)', group: 'Audio only', ext: 'm4a', kind: 'webcodecs', hasVideo: false, container: 'mp4', audioCodec: 'aac', audioBitrate: 320_000, description: 'Compressed mix for podcasts and review.' },
];

export const presetById = (id: PresetId) => PRESETS.find((p) => p.id === id) ?? PRESETS[0];

/** Why each preset can't be used on this machine (null = usable). */
export async function presetAvailability(): Promise<Record<PresetId, string | null>> {
  const caps = await ffmpeg();
  const out = {} as Record<PresetId, string | null>;
  await Promise.all(
    PRESETS.map(async (p) => {
      let reason: string | null = null;
      if (p.kind === 'ffmpeg') {
        if (!caps.available) reason = 'FFmpeg was not found.';
        else if (p.ffEncoder && !caps.encoders.includes(p.ffEncoder)) reason = `This FFmpeg build has no ${p.ffEncoder} encoder.`;
      } else if (p.kind === 'webcodecs') {
        if (p.videoCodec && !(await canEncodeVideo(p.videoCodec, { width: 1920, height: 1080, bitrate: 8e6 }).catch(() => false))) reason = 'No encoder for this codec on this computer.';
        // AAC falls back to a bundled software encoder, Opus is always present in Chromium.
        if (!reason && p.audioCodec === 'opus' && !(await canEncodeAudio('opus').catch(() => false))) reason = 'No Opus encoder available.';
      }
      out[p.id] = reason;
    }),
  );
  return out;
}

// ─── settings, queue state ───────────────────────────────────────────────

export interface ExportSettings {
  presetId: PresetId;
  seqId: string;
  range: 'all' | 'inout';
  width: number;
  height: number;
  /** Video bitrate in bits per second (WebCodecs presets). */
  bitrate: number;
  hw: 'no-preference' | 'prefer-hardware' | 'prefer-software';
  audio: boolean;
  sampleRate: number;
  channels: number;
  folder: string;
  name: string;
}

export type ExportStatus = 'queued' | 'rendering' | 'verifying' | 'done' | 'failed' | 'cancelled';

export interface Verified {
  durationSec: number;
  size: number;
  summary: string;
  decodedFrames: number;
  fullDecode: boolean;
}

export interface ExportItem {
  id: string;
  settings: ExportSettings;
  preset: Preset;
  seqName: string;
  path: string;
  status: ExportStatus;
  /** Stage shown under the progress bar. */
  stage: string;
  progress: number;
  fps: number;
  eta: number | null;
  queuedAt: number;
  startedAt?: number;
  finishedAt?: number;
  error?: string;
  encoder?: string;
  verified?: Verified;
  snapshot: Project;
  start: Time;
  end: Time;
}

interface ExportState {
  items: ExportItem[];
}

export const useExports = create<ExportState>(() => ({ items: [] }));

function patchItem(id: string, patch: Partial<ExportItem>) {
  useExports.setState((s) => ({ items: s.items.map((it) => (it.id === id ? { ...it, ...patch } : it)) }));
}
const itemById = (id: string) => useExports.getState().items.find((i) => i.id === id);

export const outputPath = (s: ExportSettings, p: Preset) => `${s.folder.replace(/[\\/]+$/, '')}${s.folder.includes('\\') ? '\\' : '/'}${s.name}.${p.ext}`;
const partialPath = (path: string) => path.replace(/(\.[^./\\]+)$/, '.partial$1');

/** Default bitrate for a WebCodecs preset at a given size and rate. */
export function defaultBitrate(p: Preset, width: number, height: number, fps: number): number {
  if (!p.bpp) return 0;
  return Math.round((width * height * fps * p.bpp) / 100_000) * 100_000;
}

export function exportRange(seq: Sequence, range: ExportSettings['range']): { start: Time; end: Time } {
  if (range === 'inout') {
    const start = seq.inPoint ?? 0;
    const end = seq.outPoint ?? sequenceDuration(seq);
    return { start, end };
  }
  return { start: 0, end: sequenceDuration(seq) };
}

// ─── preflight ───────────────────────────────────────────────────────────

export interface Issue {
  level: 'error' | 'warning';
  text: string;
}

/** Media used by the clips of `seq` inside [start, end), following nested sequences. */
function mediaInRange(p: Project, seq: Sequence, start: Time, end: Time, seen = new Set<string>()): { media: Set<string>; clips: number } {
  const media = new Set<string>();
  let clips = 0;
  seen.add(seq.id);
  for (const c of Object.values(seq.clips)) {
    if (!c.enabled || c.start >= end || c.start + c.duration <= start) continue;
    clips++;
    if (c.mediaId) media.add(c.mediaId);
    if (c.sequenceId && !seen.has(c.sequenceId)) {
      const nested = p.sequences[c.sequenceId];
      if (nested) for (const m of mediaInRange(p, nested, 0, sequenceDuration(nested), seen).media) media.add(m);
    }
  }
  return { media, clips };
}

const exportMediaPath = (m: MediaItem) => (!m.decodable && m.optimized ? m.optimized.path : !m.decodable && m.proxy ? m.proxy.path : m.path);

export async function preflight(s: ExportSettings, availability: Record<PresetId, string | null>, p: Project = getProject()): Promise<Issue[]> {
  const issues: Issue[] = [];
  const preset = presetById(s.presetId);
  const seq = p.sequences[s.seqId];
  if (!seq) return [{ level: 'error', text: 'Choose a sequence to export.' }];
  const reason = availability[preset.id];
  if (reason) issues.push({ level: 'error', text: `${preset.name} isn't available. ${reason}` });
  if (s.range === 'inout' && seq.inPoint == null && seq.outPoint == null) issues.push({ level: 'error', text: 'Set In and Out points on the timeline, or export the whole sequence.' });
  const { start, end } = exportRange(seq, s.range);
  if (end <= start) issues.push({ level: 'error', text: 'The export range is empty.' });
  const { media, clips } = mediaInRange(p, seq, start, end);
  if (clips === 0 && end > start) issues.push({ level: 'error', text: 'There are no enabled clips in the export range.' });
  const offline = editor().offline;
  const off = [...media].filter((id) => offline.includes(id)).map((id) => p.media[id]?.name ?? id);
  if (off.length) issues.push({ level: 'error', text: `Offline media: ${listNames(off)}. Relink before exporting.` });
  const converting = [...media].map((id) => p.media[id]).filter((m): m is MediaItem => !!m && !m.decodable && !m.optimized && !m.proxy);
  if (converting.length) issues.push({ level: 'error', text: `Still converting for editing: ${listNames(converting.map((m) => m.name))}. Wait for the conversion to finish.` });
  const viaProxy = [...media].map((id) => p.media[id]).filter((m): m is MediaItem => !!m && !m.decodable && !m.optimized && !!m.proxy);
  if (viaProxy.length) issues.push({ level: 'warning', text: `${listNames(viaProxy.map((m) => m.name))} can only be read from a proxy, so they export at proxy quality.` });
  if (!s.name.trim()) issues.push({ level: 'error', text: 'Enter a file name.' });
  else if (/[<>:"/\\|?*\u0000-\u001f]/.test(s.name)) issues.push({ level: 'error', text: 'The file name contains characters that are not allowed: < > : " / \\ | ? *' });
  if (!s.folder) issues.push({ level: 'error', text: 'Choose an output folder.' });
  if (preset.hasVideo) {
    if (s.width < 16 || s.height < 16 || s.width > 8192 || s.height > 8192) issues.push({ level: 'error', text: 'Frame size must be between 16 and 8192 pixels.' });
    else if ((s.width % 2 || s.height % 2) && !preset.ffRgb) issues.push({ level: 'error', text: 'Width and height must be even numbers for this codec.' });
  }
  if (!preset.hasVideo && !s.audio) issues.push({ level: 'error', text: 'Audio-only presets need audio turned on.' });
  if (s.name && s.folder) {
    const path = outputPath(s, preset);
    if (useExports.getState().items.some((i) => i.path === path && (i.status === 'queued' || i.status === 'rendering' || i.status === 'verifying'))) issues.push({ level: 'error', text: 'Another job in the queue writes to the same file.' });
    else if (await window.veyra.fs.stat(path)) issues.push({ level: 'warning', text: `${s.name}.${preset.ext} already exists and will be replaced.` });
  }
  return issues;
}

const listNames = (names: string[]) => (names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', '));

// ─── queue ───────────────────────────────────────────────────────────────

let seqNo = 0;
let running: string | null = null;
const cancels = new Map<string, () => void>();

export function enqueue(s: ExportSettings, p: Project = getProject()): ExportItem {
  const preset = presetById(s.presetId);
  const seq = p.sequences[s.seqId];
  const { start, end } = exportRange(seq, s.range);
  const item: ExportItem = {
    id: `exp${Date.now().toString(36)}${++seqNo}`,
    settings: { ...s },
    preset,
    seqName: seq.name,
    path: outputPath(s, preset),
    status: 'queued',
    stage: 'Waiting',
    progress: 0,
    fps: 0,
    eta: null,
    queuedAt: Date.now(),
    snapshot: p,
    start,
    end,
  };
  useExports.setState((st) => ({ items: [...st.items, item] }));
  void pump();
  return item;
}

export function cancelExport(id: string) {
  const it = itemById(id);
  if (!it) return;
  if (it.status === 'queued') patchItem(id, { status: 'cancelled', stage: 'Cancelled', finishedAt: Date.now() });
  else cancels.get(id)?.();
}

export function removeExport(id: string) {
  const it = itemById(id);
  if (!it || it.status === 'rendering' || it.status === 'verifying') return;
  useExports.setState((s) => ({ items: s.items.filter((i) => i.id !== id) }));
}

export function clearFinished() {
  useExports.setState((s) => ({ items: s.items.filter((i) => i.status === 'queued' || i.status === 'rendering' || i.status === 'verifying') }));
}

export function retryExport(id: string) {
  const it = itemById(id);
  if (!it || (it.status !== 'failed' && it.status !== 'cancelled')) return;
  patchItem(id, { status: 'queued', stage: 'Waiting', progress: 0, error: undefined, verified: undefined, fps: 0, eta: null });
  void pump();
}

export const isExporting = () => running !== null;

async function pump() {
  if (running) return;
  const next = useExports.getState().items.find((i) => i.status === 'queued');
  if (!next) return;
  running = next.id;
  try {
    await runItem(next);
  } finally {
    running = null;
    cancels.delete(next.id);
  }
  void pump();
}

class Cancelled extends Error {
  constructor() {
    super('Cancelled');
  }
}

async function runItem(item: ExportItem) {
  const { id, preset, settings: s } = item;
  const tmp = partialPath(item.path);
  const jobId = `export:${id}`;
  let cancelled = false;
  const cleanups: (() => Promise<void> | void)[] = [];
  const onCancel: (() => void)[] = [];
  cancels.set(id, () => {
    cancelled = true;
    for (const f of onCancel) f();
  });
  const t0 = Date.now();
  patchItem(id, { status: 'rendering', stage: 'Starting', startedAt: t0, progress: 0 });
  upsertJob({ id: jobId, label: `Export ${s.name}.${preset.ext}`, progress: 0, state: 'running', cancel: () => cancelExport(id) });
  const report = (progress: number, stage: string, fps = 0) => {
    const elapsed = (Date.now() - t0) / 1000;
    const eta = progress > 0.02 ? (elapsed / progress) * (1 - progress) : null;
    patchItem(id, { progress, stage, fps, eta });
    upsertJob({ id: jobId, progress, detail: stage });
  };
  try {
    const seq = item.snapshot.sequences[s.seqId];
    if (!seq) throw new Error('The sequence no longer exists.');
    const fps = seq.settings.frameRate;
    const durationSec = (item.end - item.start) / FLICKS;
    const check = () => {
      if (cancelled) throw new Cancelled();
    };
    await window.veyra.fs.remove(tmp).catch(() => undefined);
    cleanups.push(() => window.veyra.fs.remove(tmp).catch(() => undefined));

    let encoder = '';
    if (preset.kind === 'wav') {
      await writeWav(tmp, item.snapshot, seq, item.start, item.end, s.sampleRate, s.channels, 24, (p) => report(p, 'Mixing audio'), () => cancelled);
      check();
      encoder = 'PCM 24-bit';
    } else if (preset.kind === 'webcodecs') {
      encoder = await runWorker(item, seq, tmp, report, onCancel, () => cancelled);
      check();
    } else {
      encoder = await runFfmpegExport(item, seq, tmp, report, onCancel, cleanups, () => cancelled);
      check();
    }

    patchItem(id, { status: 'verifying', stage: 'Verifying', progress: 1, eta: null, encoder });
    upsertJob({ id: jobId, progress: -1, detail: 'Verifying' });
    const verified = await verify(item, tmp, durationSec, rateToFloat(fps), (p) => patchItem(id, { stage: `Verifying ${Math.round(p * 100)} %` }), onCancel);
    check();
    await window.veyra.fs.rename(tmp, item.path);
    cleanups.length = 0;
    patchItem(id, { status: 'done', stage: 'Verified', verified, finishedAt: Date.now() });
    upsertJob({ id: jobId, progress: 1, state: 'done', detail: 'Verified' });
    toast(`Exported ${s.name}.${preset.ext}`, 'ok', { label: 'Show in folder', run: () => void window.veyra.app.showItemInFolder(item.path) });
  } catch (err) {
    const wasCancel = cancelled || err instanceof Cancelled;
    const message = wasCancel ? 'Cancelled' : ((err as Error).message ?? String(err));
    patchItem(id, { status: wasCancel ? 'cancelled' : 'failed', stage: wasCancel ? 'Cancelled' : 'Failed', error: wasCancel ? undefined : message, finishedAt: Date.now(), eta: null });
    upsertJob({ id: jobId, state: wasCancel ? 'cancelled' : 'error', detail: message });
    if (!wasCancel) toast(`Export failed: ${message.split('\n')[0]}`, 'error');
  } finally {
    for (const c of cleanups) await c();
    setTimeout(() => removeJob(jobId), 4000);
  }
}

// ─── audio ───────────────────────────────────────────────────────────────

const SEGMENT = 30 * FLICKS;
const PREROLL = 2 * FLICKS;

/**
 * Mix [start, end) in 30 s slices. Each slice is rendered with a pre-roll so reverbs,
 * delays and compressors carry over the joins; the pre-roll is then discarded.
 * Sample positions are computed from the range start, so slices never drift.
 */
async function* mixSegments(p: Project, seq: Sequence, start: Time, end: Time, sampleRate: number, channels: number): AsyncGenerator<{ data: Float32Array[]; done: number }> {
  const total = Math.round(((end - start) / FLICKS) * sampleRate);
  for (let s = start; s < end; s += SEGMENT) {
    const e = Math.min(end, s + SEGMENT);
    const pre = Math.min(PREROLL, s);
    const buf = await renderMix(p, seq, s - pre, e, sampleRate, channels, exportMediaPath);
    const a = Math.round(((s - start) / FLICKS) * sampleRate);
    const b = Math.round(((e - start) / FLICKS) * sampleRate);
    const n = b - a;
    const skip = Math.max(0, buf.length - n);
    const data: Float32Array[] = [];
    for (let c = 0; c < channels; c++) {
      const src = buf.getChannelData(Math.min(c, buf.numberOfChannels - 1));
      const out = new Float32Array(n);
      out.set(src.subarray(skip, skip + n));
      data.push(out);
    }
    yield { data, done: b / Math.max(1, total) };
  }
}

function wavHeader(frames: number, sampleRate: number, channels: number, bits: 24 | 32): Uint8Array {
  const bytesPerSample = bits / 8;
  const dataBytes = frames * channels * bytesPerSample;
  const h = new DataView(new ArrayBuffer(44));
  const str = (o: number, s: string) => [...s].forEach((ch, i) => h.setUint8(o + i, ch.charCodeAt(0)));
  str(0, 'RIFF');
  h.setUint32(4, Math.min(0xffffffff, 36 + dataBytes), true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  h.setUint32(16, 16, true);
  h.setUint16(20, bits === 32 ? 3 : 1, true);
  h.setUint16(22, channels, true);
  h.setUint32(24, sampleRate, true);
  h.setUint32(28, sampleRate * channels * bytesPerSample, true);
  h.setUint16(32, channels * bytesPerSample, true);
  h.setUint16(34, bits, true);
  str(36, 'data');
  h.setUint32(40, Math.min(0xffffffff, dataBytes), true);
  return new Uint8Array(h.buffer);
}

function interleave(data: Float32Array[], bits: 24 | 32): Uint8Array {
  const ch = data.length;
  const n = data[0]?.length ?? 0;
  if (bits === 32) {
    const out = new Float32Array(n * ch);
    for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) out[i * ch + c] = data[c][i];
    return new Uint8Array(out.buffer);
  }
  const out = new Uint8Array(n * ch * 3);
  let o = 0;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < ch; c++) {
      const v = Math.max(-1, Math.min(1, data[c][i]));
      const x = Math.round(v < 0 ? v * 0x800000 : v * 0x7fffff);
      out[o++] = x & 0xff;
      out[o++] = (x >> 8) & 0xff;
      out[o++] = (x >> 16) & 0xff;
    }
  }
  return out;
}

async function writeWav(path: string, p: Project, seq: Sequence, start: Time, end: Time, sampleRate: number, channels: number, bits: 24 | 32, onProgress: (p: number) => void, isCancelled: () => boolean) {
  const frames = Math.round(((end - start) / FLICKS) * sampleRate);
  const fh = await window.veyra.fs.openWrite(path);
  try {
    await window.veyra.fs.write(fh, wavHeader(frames, sampleRate, channels, bits), 0);
    let pos = 44;
    for await (const seg of mixSegments(p, seq, start, end, sampleRate, channels)) {
      if (isCancelled()) return;
      const bytes = interleave(seg.data, bits);
      await window.veyra.fs.write(fh, bytes, pos);
      pos += bytes.byteLength;
      onProgress(seg.done);
    }
  } finally {
    await window.veyra.fs.closeWrite(fh);
  }
}

// ─── WebCodecs path ──────────────────────────────────────────────────────

function buildJob(item: ExportItem, seq: Sequence, mode: ExportJob['mode']): ExportJob {
  const { settings: s, preset } = item;
  return {
    project: item.snapshot,
    seqId: seq.id,
    start: item.start,
    end: item.end,
    width: s.width,
    height: s.height,
    fps: seq.settings.frameRate,
    mode,
    container: preset.container ?? 'mp4',
    video: mode === 'webcodecs' && preset.hasVideo && preset.videoCodec ? { codec: preset.videoCodec, bitrate: s.bitrate, hw: s.hw, keyFrameSec: 2 } : null,
    audio: mode === 'webcodecs' && s.audio && preset.audioCodec ? { codec: preset.audioCodec, bitrate: preset.audioBitrate ?? 192_000, sampleRate: s.sampleRate, channels: s.channels } : null,
  };
}

type Report = (progress: number, stage: string, fps?: number) => void;

function startWorker(job: ExportJob, handlers: { data?: (m: Extract<ExportOut, { type: 'data' }>) => Promise<void>; frame?: (m: Extract<ExportOut, { type: 'frame' }>) => Promise<void>; progress: (m: Extract<ExportOut, { type: 'progress' }>) => void; audio?: () => AsyncGenerator<{ data: Float32Array[]; done: number }> }, onCancel: (() => void)[]): Promise<string> {
  const worker = new Worker(new URL('../../engine/export.worker.ts', import.meta.url), { type: 'module', name: 'export' });
  const send = (m: ExportIn, t: Transferable[] = []) => worker.postMessage(m, t);
  const audioIter = handlers.audio?.();
  return new Promise<string>((resolve, reject) => {
    let settled = false;
    const finish = (err: Error | null, encoder = '') => {
      if (settled) return;
      settled = true;
      worker.terminate();
      if (err) reject(err);
      else resolve(encoder);
    };
    onCancel.push(() => send({ type: 'cancel' }));
    worker.onerror = (e) => finish(new Error(e.message || 'The export worker crashed.'));
    worker.onmessage = async (e: MessageEvent<ExportOut>) => {
      const m = e.data;
      try {
        if (m.type === 'data') {
          await handlers.data?.(m);
          send({ type: 'ack', id: m.id });
        } else if (m.type === 'frame') {
          await handlers.frame?.(m);
          send({ type: 'ack', id: m.id });
        } else if (m.type === 'needAudio') {
          const next = audioIter ? await audioIter.next() : { done: true as const, value: undefined };
          if (next.done) send({ type: 'audio', data: null });
          else send({ type: 'audio', data: next.value.data }, next.value.data.map((d) => d.buffer));
        } else if (m.type === 'progress') handlers.progress(m);
        else if (m.type === 'done') finish(null, m.encoder);
        else if (m.type === 'error') finish(new Error(m.message));
      } catch (err) {
        send({ type: 'cancel' });
        finish(err as Error);
      }
    };
    send({ type: 'start', job });
  });
}

async function runWorker(item: ExportItem, seq: Sequence, tmp: string, report: Report, onCancel: (() => void)[], isCancelled: () => boolean): Promise<string> {
  const job = buildJob(item, seq, 'webcodecs');
  const fh = await window.veyra.fs.openWrite(tmp);
  const stage = item.preset.hasVideo ? 'Rendering' : 'Mixing audio';
  try {
    return await startWorker(
      job,
      {
        data: (m) => window.veyra.fs.write(fh, m.data, m.position),
        progress: (m) => report(m.frame / m.total, stage, m.fps),
        audio: job.audio ? () => mixSegments(item.snapshot, seq, item.start, item.end, job.audio!.sampleRate, job.audio!.channels) : undefined,
      },
      onCancel,
    );
  } finally {
    await window.veyra.fs.closeWrite(fh);
    if (isCancelled()) throw new Cancelled();
  }
}

// ─── FFmpeg path (ProRes, DNxHR, x264, FFV1) ─────────────────────────────

async function runFfmpegExport(item: ExportItem, seq: Sequence, tmp: string, report: Report, onCancel: (() => void)[], cleanups: (() => Promise<void> | void)[], isCancelled: () => boolean): Promise<string> {
  const { settings: s, preset } = item;
  const fr = seq.settings.frameRate;
  let wav: string | null = null;
  if (s.audio) {
    wav = `${await window.veyra.fs.cacheDir('temp')}/export-${item.id}.wav`;
    const wavPath = wav;
    cleanups.push(() => window.veyra.fs.remove(wavPath).catch(() => undefined));
    await writeWav(wav, item.snapshot, seq, item.start, item.end, s.sampleRate, s.channels, 32, (p) => report(p * 0.05, 'Mixing audio'), isCancelled);
    if (isCancelled()) throw new Cancelled();
  }
  const vf = preset.ffRgb ? `format=${preset.ffPixFmt}` : `scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=${preset.ffPixFmt}`;
  const color = preset.ffRgb ? [] : ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv'];
  const args = [
    '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${s.width}x${s.height}`, '-framerate', `${fr.num}/${fr.den}`, '-i', 'pipe:0',
    ...(wav ? ['-i', wav] : []),
    '-map', '0:v:0', ...(wav ? ['-map', '1:a:0'] : []),
    '-vf', vf,
    ...(preset.ffVideo ?? []),
    ...color,
    ...(wav ? (preset.ffAudio ?? []) : []),
    tmp,
  ];
  const pipe = await window.veyra.media.pipeStart({ args, output: tmp, durationSec: (item.end - item.start) / FLICKS });
  onCancel.push(() => void window.veyra.media.cancelJob(pipe));
  let failed = false;
  try {
    await startWorker(
      buildJob(item, seq, 'raw'),
      {
        frame: (m) => window.veyra.media.pipeWrite(pipe, m.data),
        progress: (m) => report(0.05 + (m.frame / m.total) * 0.95, 'Rendering', m.fps),
      },
      onCancel,
    );
  } catch (err) {
    failed = true;
    throw err;
  } finally {
    const res = await window.veyra.media.pipeEnd(pipe);
    if (!failed && !isCancelled() && !res.ok) throw new Error(`FFmpeg could not encode the file.\n${res.log}`);
  }
  const caps = await ffmpeg();
  return `${preset.ffEncoder ?? 'ffmpeg'} (FFmpeg ${caps.version ?? ''})`.trim();
}

// ─── verification ────────────────────────────────────────────────────────

function describeStreams(pr: ProbeResult): string {
  return pr.streams
    .filter((st) => st.type === 'video' || st.type === 'audio')
    .map((st) => (st.type === 'video' ? `${st.codec} ${st.width}×${st.height}` : `${st.codec} ${st.channels === 1 ? 'mono' : st.channels === 2 ? 'stereo' : `${st.channels} ch`} ${((st.sampleRate ?? 0) / 1000).toFixed(1)} kHz`))
    .join(', ');
}

async function verify(item: ExportItem, path: string, expectedSec: number, fps: number, onProgress: (p: number) => void, onCancel: (() => void)[]): Promise<Verified> {
  const { settings: s, preset } = item;
  const st = await window.veyra.fs.stat(path);
  if (!st || st.size === 0) throw new Error('The output file is empty.');
  const caps = await ffmpeg();
  const problems: string[] = [];
  const tolerance = Math.max(0.15, 3 / fps);
  let duration = NaN;
  let summary = '';
  let decodedFrames = 0;
  let fullDecode = false;

  if (caps.available) {
    const pr = await window.veyra.media.probe(path);
    summary = describeStreams(pr);
    duration = pr.durationSec;
    const v = pr.streams.find((x) => x.type === 'video');
    const a = pr.streams.find((x) => x.type === 'audio');
    if (preset.hasVideo) {
      if (!v) problems.push('no video stream');
      else if (v.width !== s.width || v.height !== s.height) problems.push(`frame size is ${v.width}×${v.height}, expected ${s.width}×${s.height}`);
    }
    if (s.audio) {
      if (!a) problems.push('no audio stream');
      else {
        if (a.channels !== s.channels) problems.push(`${a.channels} audio channels, expected ${s.channels}`);
        // Opus always runs at 48 kHz internally
        if (a.sampleRate !== s.sampleRate && preset.audioCodec !== 'opus') problems.push(`audio is ${a.sampleRate} Hz, expected ${s.sampleRate} Hz`);
      }
    }
  }

  if (preset.kind === 'webcodecs' || !caps.available) {
    // Decode real frames from the start, middle and end in a fresh decoder.
    const last = Math.max(0, expectedSec - 2 / fps);
    const times = preset.hasVideo ? [0, expectedSec / 2, last] : [];
    const r = await verifyDecode(path, times).catch((err: Error) => {
      problems.push(`could not be decoded (${err.message})`);
      return null;
    });
    if (r) {
      if (Number.isNaN(duration)) duration = r.probe.duration;
      if (!summary) summary = [r.probe.video && `${r.probe.video.codec} ${r.probe.video.width}×${r.probe.video.height}`, r.probe.audio && `${r.probe.audio.codec} ${r.probe.audio.channels} ch`].filter(Boolean).join(', ');
      if (preset.hasVideo && r.decoded < times.length) problems.push(`only ${r.decoded} of ${times.length} test frames decoded`);
      if (s.audio && !r.probe.audio) problems.push('no audio track');
      decodedFrames = r.decoded;
    }
  } else {
    // Pro codecs: WebCodecs can't read them, so FFmpeg decodes the entire file.
    const jobId = `verify:${item.id}`;
    const off = window.veyra.media.onJobProgress((p) => {
      if (p.jobId === jobId && p.progress >= 0) onProgress(p.progress);
    });
    onCancel.push(() => void window.veyra.media.cancelJob(jobId));
    try {
      const r = await window.veyra.media.decodeCheck({ path, durationSec: expectedSec, jobId });
      if (!r.ok) problems.push(`decoding failed: ${r.errors.split('\n')[0] || 'unknown error'}`);
      fullDecode = r.ok;
      if (r.ok && preset.hasVideo) decodedFrames = Math.round(expectedSec * fps);
    } finally {
      off();
    }
  }

  if (Number.isFinite(duration) && Math.abs(duration - expectedSec) > tolerance) problems.push(`duration is ${duration.toFixed(2)} s, expected ${expectedSec.toFixed(2)} s`);
  if (problems.length) throw new Error(`Verification failed: ${problems.join('; ')}.`);
  return { durationSec: Number.isFinite(duration) ? duration : expectedSec, size: st.size, summary, decodedFrames, fullDecode };
}

/** Cancel everything (used on quit). */
export function cancelAllExports() {
  for (const it of useExports.getState().items) if (it.status === 'queued' || it.status === 'rendering' || it.status === 'verifying') cancelExport(it.id);
}
