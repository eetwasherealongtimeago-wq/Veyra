/**
 * Media import: fingerprint, probe (FFprobe for metadata, mediabunny for whether
 * WebCodecs can decode it), then queue an optimized transcode for formats the
 * GPU decoder can't play (ProRes, DNx, MPEG-2, 10-bit H.264…).
 */
import type { Draft } from 'immer';
import type { MediaAudioTrack, MediaItem, Project } from '@core/model';
import { rateFromFloat, secondsToTime, type Rational } from '@core/time';
import { uid } from '@core/ids';
import { createBin } from '@core/factory';
import type { FfmpegCapabilities, ProbeResult } from '@shared/ipc';
import { mbProbe, computePeaks, type MbProbe, type Peaks } from '@engine/analysis';
import { clipAudioKey, copyAt, decodableAudioStreams, mainAudioStream } from '@core/audiostreams';
import { act, store } from '../state/project';
import { toast, upsertJob, removeJob } from '../state/editor';
import { transcode } from './jobs';

export const VIDEO_EXT = ['mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi', 'mxf', 'mts', 'm2ts', 'ts', 'mpg', 'mpeg', 'wmv', 'flv', '3gp', 'ogv', 'dv', 'y4m'];
export const AUDIO_EXT = ['wav', 'aif', 'aiff', 'mp3', 'm4a', 'aac', 'flac', 'ogg', 'oga', 'opus', 'wma', 'caf', 'ac3'];
export const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'tif', 'tiff', 'exr', 'dpx', 'tga', 'psd', 'heic', 'svg', 'veyraphoto'];
/** Formats Chromium decodes itself; a .veyraphoto file is served as its flattened PNG. */
const BROWSER_IMAGES = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'svg', 'veyraphoto']);
export const MEDIA_FILTERS = [
  { name: 'Media', extensions: [...VIDEO_EXT, ...AUDIO_EXT, ...IMAGE_EXT] },
  { name: 'Video', extensions: VIDEO_EXT },
  { name: 'Audio', extensions: AUDIO_EXT },
  { name: 'Images', extensions: IMAGE_EXT },
  { name: 'All files', extensions: ['*'] },
];

export const ext = (p: string) => (/\.([^./\\]+)$/.exec(p)?.[1] ?? '').toLowerCase();
/** ffprobe codec ids as people know them ("pcm_s24le" → "PCM 24-bit"). */
export function codecLabel(codec: string | undefined): string {
  if (!codec) return '';
  const known: Record<string, string> = { h264: 'H.264', hevc: 'HEVC', prores: 'ProRes', dnxhd: 'DNxHD/HR', vp8: 'VP8', vp9: 'VP9', av1: 'AV1', mpeg2video: 'MPEG-2', mpeg4: 'MPEG-4', mjpeg: 'Motion JPEG', png: 'PNG', tiff: 'TIFF', exr: 'OpenEXR', dpx: 'DPX', gif: 'GIF', webp: 'WebP', aac: 'AAC', mp3: 'MP3', opus: 'Opus', vorbis: 'Vorbis', flac: 'FLAC', alac: 'ALAC', ac3: 'AC-3', eac3: 'E-AC-3' };
  if (known[codec]) return known[codec];
  const pcm = /^pcm_([suf])(\d+)/.exec(codec);
  if (pcm) return `PCM ${pcm[2]}-bit${pcm[1] === 'f' ? ' float' : ''}`;
  return codec.toUpperCase();
}

export const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;
export const dirName = (p: string) => p.replace(/[\\/][^\\/]*$/, '');

let caps: Promise<FfmpegCapabilities> | null = null;
export function ffmpeg(): Promise<FfmpegCapabilities> {
  return (caps ??= window.veyra.media.ffmpeg().catch(() => ({ available: false, path: null, version: null, encoders: [], hwaccels: [] })));
}

function exactRate(fr: [number, number] | undefined, fallback: number): Rational {
  if (fr && fr[0] > 0 && fr[1] > 0) {
    const f = fr[0] / fr[1];
    // NTSC & integer rates come through exactly; odd timebases get snapped.
    const snapped = rateFromFloat(f);
    if (Math.abs(snapped.num / snapped.den - f) < 0.002) return snapped;
    return rateFromFloat(Math.round(f * 1000) / 1000);
  }
  return rateFromFloat(fallback || 30);
}

