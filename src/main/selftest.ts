/**
 * `Veyra --self-test`: starts the real app with a throwaway profile, checks that the
 * window renders and that the media stack works, prints a JSON report and exits
 * (0 = everything required passed). Used by CI on packaged Windows and macOS builds
 * and by the install scripts.
 */
import { app, BrowserWindow } from 'electron';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const selfTest = process.argv.includes('--self-test');

/** Must run before app ready: isolate from the user's real data. */
export function prepareSelfTest() {
  if (!selfTest) return;
  if (!process.env.VEYRA_USER_DATA) app.setPath('userData', mkdtempSync(join(tmpdir(), 'veyra-selftest-')));
  setTimeout(() => finish({ ok: false, error: 'timed out after 90 s' }), 90_000).unref();
}

function finish(report: Record<string, unknown>) {
  const text = JSON.stringify(report, null, 2);
  process.stdout.write(`${text}\n`);
  if (process.env.VEYRA_SELF_TEST_OUT) writeFileSync(process.env.VEYRA_SELF_TEST_OUT, text);
  app.exit(report.ok ? 0 : 1);
}

const REQUIRED_ENCODERS = ['libx264', 'prores_ks', 'dnxhd', 'ffv1', 'aac', 'pcm_s24le', 'libvpx-vp9', 'libopus', 'flac'];

/** Runs once the renderer reports ready. */
export async function runSelfTest(win: BrowserWindow) {
  const report: Record<string, unknown> = { version: app.getVersion(), platform: process.platform, arch: process.arch, packaged: app.isPackaged, electron: process.versions.electron };
  const failures: string[] = [];
  try {
    const { ffmpegCaps, binPath } = await import('./services/media');
    const caps = await ffmpegCaps();
    const missing = REQUIRED_ENCODERS.filter((e) => !caps.encoders.includes(e));
    report.ffmpeg = { path: caps.path, version: caps.version, ffprobe: binPath('ffprobe'), missingEncoders: missing, hwaccels: caps.hwaccels };
    if (!caps.available) failures.push('FFmpeg not found');
    else if (missing.length) failures.push(`FFmpeg lacks ${missing.join(', ')}`);
    if (!binPath('ffprobe')) failures.push('ffprobe not found');

    report.renderer = await win.webContents.executeJavaScript(`(async () => {
      // Give a slow machine (or a CI runner drawing in software) time to render. Veyra opens on the
      // start screen (or the last project, if chosen in Settings); from the start screen, Create opens
      // an empty untitled project so the editor itself is checked too.
      const wait = async (sel) => { for (let i = 0; i < 100 && !document.querySelector(sel); i++) await new Promise((r) => setTimeout(r, 200)); return !!document.querySelector(sel); };
      await wait('.titlebar .tb-logo');
      const home = await wait('.home, .timeline') && !!document.querySelector('.home');
      if (home) document.querySelector('.home .btn-primary')?.click();
      await wait('.timeline');
      const gl = document.createElement('canvas').getContext('webgl2');
      const enc = async (codec) => { try { return (await VideoEncoder.isConfigSupported({ codec, width: 1920, height: 1080, bitrate: 8e6, framerate: 30 })).supported; } catch { return false; } };
      const dec = async (codec) => { try { return (await VideoDecoder.isConfigSupported({ codec, codedWidth: 1920, codedHeight: 1080 })).supported; } catch { return false; } };
      return {
        startScreen: home,
        ui: !!document.querySelector('.titlebar') && !!document.querySelector('.timeline'),
        webgl2: !!gl,
        gpu: gl ? (gl.getExtension('WEBGL_debug_renderer_info') ? gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL) : 'unknown') : null,
        float16Render: gl ? !!gl.getExtension('EXT_color_buffer_float') : false,
        crossOriginIsolated: self.crossOriginIsolated,
        decodeH264: await dec('avc1.640028'),
        encodeH264: await enc('avc1.640028'),
        encodeVP9: await enc('vp09.00.40.08'),
        audioEncoderAAC: typeof AudioEncoder !== 'undefined' ? (await AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 192000 }).catch(() => ({ supported: false }))).supported : false,
      };
    })()`);
    const r = report.renderer as Record<string, unknown>;
    // Informational: WebGL works, but without a GPU (SwiftShader/llvmpipe), so playback is slower.
    r.softwareRendering = typeof r.gpu === 'string' && /swiftshader|llvmpipe|softpipe|software|basic render/i.test(r.gpu);
    if (!r.ui) failures.push('editor UI did not render');
    if (!r.webgl2) failures.push('WebGL2 unavailable');
    if (!r.crossOriginIsolated) failures.push('page is not cross-origin isolated');
    if (!r.decodeH264) failures.push('H.264 decoding unavailable');
    // Optional picture of the editor, so CI can show how it renders on each OS.
    const shot = process.env.VEYRA_SELF_TEST_SHOT;
    if (shot) {
      try {
        win.setContentSize(1600, 960);
        await new Promise((res) => setTimeout(res, 1000));
        writeFileSync(shot, (await win.webContents.capturePage()).toPNG());
        report.screenshot = shot;
      } catch (e) {
        report.screenshot = `failed: ${(e as Error).message}`;
      }
    }
  } catch (e) {
    failures.push(`self-test crashed: ${(e as Error).message}`);
  }
  finish({ ...report, ok: failures.length === 0, failures });
}
