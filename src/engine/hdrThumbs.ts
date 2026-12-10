/**
 * Thumbnails of HDR and BT.2020 video, drawn the way the viewer shows them. A 2D canvas would
 * convert them with the browser's own HDR mapping, which differs by platform and from the
 * renderer's; this uploads each frame as stored and runs the same conversion (core/hdr.ts).
 */
import { VideoSampleSink, type InputVideoTrack } from 'mediabunny';
import { GLSL_TO_SDR, type SourceColor } from '@core/hdr';

const VS = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
uniform int u_rotation;
void main() {
  // Displayed picture, top-left origin; the file's frame is that turned back by its rotation.
  vec2 d = vec2(0.5 + 0.5 * a_pos.x, 0.5 - 0.5 * a_pos.y);
  if (u_rotation == 90) v_uv = vec2(d.y, 1.0 - d.x);
  else if (u_rotation == 180) v_uv = 1.0 - d;
  else if (u_rotation == 270) v_uv = vec2(1.0 - d.y, d.x);
  else v_uv = d;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const FS = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_src;
${GLSL_TO_SDR}
void main() { o = vec4(toSdr(texture(u_src, v_uv).rgb), 1.0); }`;

interface Gl {
  canvas: OffscreenCanvas;
  gl: WebGL2RenderingContext;
  prog: WebGLProgram;
  tex: WebGLTexture;
}
let shared: Gl | null | undefined;

function setup(): Gl | null {
  const canvas = new OffscreenCanvas(2, 2);
  const gl = canvas.getContext('webgl2', { premultipliedAlpha: false, preserveDrawingBuffer: true });
  if (!gl) return null;
  const shader = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
    return s;
  };
  const prog = gl.createProgram()!;
  gl.attachShader(prog, shader(gl.VERTEX_SHADER, VS));
  gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? 'link');
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'a_pos');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  return { canvas, gl, prog, tex };
}

/** Whether this worker can draw HDR thumbnails itself (it falls back to a 2D canvas if not). */
export function canDrawHdr(): boolean {
  if (shared === undefined) {
    try {
      shared = setup();
    } catch (err) {
      console.warn('HDR thumbnails fall back to the browser', err);
      shared = null;
    }
  }
  return !!shared;
}

/** Frames at `times` (seconds), `height` pixels tall, upright and in SDR. */
export async function* hdrThumbnails(track: InputVideoTrack, times: number[], height: number, color: SourceColor): AsyncGenerator<{ i: number; bitmap: ImageBitmap }> {
  if (!canDrawHdr()) return;
  const { canvas, gl, prog, tex } = shared!;
  const rotation = ((((await track.getRotation()) % 360) + 360) % 360) as number;
  const w = await track.getDisplayWidth();
  const h = await track.getDisplayHeight();
  canvas.height = Math.max(2, Math.round(height));
  canvas.width = Math.max(2, Math.round((height * w) / h));
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.useProgram(prog);
  gl.uniform1i(gl.getUniformLocation(prog, 'u_rotation'), rotation);
  gl.uniform1i(gl.getUniformLocation(prog, 'u_transfer'), color.transfer);
  gl.uniform1i(gl.getUniformLocation(prog, 'u_wide'), color.wide ? 1 : 0);
  gl.uniform1i(gl.getUniformLocation(prog, 'u_src'), 0);
  const sink = new VideoSampleSink(track);
  let i = 0;
  for await (const sample of sink.samplesAtTimestamps(times)) {
    const at = i++;
    if (!sample) continue;
    const frame = sample.toVideoFrame();
    try {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    } finally {
      frame.close();
      sample.close();
    }
    yield { i: at, bitmap: canvas.transferToImageBitmap() };
  }
}