export interface ProbeInfo {
  kind: MediaItem['kind'];
  duration: number;
  container: string;
  video?: MediaItem['video'];
  audio?: MediaItem['audio'];
  decodable: boolean;
  timecode?: string;
  reason?: string;
}

/** Work out what a file is and whether we can play it directly. */
export async function inspect(path: string): Promise<ProbeInfo> {
  const e = ext(path);
  const ff = await ffmpeg();
  let pr: ProbeResult | null = null;
  if (ff.available) pr = await window.veyra.media.probe(path).catch(() => null);
  let mb: MbProbe | null = null;
  if (!IMAGE_EXT.includes(e)) mb = await mbProbe(path).catch(() => null);

  const vs = pr?.streams.find((s) => s.type === 'video' && !(s.codec === 'mjpeg' && (pr?.streams.length ?? 0) > 1 && (s.durationSec ?? 0) < 0.1));
  const audioStreams = pr?.streams.filter((s) => s.type === 'audio') ?? [];
  const isImage = IMAGE_EXT.includes(e) || (!!vs && !audioStreams.length && (pr?.durationSec ?? 0) < 0.05 && !mb?.video);
  if (isImage) {
    const browser = BROWSER_IMAGES.has(e);
    let w = vs?.width ?? 0;
    let h = vs?.height ?? 0;
    if (!w && browser) {
      try {
        const blob = await fetch(window.veyra.fs.mediaUrl(path)).then((r) => r.blob());
        const bmp = await createImageBitmap(blob);
        w = bmp.width;
        h = bmp.height;
        bmp.close();
      } catch {
        /* reported below */
      }
    }
    if (!w) throw new Error('Not a readable image');
    return {
      kind: 'image',
      duration: 0,
      container: e,
      decodable: browser,
      video: { width: w, height: h, frameRate: rateFromFloat(25), codec: vs?.codec ?? e, pixelAspect: 1, rotation: 0, hasAlpha: ['png', 'webp', 'gif', 'tif', 'tiff', 'tga', 'psd', 'exr', 'avif', 'svg', 'veyraphoto'].includes(e), bitDepth: vs?.bitDepth ?? 8 },
      reason: browser ? undefined : `${e.toUpperCase()} images are converted for playback`,
    };
  }
  if (!pr && !mb) throw new Error(ff.available ? 'Unrecognized or damaged file' : 'Unsupported file (FFmpeg not found for this format)');

  const durationSec = Math.max(pr?.durationSec ?? 0, mb?.duration ?? 0);
  const info: ProbeInfo = { kind: 'audio', duration: secondsToTime(durationSec), container: pr?.format ?? mb?.container ?? e, decodable: true, timecode: pr?.timecode };
  if (vs || mb?.video) {
    info.kind = 'video';
    const rot = (((vs?.rotation ?? mb?.video?.rotation ?? 0) % 360) + 360) % 360;
    const vfr = !!vs?.vfr;
    info.video = {
      width: vs?.width ?? mb!.video!.width,
      height: vs?.height ?? mb!.video!.height,
      frameRate: exactRate(vs?.frameRate, mb?.video?.fps ?? 30),
      codec: vs?.codec ?? mb?.video?.codec ?? 'unknown',
      pixelAspect: 1,
      rotation: rot,
      hasAlpha: /yuva|rgba|argb|bgra|abgr|gbrap|ya/.test(vs?.pixelFormat ?? '') || !!mb?.video?.hasAlpha,
      bitDepth: vs?.bitDepth ?? 8,
      colorPrimaries: vs?.colorPrimaries,
      colorTransfer: vs?.colorTransfer,
      colorSpace: vs?.colorSpace,
      vfr,
    };
    if (!mb?.video?.canDecode) {
      info.decodable = false;
      info.reason = `${(vs?.codec ?? 'This codec').toUpperCase()}${vs?.bitDepth && vs.bitDepth > 8 ? ` ${vs.bitDepth}-bit` : ''} can't be decoded by the GPU decoder`;
    }
  }
  if (audioStreams.length || mb?.audio) {
    // per-stream details; FFmpeg's view when present, otherwise the demuxer's
    const tracks: MediaAudioTrack[] = audioStreams.length
      ? audioStreams.map((s) => ({ codec: s.codec, channels: s.channels ?? 2, ...(s.isDefault ? { default: true } : {}), ...(s.language && s.language !== 'und' ? { language: s.language } : {}) }))
      : (mb?.audioTracks ?? []).map((t) => ({ codec: t.codec ?? 'unknown', channels: t.channels, ...(t.default ? { default: true } : {}) }));
    const main = mainAudioStream(tracks);
    const a = audioStreams[main];
    const mbMain = mb?.audioTracks?.[main] ?? mb?.audio;
    info.audio = {
      sampleRate: a?.sampleRate ?? mb?.audio?.sampleRate ?? 48000,
      channels: a?.channels ?? mbMain?.channels ?? 2,
      codec: a?.codec ?? mbMain?.codec ?? 'unknown',
      streams: Math.max(1, audioStreams.length, mb?.audioTracks?.length ?? 0),
      ...(tracks.length > 1 ? { tracks } : {}),
    };
    // only the main stream has to decode; alternates are left out (see core/audiostreams)
    if (mbMain && !mbMain.canDecode) {
      info.decodable = false;
      info.reason ??= `${info.audio.codec.toUpperCase()} audio needs conversion`;
    }
    if (!mb?.audio && !info.video) {
      info.decodable = false;
      info.reason = `${info.audio.codec.toUpperCase()} audio needs conversion`;
    }
  }
  if (!info.video && !info.audio) throw new Error('No video or audio streams found');
  return info;
}

