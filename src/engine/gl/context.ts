/** Thin WebGL2 helpers: programs, float render targets, a full-screen quad. */

export type GL = WebGL2RenderingContext;

export interface Program {
  prog: WebGLProgram;
  uniforms: Map<string, WebGLUniformLocation | null>;
  u(name: string): WebGLUniformLocation | null;
}

export const VERT_FULLSCREEN = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

export function compile(gl: GL, vert: string, frag: string, name = 'program'): Program {
  const mk = (type: number, src: string) => {
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const info = gl.getShaderInfoLog(sh);
      throw new Error(`Shader compile failed (${name}): ${info}\n${src.split('\n').map((l, i) => `${i + 1}: ${l}`).join('\n')}`);
    }
    return sh;
  };
  const prog = gl.createProgram()!;
  gl.attachShader(prog, mk(gl.VERTEX_SHADER, vert));
  gl.attachShader(prog, mk(gl.FRAGMENT_SHADER, frag));
  gl.bindAttribLocation(prog, 0, 'a_pos');
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(`Link failed (${name}): ${gl.getProgramInfoLog(prog)}`);
  // Give every sampler its own default unit. Samplers default to unit 0, and a draw
  // where a 2D and a 3D sampler share a unit is rejected (INVALID_OPERATION), leaving
  // the target untouched. Explicit binds still override these.
  gl.useProgram(prog);
  const samplerTypes = new Set<number>([gl.SAMPLER_2D, gl.SAMPLER_3D, gl.SAMPLER_CUBE, gl.SAMPLER_2D_ARRAY, gl.INT_SAMPLER_2D, gl.UNSIGNED_INT_SAMPLER_2D]);
  let unit = 8;
  for (let i = 0, n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS) as number; i < n; i++) {
    const info = gl.getActiveUniform(prog, i);
    if (info && samplerTypes.has(info.type)) gl.uniform1i(gl.getUniformLocation(prog, info.name), unit++);
  }
  const uniforms = new Map<string, WebGLUniformLocation | null>();
  return {
    prog,
    uniforms,
    u(n: string) {
      if (!uniforms.has(n)) uniforms.set(n, gl.getUniformLocation(prog, n));
      return uniforms.get(n)!;
    },
  };
}

export class Target {
  tex: WebGLTexture;
  fb: WebGLFramebuffer;
  constructor(
    private gl: GL,
    public width: number,
    public height: number,
    public float = true,
  ) {
    this.tex = gl.createTexture()!;
    this.fb = gl.createFramebuffer()!;
    this.alloc();
  }
  private alloc() {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    if (this.float) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, this.width, this.height, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.width, this.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tex, 0);
  }
  bind() {
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, this.fb);
    this.gl.viewport(0, 0, this.width, this.height);
  }
  clear(r = 0, g = 0, b = 0, a = 0) {
    this.bind();
    this.gl.clearColor(r, g, b, a);
    this.gl.clear(this.gl.COLOR_BUFFER_BIT);
  }
  dispose() {
    this.gl.deleteTexture(this.tex);
    this.gl.deleteFramebuffer(this.fb);
  }
}

/** Pool of float render targets keyed by size, so per-frame passes don't allocate. */
export class TargetPool {
  private free = new Map<string, Target[]>();
  private used = new Set<Target>();
  constructor(private gl: GL) {}
  get(w: number, h: number): Target {
    w = Math.max(1, Math.round(w));
    h = Math.max(1, Math.round(h));
    const key = `${w}x${h}`;
    const list = this.free.get(key);
    const t = list?.pop() ?? new Target(this.gl, w, h, true);
    this.used.add(t);
    return t;
  }
  release(t: Target | null | undefined) {
    if (!t || !this.used.has(t)) return;
    this.used.delete(t);
    const key = `${t.width}x${t.height}`;
    const list = this.free.get(key) ?? [];
    list.push(t);
    this.free.set(key, list);
  }
  /** Release everything still checked out (call at the end of a frame). */
  releaseAll() {
    for (const t of [...this.used]) this.release(t);
  }
  trim(maxPerSize = 4) {
    for (const [k, list] of this.free) {
      while (list.length > maxPerSize) list.pop()!.dispose();
      if (!list.length) this.free.delete(k);
    }
  }
  dispose() {
    for (const list of this.free.values()) list.forEach((t) => t.dispose());
    for (const t of this.used) t.dispose();
    this.free.clear();
    this.used.clear();
  }
}

export function createQuad(gl: GL): WebGLVertexArrayObject {
  const vao = gl.createVertexArray()!;
  gl.bindVertexArray(vao);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  return vao;
}

export function makeTexture(gl: GL, filter: number = gl.LINEAR): WebGLTexture {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

export function parseColor(c: string | undefined, fallback: [number, number, number, number] = [0, 0, 0, 1]): [number, number, number, number] {
  if (!c) return fallback;
  const s = c.trim();
  if (s === 'transparent') return [0, 0, 0, 0];
  let m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(s);
  if (m) {
    const n = parseInt(m[1], 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, m[2] ? parseInt(m[2], 16) / 255 : 1];
  }
  m = /^#([0-9a-f]{3})$/i.exec(s);
  if (m) {
    const [r, g, b] = m[1].split('').map((ch) => parseInt(ch + ch, 16) / 255);
    return [r, g, b, 1];
  }
  m = /^rgba?\(([^)]+)\)$/i.exec(s);
  if (m) {
    const parts = m[1].split(',').map((x) => parseFloat(x));
    return [parts[0] / 255, parts[1] / 255, parts[2] / 255, parts[3] ?? 1];
  }
  return fallback;
}
