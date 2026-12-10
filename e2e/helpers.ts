/** Shared helpers for end-to-end tests: launch Veyra with a throwaway profile, generated media, stubbed dialogs. */
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const FFMPEG = process.env.VEYRA_FFMPEG || 'ffmpeg';
export const FFPROBE = process.env.VEYRA_FFPROBE || 'ffprobe';

export interface Veyra {
  app: ElectronApplication;
  win: Page;
  userData: string;
  errors: string[];
  close(): Promise<void>;
}

export function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `veyra-e2e-${prefix}-`));
}

/**
 * Start Veyra. It opens on the start screen; unless `home` is set, the helper clicks Create
 * so the test begins in an empty untitled project, as most tests expect.
 */
export async function launch(opts: { userData?: string; env?: Record<string, string>; home?: boolean } = {}): Promise<Veyra> {
  const userData = opts.userData ?? tempDir('profile');
  const app = await electron.launch({ args: ['.', '--no-sandbox', '--smoke'], cwd: ROOT, env: { ...process.env, VEYRA_USER_DATA: userData, ...opts.env } as Record<string, string> });
  const win = await app.firstWindow();
  const errors: string[] = [];
  win.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource|net::ERR_/.test(m.text())) errors.push(m.text());
  });
  win.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await win.setViewportSize({ width: 1600, height: 960 });
  await win.waitForSelector('.titlebar', { timeout: 30_000 });
  if (!opts.home) {
    await win.locator('.home .btn', { hasText: 'Create' }).click({ timeout: 30_000 });
    await win.waitForSelector('.timeline', { timeout: 30_000 });
  }
  return {
    app,
    win,
    userData,
    errors,
    close: async () => {
      await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
    },
  };
}

/** Generated test media (synthetic, so the suite needs no fixtures in git). */
export function makeMedia(): { dir: string; clipA: string; clipB: string; tone: string; counter: string; ntsc: string } {
  const dir = join(tmpdir(), 'veyra-e2e-media');
  const clipA = join(dir, 'bars.mp4');
  const clipB = join(dir, 'pattern.mp4');
  const tone = join(dir, 'tone.wav');
  const counter = join(dir, 'counter.mp4');
  const ntsc = join(dir, 'ntsc.mp4');
  if (!existsSync(ntsc)) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const ff = (args: string[]) => execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
    ff(['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=6', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '30', '-c:a', 'aac', '-shortest', clipA]);
    ff(['-f', 'lavfi', '-i', 'smptehdbars=size=1280x720:rate=30:duration=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '30', clipB]);
    ff(['-f', 'lavfi', '-i', 'sine=frequency=220:duration=8', '-ar', '48000', '-c:a', 'pcm_s16le', tone]);
    // Frame n is flat grey with Y = 16 + round(3.5 n); B-frames make decode order differ from display order.
    ff(['-f', 'lavfi', '-i', "nullsrc=s=640x360:r=30:d=2,geq=lum='16+floor(N*3.5+0.5)':cb=128:cr=128,format=yuv420p", '-c:v', 'libx264', '-qp', '0', '-g', '30', '-bf', '2', '-pix_fmt', 'yuv420p', counter]);
    // 36 s at 29.97 fps, Y = 16 + round(3.5 (n mod 60)): long enough for 25 fps timeline frames
    // that fall a few microseconds before a source frame boundary.
    ff(['-f', 'lavfi', '-i', "nullsrc=s=64x36:r=30000/1001:d=36,geq=lum='16+floor(mod(N\\,60)*3.5+0.5)':cb=128:cr=128,format=yuv420p", '-c:v', 'libx264', '-qp', '0', '-g', '30', '-bf', '2', '-pix_fmt', 'yuv420p', ntsc]);
  }
  return { dir, clipA, clipB, tone, counter, ntsc };
}

export async function stubOpen(app: ElectronApplication, paths: string[] | string[][]) {
  await app.evaluate(({ dialog }, list) => {
    const queue = Array.isArray(list[0]) ? [...(list as string[][])] : null;
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: queue ? (queue.shift() ?? []) : (list as string[]) })) as typeof dialog.showOpenDialog;
  }, paths);
}

export async function stubSave(app: ElectronApplication, path: string) {
  await app.evaluate(({ dialog }, p) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: p })) as typeof dialog.showSaveDialog;
  }, path);
}

/** Answers native message boxes with the given button index. */
export async function stubMessage(app: ElectronApplication, response: number) {
  await app.evaluate(({ dialog }, r) => {
    (globalThis as { __messages?: string[] }).__messages = [];
    dialog.showMessageBox = (async (a: unknown, b?: { message: string }) => {
      (globalThis as { __messages?: string[] }).__messages!.push(((b ?? a) as { message: string }).message);
      return { response: r, checkboxChecked: false };
    }) as unknown as typeof dialog.showMessageBox;
  }, response);
}

