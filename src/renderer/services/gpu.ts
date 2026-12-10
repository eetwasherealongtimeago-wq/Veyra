/**
 * Software-rendering detection. Without a usable GPU (virtual machines, remote
 * sessions, broken drivers) Chromium draws WebGL with SwiftShader or llvmpipe:
 * Veyra still works, but slower, and the user should know why.
 */
import { toast } from '../state/editor';

let cached: { renderer: string | null; software: boolean } | null = null;

export function gpuInfo() {
  if (cached) return cached;
  let renderer: string | null = null;
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (gl) {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      renderer = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
  } catch {
    renderer = null;
  }
  cached = { renderer, software: !!renderer && /swiftshader|llvmpipe|softpipe|software|basic render/i.test(renderer) };
  return cached;
}

export const SOFTWARE_TIP =
  'No graphics acceleration is available, so Veyra draws in software and playback is slower. Updating the graphics driver usually fixes this. Virtual machines and remote desktop sessions often have no GPU.';

export function initGpuCheck(quiet: boolean) {
  const { software, renderer } = gpuInfo();
  if (!software) return;
  window.veyra.app.log('warn', `Software rendering: ${renderer}`);
  if (!quiet) toast('No graphics acceleration, so playback will be slower', 'warn');
}