/** Recursively expand folders. Returns [file, relative folder path] pairs. */
async function expand(paths: string[]): Promise<{ path: string; folder: string[] }[]> {
  const out: { path: string; folder: string[] }[] = [];
  const known = new Set([...VIDEO_EXT, ...AUDIO_EXT, ...IMAGE_EXT]);
  const walk = async (p: string, folder: string[], depth: number) => {
    const st = await window.veyra.fs.stat(p);
    if (!st) return;
    if (st.isDirectory) {
      if (depth > 6) return;
      const entries = await window.veyra.fs.list(p);
      for (const en of entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
        if (en.name.startsWith('.')) continue;
        await walk(en.path, [...folder, baseName(p)], depth + 1);
      }
    } else if (depth === 0 || known.has(ext(p))) out.push({ path: p, folder });
  };
  for (const p of paths) await walk(p, [], 0);
  return out;
}

async function cacheFile(kind: 'proxies' | 'peaks', fingerprint: string, suffix: string) {
  const dir = await window.veyra.fs.cacheDir(kind);
  return `${dir}/${fingerprint}${suffix}`;
}

/** Import files/folders into a bin. Returns new media ids. */
export async function importMedia(paths: string[], binId?: string): Promise<string[]> {
  const files = await expand(paths);
  if (!files.length) return [];
  const jobId = `import-${Date.now()}`;
  if (files.length > 1) upsertJob({ id: jobId, label: `Importing ${files.length} files`, progress: 0 });
  const items: { item: MediaItem; folder: string[] }[] = [];
  const failures: string[] = [];
  const existing = new Map(Object.values(store.state.media).map((m) => [m.path, m]));
  let skipped = 0;
  for (let i = 0; i < files.length; i++) {
    const { path, folder } = files[i];
    if (existing.has(path)) {
      skipped++;
      continue;
    }
    try {
      const [st, fp, info] = await Promise.all([window.veyra.fs.stat(path), window.veyra.fs.fingerprint(path), inspect(path)]);
      const item: MediaItem = {
        id: uid('m'),
        name: baseName(path).replace(/\.[^.]+$/, ''),
        binId: binId ?? store.state.rootBinId,
        kind: info.kind,
        path,
        fingerprint: fp,
        size: st?.size ?? 0,
        mtimeMs: st?.mtimeMs ?? 0,
        duration: info.duration,
        video: info.video,
        audio: info.audio,
        decodable: info.decodable,
        container: info.container,
        timecodeStart: info.timecode,
        label: 'none',
        rating: 0,
        tags: [],
        notes: '',
        markers: [],
        importedAt: Date.now(),
      };
      items.push({ item, folder });
    } catch (e) {
      failures.push(`${baseName(path)}: ${(e as Error).message}`);
    }
    if (files.length > 1) upsertJob({ id: jobId, progress: (i + 1) / files.length });
  }
  removeJob(jobId);
  if (items.length) {
    act(items.length === 1 ? `Import ${items[0].item.name}` : `Import ${items.length} items`, (p) => {
      const binFor = (folder: string[]): string => {
        let parent = binId ?? p.rootBinId;
        for (const name of folder.slice(files.length === 1 ? folder.length : 0)) {
          const found = Object.values(p.bins).find((b) => b.parentId === parent && b.name === name);
          if (found) parent = found.id;
          else {
            const b = createBin(name, parent);
            p.bins[b.id] = b;
            parent = b.id;
          }
        }
        return parent;
      };
      for (const { item, folder } of items) {
        item.binId = folder.length ? binFor(folder) : (binId ?? p.rootBinId);
        p.media[item.id] = item as Draft<MediaItem>;
      }
    });
    for (const { item } of items) if (!item.decodable) void ensurePlayable(item.id);
  }
  if (failures.length) toast(failures.length === 1 ? `Couldn't import ${failures[0]}` : `Couldn't import ${failures.length} files. First: ${failures[0]}`, 'error');
  else if (skipped && !items.length) toast(skipped === 1 ? 'That file is already in the project' : `${skipped} files are already in the project`, 'info');
  return items.map((x) => x.item.id);
}