export async function importMedia(v: Veyra, files: string[]) {
  const before = await v.win.locator('.pool-item').count();
  await stubOpen(v.app, files);
  await v.win.click('.media-pool .panel-head [data-tip^="Import media"]');
  await v.win.waitForFunction((n) => document.querySelectorAll('.pool-item').length >= n, before + files.length, { timeout: 60_000 });
}

export async function appendToTimeline(v: Veyra, name: string) {
  await v.win.locator('.pool-item', { hasText: name }).click({ button: 'right' });
  await v.win.locator('.menu-item', { hasText: 'Append to timeline' }).click();
}

export async function menu(v: Veyra, top: string, item: string | RegExp) {
  await v.win.locator('.tb-menus button', { hasText: top }).dispatchEvent('pointerdown');
  await v.win.locator('.menu-item', { hasText: item }).first().click();
}

export const clipCount = (v: Veyra) => v.win.evaluate(() => Object.keys(Object.values((window as any).__veyra.store.state.sequences as Record<string, { clips: object }>)[0].clips).length);

export async function toastWith(v: Veyra, text: string, timeout = 30_000): Promise<string> {
  await v.win.waitForFunction((t) => [...document.querySelectorAll('.toast')].some((x) => x.textContent?.includes(t)), text, { timeout });
  return (await v.win.locator('.toast').allTextContents()).find((t) => t.includes(text)) ?? '';
}

export function probe(file: string): { streams: { codec_type: string; codec_name: string; nb_read_frames?: string; width?: number; color_space?: string; color_transfer?: string; color_primaries?: string; color_range?: string }[]; format: { duration: string } } {
  return JSON.parse(execFileSync(FFPROBE, ['-v', 'error', '-count_frames', '-print_format', 'json', '-show_streams', '-show_format', file]).toString());
}

/** Downloads (once, into the AI test cache) are pinned and checked like the app's models. */
export const AI_CACHE = process.env.VEYRA_E2E_MODELS || join(tmpdir(), 'veyra-e2e-models');

/** A file from a pinned revision of the transformers.js docs dataset, checked by SHA-256. */
async function testMedia(name: string, sha256: string): Promise<string> {
  const dir = join(AI_CACHE, 'test-media');
  const file = join(dir, name);
  mkdirSync(dir, { recursive: true });
  if (!existsSync(file)) {
    const res = await fetch(`https://huggingface.co/datasets/Xenova/transformers.js-docs/resolve/542437c29cc5273cfd29e25c77696f2b349badd7/${name}`);
    const buf = Buffer.from(await res.arrayBuffer());
    const sum = createHash('sha256').update(buf).digest('hex');
    if (sum !== sha256) throw new Error(`${name} checksum mismatch (${res.status})`);
    writeFileSync(file, buf);
  }
  return file;
}

/** A 42 s, 720 × 720 interview clip: one person at a desk in front of a window. */
export const interviewSample = () => testMedia('interview.mp4', 'a2bdd8034939be43a6223a7939fcff19f59539a7ec0572d5cffc1facd1b85441');

/**
 * Speech for AI tests: an 11 s public-domain excerpt of John F. Kennedy's inaugural address,
 * from a pinned Hugging Face dataset revision, plus a copy with pink noise under it and two
 * seconds of noise alone first. Returns both paths.
 */
export async function speechSample(): Promise<{ clean: string; noisy: string }> {
  const clean = await testMedia('jfk.wav', 'aa81c2552465568567e670f3823117e633900d16bd6202346a72f3c8464c74c8');
  const noisy = join(AI_CACHE, 'test-media', 'jfk-noisy.wav');
  if (!existsSync(noisy)) {
    execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-i', clean, '-f', 'lavfi', '-i', 'anoisesrc=color=pink:amplitude=0.06:duration=14:sample_rate=48000:seed=3', '-filter_complex', '[0:a]aresample=48000,adelay=2000|2000,apad=whole_dur=14[s];[s][1:a]amix=inputs=2:normalize=0[m]', '-map', '[m]', '-ac', '2', '-c:a', 'pcm_s16le', noisy]);
  }
  return { clean, noisy };
}

/** RMS level in dBFS of a time range of an audio file. */
export function rmsDb(file: string, from: number, to: number): number {
  const r = spawnSync(FFMPEG, ['-hide_banner', '-i', file, '-af', `atrim=${from}:${to},astats=measure_perchannel=none`, '-f', 'null', '-'], { encoding: 'utf8' });
  return Number(/RMS level dB: (-?[\d.]+|-inf)/.exec(r.stderr)?.[1] ?? NaN);
}
