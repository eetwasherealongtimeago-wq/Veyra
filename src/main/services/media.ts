import { app, ipcMain, BrowserWindow } from 'electron';
import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, promises as fsp } from 'node:fs';
import { join, dirname } from 'node:path';
import { promisify } from 'node:util';
import type { FfmpegCapabilities, JobProgress, ProbeResult, ProbeStream } from '@shared/ipc';
import { log } from '../log';

const execFileP = promisify(execFile);
const exe = process.platform === 'win32' ? '.exe' : '';

function candidates(name: 'ffmpeg' | 'ffprobe'): string[] {
  const list: string[] = [];
  const env = process.env[name === 'ffmpeg' ? 'VEYRA_FFMPEG' : 'VEYRA_FFPROBE'];
  if (env) list.push(env);
  if (app.isPackaged) list.push(join(process.resourcesPath, 'bin', name + exe));
  list.push(join(app.getAppPath(), 'resources', 'bin', `${process.platform}-${process.arch}`, name + exe));
  list.push(join(app.getAppPath(), 'resources', 'bin', name + exe));
  if (process.platform === 'darwin') list.push(`/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`);
  if (process.platform === 'linux') list.push(`/usr/bin/${name}`, `/usr/local/bin/${name}`);
  if (process.platform === 'win32') list.push(join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'WinGet', 'Links', name + exe));
  return list;
}

const resolved: Partial<Record<'ffmpeg' | 'ffprobe', string | null>> = {};
export function binPath(name: 'ffmpeg' | 'ffprobe'): string | null {
  if (name in resolved) return resolved[name] ?? null;
  const found = candidates(name).find((p) => p && existsSync(p)) ?? null;
  resolved[name] = found;
  return found;
}

let caps: FfmpegCapabilities | null = null;
export async function ffmpegCaps(): Promise<FfmpegCapabilities> {
  if (caps) return caps;
  const path = binPath('ffmpeg');
  if (!path) return (caps = { available: false, path: null, version: null, encoders: [], hwaccels: [] });
  try {
    const [v, enc, hw] = await Promise.all([
      execFileP(path, ['-hide_banner', '-version']),
      execFileP(path, ['-hide_banner', '-encoders'], { maxBuffer: 4 << 20 }),
      execFileP(path, ['-hide_banner', '-hwaccels']),
    ]);
    const version = /ffmpeg version (\S+)/.exec(v.stdout)?.[1] ?? 'unknown';
    const encoders = enc.stdout
      .split('\n')
      .map((l) => /^\s[VAS][\w.]{5}\s+(\S+)/.exec(l)?.[1])
      .filter((x): x is string => !!x);
    const hwaccels = hw.stdout.split('\n').slice(1).map((s) => s.trim()).filter(Boolean);
    caps = { available: true, path, version, encoders, hwaccels };
  } catch (err) {
    log('warn', 'ffmpeg capability probe failed', err);
    caps = { available: false, path, version: null, encoders: [], hwaccels: [] };
  }
  return caps;
}

function parseRate(s?: string): [number, number] | undefined {
  if (!s || s === '0/0') return undefined;
  const [n, d] = s.split('/').map(Number);
  if (!n || !d) return undefined;
  return [n, d];
}

export async function probe(path: string): Promise<ProbeResult> {
  const ffprobe = binPath('ffprobe');
  if (!ffprobe) throw new Error('ffprobe not available');
  const { stdout } = await execFileP(ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path], { maxBuffer: 16 << 20 });
  const j = JSON.parse(stdout) as { format: Record<string, any>; streams: Record<string, any>[] };
  const f = j.format ?? {};
  const streams: ProbeStream[] = (j.streams ?? []).map((s) => {
    const type = (['video', 'audio', 'subtitle'].includes(s.codec_type) ? s.codec_type : 'data') as ProbeStream['type'];
    // Clockwise degrees to turn the coded picture upright, as the renderer applies them. The old
    // rotate tag is clockwise; a display matrix's rotation is counterclockwise, so it's negated.
    const matrix = s.side_data_list?.find((x: any) => x.rotation !== undefined)?.rotation;
    const rotation = s.tags?.rotate !== undefined ? Number(s.tags.rotate) : matrix !== undefined ? -Number(matrix) : 0;
    const r = parseRate(s.r_frame_rate);
    const avg = parseRate(s.avg_frame_rate);
    return {
      index: s.index,
      type,
      codec: s.codec_name ?? 'unknown',
      profile: s.profile,
      width: s.width,
      height: s.height,
      // Prefer the average rate (closer to the real cadence for VFR media)
      frameRate: avg ?? r,
      pixelFormat: s.pix_fmt,
      colorSpace: s.color_space,
      colorTransfer: s.color_transfer,
      colorPrimaries: s.color_primaries,
      bitDepth: s.bits_per_raw_sample ? Number(s.bits_per_raw_sample) : /10le|10be|p010/.test(s.pix_fmt ?? '') ? 10 : /12le|12be/.test(s.pix_fmt ?? '') ? 12 : 8,
      rotation: Number.isFinite(rotation) ? rotation : 0,
      sampleRate: s.sample_rate ? Number(s.sample_rate) : undefined,
      channels: s.channels,
      channelLayout: s.channel_layout,
      durationSec: s.duration ? Number(s.duration) : undefined,
      bitRate: s.bit_rate ? Number(s.bit_rate) : undefined,
      language: s.tags?.language,
      ...(s.disposition?.default ? { isDefault: true } : {}),
      // VFR heuristic: nominal and average rates disagree by >1 %
      ...(r && avg && Math.abs(r[0] / r[1] - avg[0] / avg[1]) / (r[0] / r[1]) > 0.01 ? { vfr: true } : {}),
      ...(s.disposition?.attached_pic ? { attachedPic: true } : {}),
    } as ProbeStream;
  });
  return {
    path,
    format: f.format_name ?? 'unknown',
    durationSec: Number(f.duration ?? 0),
    size: Number(f.size ?? 0),
    bitRate: f.bit_rate ? Number(f.bit_rate) : undefined,
    startTimeSec: f.start_time ? Number(f.start_time) : undefined,
    creationTime: f.tags?.creation_time,
    timecode: f.tags?.timecode ?? j.streams?.find((s) => s.tags?.timecode)?.tags?.timecode,
    streams,
  };
}