const inflight = new Map<string, Promise<void>>();

/** Create optimized media for an item the GPU decoder can't play. */
/**
 * A still whose file changed on disk (a photo document saved again, an image edited elsewhere):
 * read its size and fingerprint again and drop what was cached of the old picture, so viewers,
 * thumbnails and exports show the new one. Returns whether anything changed.
 */
export async function refreshStill(mediaId: string): Promise<boolean> {
  const m = store.state.media[mediaId];
  if (!m || m.kind !== 'image') return false;
  const st = await window.veyra.fs.stat(m.path);
  if (!st || st.isDirectory) return false;
  const [fp, info] = await Promise.all([window.veyra.fs.fingerprint(m.path), inspect(m.path).catch(() => null)]);
  if (!info || info.kind !== 'image') return false;
  const changed = fp !== m.fingerprint || st.size !== m.size || info.video?.width !== m.video?.width || info.video?.height !== m.video?.height;
  // Only touched, not changed: nothing to save or redraw.
  if (!changed) return false;
  act(
    'Refresh media',
    (p) => {
      const d = p.media[mediaId];
      if (!d) return;
      d.fingerprint = fp;
      d.size = st.size;
      d.mtimeMs = st.mtimeMs;
      d.video = info.video;
      d.decodable = info.decodable;
      delete d.optimized;
    },
    { history: false },
  );
  const [{ forgetThumbs }, { viewerEngine }] = await Promise.all([import('../panels/timeline/cache'), import('../panels/Viewer')]);
  forgetThumbs(m.path);
  if (m.optimized) forgetThumbs(m.optimized.path);
  for (const id of ['program', 'source'] as const) viewerEngine(id)?.resetMedia(m.path);
  if (!info.decodable) void ensurePlayable(mediaId);
  return true;
}

/** Refresh every still at `path` (see refreshStill). */
export async function refreshStillsAt(path: string): Promise<number> {
  let n = 0;
  for (const m of Object.values(store.state.media)) if (m.path === path && (await refreshStill(m.id))) n++;
  return n;
}

export function ensurePlayable(mediaId: string): Promise<void> {
  const cur = inflight.get(mediaId);
  if (cur) return cur;
  const run = (async () => {
    const m = store.state.media[mediaId];
    if (!m || m.decodable || m.optimized) return;
    const ff = await ffmpeg();
    if (!ff.available) {
      toast(`${m.name} needs FFmpeg to play. It ships with Veyra builds; set VEYRA_FFMPEG for development.`, 'warn');
      return;
    }
    const still = m.kind === 'image';
    // leave out audio streams FFmpeg can't decode (iPhone spatial audio), or the whole conversion fails
    const audio = m.kind === 'audio' ? (m.audio?.tracks ? [mainAudioStream(m.audio.tracks)] : undefined) : decodableAudioStreams(m.audio);
    const tag = audio ? `.a${audio.join('-')}` : '';
    const out = await cacheFile('proxies', m.fingerprint, still ? '.png' : m.kind === 'audio' ? `${tag}.wav` : `${tag}${codedTag(m)}.opt.mp4`);
    if (await window.veyra.fs.stat(out)) {
      setOptimized(mediaId, out, audio);
      return;
    }
    try {
      await transcode({ input: m.path, output: out, preset: still ? 'still' : m.kind === 'audio' ? 'audio-wav' : 'optimized', audio }, `Optimizing ${m.name}`);
      setOptimized(mediaId, out, audio);
    } catch (e) {
      if ((e as Error).message !== 'Cancelled') toast(`Couldn't convert ${m.name} for playback`, 'error');
    }
  })().finally(() => inflight.delete(mediaId));
  inflight.set(mediaId, run);
  return run;
}