// ─── Jobs ──────────────────────────────────────────────────────────────────

interface Job {
  id: string;
  proc: ChildProcessWithoutNullStreams;
  log: string;
  output: string;
  cancelled?: boolean;
}
const jobs = new Map<string, Job>();
let jobCounter = 0;

function broadcast(p: JobProgress) {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send('media:jobProgress', p);
}

type PresetOpts = { input: string; output: string; startSec?: number; durationSec?: number; audio?: number[] };

/** `-map` arguments for the audio streams to keep: the listed ones, or all. */
function mapAudio(audio: number[] | undefined): string[] {
  if (!audio) return ['-map', '0:a?'];
  return audio.filter((i) => Number.isInteger(i) && i >= 0).flatMap((i) => ['-map', `0:a:${i}`]);
}

/** The one audio stream a single-stream preset reads. */
function firstAudio(audio: number[] | undefined): string {
  const i = audio?.[0];
  return `0:a:${Number.isInteger(i) && i! >= 0 ? i : 0}`;
}

const PRESETS: Record<string, (o: PresetOpts) => string[]> = {
  // Lightweight edit proxy: half-res-ish H.264, short GOP for responsive scrubbing. Both this and
  // the optimized copy keep the source's coded orientation and rotation tag (-noautorotate): the
  // renderer applies the original's rotation, so a rotated copy would be turned twice.
  proxy: ({ input, output, audio }) => [
    '-noautorotate', '-i', input, '-map', '0:v:0', ...mapAudio(audio), '-vf', "scale='min(1280,iw)':-2:flags=bicubic,format=yuv420p",
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-g', '12', '-bf', '0',
    '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', output,
  ],
  // Full-resolution, near-lossless H.264 for codecs the GPU decoder can't read (ProRes, DNx, MPEG-2…).
  optimized: ({ input, output, audio }) => [
    '-noautorotate', '-i', input, '-map', '0:v:0', ...mapAudio(audio), '-vf', 'format=yuv420p',
    '-c:v', 'libx264', '-preset', 'fast', '-crf', '14', '-g', '15', '-bf', '0',
    '-c:a', 'aac', '-b:a', '320k', '-movflags', '+faststart', output,
  ],
  'audio-wav': ({ input, output, audio }) => ['-i', input, '-map', firstAudio(audio), '-c:a', 'pcm_f32le', '-ar', '48000', output],
  // Speech recognition input: 16 kHz mono float samples, no header.
  speech: ({ input, output, audio }) => ['-i', input, '-map', firstAudio(audio), '-ac', '1', '-ar', '16000', '-f', 'f32le', output],
  still: ({ input, output, startSec }) => ['-ss', String(startSec ?? 0), '-i', input, '-frames:v', '1', output],
};

function runFfmpeg(args: string[], output: string, durationSec: number | null, jobId: string): Job {
  const ffmpeg = binPath('ffmpeg');
  if (!ffmpeg) throw new Error('FFmpeg is not available. Reinstall Veyra or set VEYRA_FFMPEG.');
  const proc = spawn(ffmpeg, ['-hide_banner', '-nostdin', '-y', '-progress', 'pipe:2', '-stats_period', '0.25', ...args], { windowsHide: true }) as unknown as ChildProcessWithoutNullStreams;
  const job: Job = { id: jobId, proc, log: '', output };
  jobs.set(jobId, job);
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (chunk: string) => {
    job.log = (job.log + chunk).slice(-20000);
    const m = /out_time_us=(\d+)/g;
    let last: RegExpExecArray | null = null;
    let x: RegExpExecArray | null;
    while ((x = m.exec(chunk))) last = x;
    if (last && durationSec) broadcast({ jobId, progress: Math.min(0.999, Number(last[1]) / 1e6 / durationSec) });
  });
  return job;
}

export function registerMediaIpc(): void {
  ipcMain.handle('media:probe', (_e, path: string) => probe(path));
  ipcMain.handle('media:ffmpeg', () => ffmpegCaps());
  ipcMain.handle('media:transcode', async (_e, opts: PresetOpts & { preset: string }) => {
    const preset = PRESETS[opts.preset];
    if (!preset) throw new Error(`Unknown preset ${opts.preset}`);
    await fsp.mkdir(dirname(opts.output), { recursive: true });
    const jobId = `job${++jobCounter}`;
    const tmp = opts.output.replace(/(\.[^.]+)$/, '.partial$1');
    let duration: number | null = opts.durationSec ?? null;
    if (!duration) duration = await probe(opts.input).then((p) => p.durationSec).catch(() => null);
    const job = runFfmpeg(preset({ ...opts, output: tmp }), opts.output, duration, jobId);
    job.proc.on('close', async (code) => {
      jobs.delete(jobId);
      if (code === 0 && !job.cancelled) {
        try {
          await fsp.rename(tmp, opts.output);
          broadcast({ jobId, progress: 1, done: true, outputPath: opts.output });
        } catch (err) {
          broadcast({ jobId, progress: 1, done: true, error: String(err) });
        }
      } else {
        await fsp.rm(tmp, { force: true });
        broadcast({ jobId, progress: 0, done: true, error: job.cancelled ? 'Cancelled' : lastLines(job.log) });
      }
    });
    return jobId;
  });
  ipcMain.handle('media:cancelJob', (_e, jobId: string) => {
    const job = jobs.get(jobId);
    if (job) {
      job.cancelled = true;
      job.proc.kill('SIGKILL');
    }
  });

  // Raw-frame pipe for pro-codec export (ProRes/DNxHR/etc).
  ipcMain.handle('media:pipeStart', async (_e, opts: { args: string[]; output: string; durationSec: number }) => {
    await fsp.mkdir(dirname(opts.output), { recursive: true });
    const jobId = `pipe${++jobCounter}`;
    const job = runFfmpeg(opts.args, opts.output, opts.durationSec, jobId);
    job.proc.stdin.on('error', () => undefined);
    return jobId;
  });
  ipcMain.handle('media:pipeWrite', async (_e, jobId: string, data: Uint8Array) => {
    const job = jobs.get(jobId);
    if (!job) throw new Error('Export pipe closed: ' + lastLines(''));
    if (job.proc.exitCode !== null) throw new Error('FFmpeg exited early:\n' + lastLines(job.log));
    await new Promise<void>((resolve, reject) => {
      const ok = job.proc.stdin.write(Buffer.from(data.buffer, data.byteOffset, data.byteLength), (err) => (err ? reject(err) : undefined));
      if (ok) resolve();
      else job.proc.stdin.once('drain', () => resolve());
    });
  });
  // Full decode of a finished export; any decoder error fails verification.
  ipcMain.handle('media:decodeCheck', async (_e, opts: { path: string; durationSec: number; jobId: string }) => {
    const job = runFfmpeg(['-v', 'error', '-i', opts.path, '-map', '0:v?', '-map', '0:a?', '-f', 'null', '-'], opts.path, opts.durationSec, opts.jobId);
    job.proc.stdin.end();
    const code: number = await new Promise((resolve) => job.proc.on('close', (c) => resolve(c ?? -1)));
    jobs.delete(opts.jobId);
    const errors = lastLines(job.log, 8);
    return { ok: code === 0 && !errors.trim(), errors };
  });
  ipcMain.handle('media:pipeEnd', async (_e, jobId: string) => {
    const job = jobs.get(jobId);
    if (!job) return { ok: false, log: 'unknown job' };
    const code: number = await new Promise((resolve) => {
      if (job.proc.exitCode !== null) resolve(job.proc.exitCode);
      job.proc.on('close', (c) => resolve(c ?? -1));
      job.proc.stdin.end();
    });
    jobs.delete(jobId);
    return { ok: code === 0, log: lastLines(job.log) };
  });
}

function lastLines(s: string, n = 12): string {
  return s
    .split('\n')
    .filter((l) => l && !/^(frame|fps|stream_\S*|bitrate|total_size|out_time\w*|dup_frames|drop_frames|speed|progress)=/.test(l))
    .slice(-n)
    .join('\n');
}

export function killAllJobs(): void {
  for (const j of jobs.values()) j.proc.kill('SIGKILL');
}