function setOptimized(mediaId: string, path: string, audioMap?: number[]) {
  const m = store.state.media[mediaId];
  if (!m) return;
  act(
    'Optimized media ready',
    (p) => {
      const d = p.media[mediaId];
      if (d) d.optimized = { path, width: m.video?.width ?? 0, height: m.video?.height ?? 0, createdAt: Date.now(), ...(audioMap ? { audioMap } : {}) };
    },
    { history: false },
  );
}

/**
 * Copies of a rotated clip made before 0.3.0 were turned upright by FFmpeg; current ones keep
 * the stored orientation, so they get a different cache name and an old one is never reused.
 */
function codedTag(m: MediaItem): string {
  return m.video?.rotation ? '.coded' : '';
}

/**
 * Generate a lightweight proxy for smooth playback of heavy media. Rebuilding writes a new
 * file: the current one may be open for playback, and other projects can share it.
 */
export async function createProxy(mediaId: string): Promise<void> {
  const m = store.state.media[mediaId];
  if (!m || m.kind !== 'video') return;
  const rebuild = !!m.proxy;
  const audio = decodableAudioStreams(m.audio);
  const out = await cacheFile('proxies', m.fingerprint, `${codedTag(m)}${rebuild ? `.${Date.now().toString(36)}` : ''}.proxy.mp4`);
  try {
    if (rebuild || !(await window.veyra.fs.stat(out))) await transcode({ input: m.path, output: out, preset: 'proxy', audio }, `Proxy for ${m.name}`);
    const w = Math.min(1280, m.video?.width ?? 1280);
    act(
      'Proxy ready',
      (p) => {
        const d = p.media[mediaId];
        if (d) d.proxy = { path: out, width: w, height: Math.round(((m.video?.height ?? 720) * w) / (m.video?.width ?? 1280)), createdAt: Date.now(), ...(audio ? { audioMap: audio } : {}) };
      },
      { history: false },
    );
  } catch (e) {
    if ((e as Error).message !== 'Cancelled') toast(`Couldn't create a proxy for ${m.name}`, 'error');
  }
}

/** Path used for decoding audio/peaks (original if decodable). */
export function playablePath(m: MediaItem): string {
  if (!m.decodable && m.optimized) return m.optimized.path;
  return m.path;
}

const peaksMem = new Map<string, Promise<Peaks | null>>();
/** Waveform peaks, cached in memory and on disk by fingerprint. */
export function peaksFor(m: MediaItem, stream = 0): Promise<Peaks | null> {
  const key = `${m.fingerprint}:${m.audio ? 'a' : ''}:${stream}`;
  let pr = peaksMem.get(key);
  if (pr) return pr;
  pr = (async () => {
    if (!m.audio) return null;
    if (!m.decodable && !m.optimized) return null;
    const path = playablePath(m);
    const source = clipAudioKey(m, stream, path, copyAt(m, path));
    if (source === null) return null;
    // stream 0 keeps the cache name older versions wrote
    const file = await cacheFile('peaks', m.fingerprint, stream ? `.s${stream}.peaks` : '.peaks');
    try {
      const st = await window.veyra.fs.stat(file);
      if (st && st.size > 8) {
        const buf = await window.veyra.fs.readBinary(file);
        const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
        const bins = dv.getFloat32(0, true);
        const data = new Float32Array(buf.slice(4).buffer);
        return { binsPerSec: bins, data };
      }
    } catch {
      /* recompute */
    }
    const pk = await computePeaks(source, 200).catch(() => null);
    if (pk) {
      const out = new Uint8Array(4 + pk.data.byteLength);
      new DataView(out.buffer).setFloat32(0, pk.binsPerSec, true);
      out.set(new Uint8Array(pk.data.buffer, pk.data.byteOffset, pk.data.byteLength), 4);
      void window.veyra.fs.writeBinary(file, out).catch(() => {});
    }
    return pk;
  })();
  peaksMem.set(key, pr);
  pr.then((v) => {
    if (!v) peaksMem.delete(key);
  });
  return pr;
}

/** How many clips use a media item, on the timeline or in their composition. */
export function mediaUsage(p: Project, mediaId: string): number {
  let n = 0;
  for (const s of Object.values(p.sequences))
    for (const c of Object.values(s.clips)) if (c.mediaId === mediaId || Object.values(c.video?.comp?.nodes ?? {}).some((x) => x.type === 'media' && x.params.media?.value === mediaId)) n++;
  return n;
}
