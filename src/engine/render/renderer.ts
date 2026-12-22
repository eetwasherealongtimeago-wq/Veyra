/**
 * The compositor. Renders a sequence at a given time into a float render target by
 * walking video tracks bottom→top: source → grade nodes → effects → transform/blend.
 */
import { EFFECT_MAP, BLEND_MODES, TRANSITIONS } from '@core/effects';
import { sampleCurve, parseCube } from '@core/curves';
import type { Clip, Comp, CompNode, Effect, GradeNode, MediaItem, Project, Sequence, Transition } from '@core/model';
import { evalParam, evalAny, ease } from '@core/params';
import { FLICKS, type Time } from '@core/time';
import { clipEnd, sourceSeconds, transitionRange } from '@core/timeline';
import {
  compile,
  createQuad,
  makeTexture,
  parseColor,
  Target,
  TargetPool,
  VERT_FULLSCREEN,
  type GL,
  type Program,
} from '../gl/context';
import * as S from '../gl/shaders';
import { openInput, mediaUrl } from '../decode/inputs';
import { VideoReader, covers, type FrameInfo } from '../decode/videoReader';
import { renderText } from './text';
import { inflate, maskFrameAt, maskHeaderSize, parseMaskHeader, unpackMaskFrame, type MaskHeader } from '@core/maskfile';
import { apply, followedWindow, sourceFrame, stabilizeCorrection, textureWarp, trackerMotion, type Sim } from '@core/tracking';
import { compNodeSpec, evalOrder, outputNode } from '@core/comp';
import { defaultTextStyle } from '@core/factory';
import { sourceColor, type SourceColor } from '@core/hdr';

export interface ViewParams {
  /** 0 = fit to canvas, otherwise zoom factor relative to 1:1 pixels */
  zoom: number;
  panX: number;
  panY: number;
  checker: boolean;
  channel: number;
  zebra: boolean;
}

export interface RenderStats {
  /** Video layers drawn with a frame that isn't the exact one (late, stale or none). */
  missingFrames: number;
  /** Of those, layers with no picture at all or one from elsewhere in the clip (over 0.25 s off). */
  wrongFrames: number;
  layers: number;
}

/** A clip's picture before its transform: the target and its natural size in sequence px × scale. */
interface Layer {
  tgt: Target;
  w: number;
  h: number;
  rotation: number;
  fitBase: boolean;
  extraOpacity: number;
  dy: number;
  extraScale: number;
}

interface SourceTex {
  tex: WebGLTexture;
  w: number;
  h: number;
  premultiplied: boolean;
  key?: unknown;
}

const blendIndex = Object.fromEntries(BLEND_MODES.map((b) => [b.value, b.index]));
const transitionIndex = Object.fromEntries(TRANSITIONS.map((t) => [t.kind, t.index]));

export class Renderer {
  readonly gl: GL;
  private quad: WebGLVertexArrayObject;
  private pool: TargetPool;
  private P: Record<string, Program> = {};
  project: Project | null = null;
  private readers = new Map<string, { reader: VideoReader; path: string }>();
  private readerFailures = new Map<string, number>();
  private frameTex = new Map<string, SourceTex & { sample?: unknown }>();
  private stills = new Map<string, SourceTex | 'loading' | 'error'>();
  private luts = new Map<string, { tex: WebGLTexture; size: number } | 'loading' | 'error'>();
  private curveTex = new Map<string, WebGLTexture>();
  private textTex = new Map<string, SourceTex & { stamp: string }>();
  /** AI mask files: header per path, decoded frames by path#index (a small LRU). */
  private maskFiles = new Map<string, MaskHeader | 'loading' | 'error'>();
  private maskTex = new Map<string, { tex: WebGLTexture; w: number; h: number } | 'loading'>();
  private maskShown = new Map<string, { tex: WebGLTexture; w: number; h: number }>();
  /** Photo rasters (pixel layers and masks), pushed from the main thread's raster store. */
  private rasters = new Map<string, { tex: WebGLTexture; w: number; h: number }>();
  private scopeTarget: Target | null = null;
  private yuvTarget: Target | null = null;
  private scopeVao: WebGLVertexArrayObject;
  playing = false;
  preferProxies = true;
  /** Called when asynchronous resources (frames, stills, LUTs) arrive. */
  onInvalidate: () => void = () => {};
  stats: RenderStats = { missingFrames: 0, wrongFrames: 0, layers: 0 };
  private offline = new Set<string>();
  onOffline: (mediaId: string) => void = () => {};

  constructor(readonly canvas: OffscreenCanvas) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, premultipliedAlpha: true, preserveDrawingBuffer: true, powerPreference: 'high-performance', desynchronized: true } as WebGLContextAttributes);
    if (!gl) throw new Error('WebGL2 is not available on this system.');
    this.gl = gl;
    if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('Float render targets (EXT_color_buffer_float) are not supported by this GPU/driver.');
    gl.getExtension('OES_texture_float_linear');
    this.quad = createQuad(gl);
    this.scopeVao = gl.createVertexArray()!;
    this.pool = new TargetPool(gl);
    const mk = (name: string, fs: string, vs = VERT_FULLSCREEN) => (this.P[name] = compile(gl, vs, fs, name));
    mk('copy', S.FS_COPY);
    mk('straight', S.FS_STRAIGHT);
    mk('matte', S.FS_MATTE);
    mk('maskmix', S.FS_MASKMIX);
    mk('maskplace', S.FS_MASKPLACE);
    mk('import', S.FS_IMPORT);
    mk('solid', S.FS_SOLID);
    mk('layer', S.FS_LAYER);
    mk('grade', S.FS_GRADE);
    mk('pixel', S.FS_EFFECT_PIXEL);
    mk('blur', S.FS_BLUR);
    mk('mblur', S.FS_MOTION_BLUR);
    mk('combine', S.FS_COMBINE);
    mk('bright', S.FS_BRIGHTPASS);
    mk('transition', S.FS_TRANSITION);
    mk('present', S.FS_PRESENT);
    mk('scopeResolve', S.FS_SCOPE_RESOLVE);
    mk('yuv420', S.FS_YUV420);
    mk('scopePoint', S.FS_SCOPE_POINT, S.VS_SCOPE);
    mk('compShape', S.FS_COMP_SHAPE);
    mk('compMask', S.FS_COMP_MASK);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  }

  // ─── helpers ─────────────────────────────────────────────────────────────

  private use(name: string): Program {
    const p = this.P[name];
    this.gl.useProgram(p.prog);
    return p;
  }

  private bindTex(p: Program, name: string, tex: WebGLTexture, unit: number, target: number = this.gl.TEXTURE_2D) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(target, tex);
    gl.uniform1i(p.u(name), unit);
  }

  private draw() {
    const gl = this.gl;
    gl.bindVertexArray(this.quad);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  /** Run a full-screen pass from `src` into a new target of the same size. */
  private pass(src: Target, prog: string, setup: (p: Program) => void, size?: [number, number]): Target {
    const out = this.pool.get(size?.[0] ?? src.width, size?.[1] ?? src.height);
    out.bind();
    const p = this.use(prog);
    this.bindTex(p, 'u_src', src.tex, 0);
    setup(p);
    this.draw();
    return out;
  }

  // ─── media resolution ───────────────────────────────────────────────────

  private mediaPath(m: MediaItem): string {
    if (this.preferProxies && this.project?.settings.useProxies && m.proxy) return m.proxy.path;
    if (!m.decodable && m.optimized) return m.optimized.path;
    if (!m.decodable && m.proxy) return m.proxy.path;
    return m.path;
  }

  /** The clip's reader for the file it plays now: a new proxy or optimized copy replaces it. */
  private getReader(key: string, m: MediaItem): VideoReader | null {
    const path = this.mediaPath(m);
    const existing = this.readers.get(key);
    if (existing && existing.path === path) return existing.reader;
    if (existing) {
      existing.reader.dispose();
      this.readers.delete(key);
    }
    if (this.offline.has(path)) return null;
    const entry = openInput(path);
    const holder = { reader: null as VideoReader | null };
    // Readers are created asynchronously once the track is known.
    if (!this.pendingReaders.has(key)) {
      this.pendingReaders.add(key);
      void (async () => {
        try {
          const track = await entry.video;
          if (!track) throw new Error('no video track');
          if (!(await track.canDecode())) throw new Error('codec not decodable');
          // The video track's own end: the container can run longer (audio outlasting video).
          const dur = await track.computeDuration();
          const reader = new VideoReader(track, dur);
          reader.onFrame = () => this.onInvalidate();
          this.readers.set(key, { reader, path });
        } catch (err) {
          const n = (this.readerFailures.get(path) ?? 0) + 1;
          this.readerFailures.set(path, n);
          this.offline.add(path);
          this.onOffline(m.id);
          console.warn('cannot open video', path, err);
        } finally {
          this.pendingReaders.delete(key);
          this.onInvalidate();
        }
      })();
    }
    return holder.reader;
  }
  private pendingReaders = new Set<string>();

  /** Forget offline state (after relink / proxy generation). */
  resetMedia(path?: string) {
    if (path) this.offline.delete(path);
    else this.offline.clear();
    for (const [k, r] of this.readers) {
      if (!path || r.path === path) {
        r.reader.dispose();
        this.readers.delete(k);
      }
    }
    this.stills.clear();
    this.onInvalidate();
  }

  // ─── photo rasters ───────────────────────────────────────────────────────

  /** Create or resize a raster's texture and, with `src`, fill it. */
  setRaster(id: string, w: number, h: number, src: ImageBitmap | null) {
    const gl = this.gl;
    let r = this.rasters.get(id);
    if (!r || r.w !== w || r.h !== h) {
      if (r) gl.deleteTexture(r.tex);
      r = { tex: makeTexture(gl), w, h };
      gl.bindTexture(gl.TEXTURE_2D, r.tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      this.rasters.set(id, r);
    }
    if (src) {
      gl.bindTexture(gl.TEXTURE_2D, r.tex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, src);
    }
    this.onInvalidate();
  }

  /** Replace a rectangle of a raster (a brush stroke, an undo). */
  patchRaster(id: string, x: number, y: number, src: ImageBitmap) {
    const r = this.rasters.get(id);
    if (!r) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, r.tex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, gl.RGBA, gl.UNSIGNED_BYTE, src);
    this.onInvalidate();
  }

  dropRaster(id: string) {
    const r = this.rasters.get(id);
    if (r) this.gl.deleteTexture(r.tex);
    this.rasters.delete(id);
    this.onInvalidate();
  }

  hasRaster(id: string) {
    return this.rasters.has(id);
  }

  /**
   * A clip's layer mask as a texture in output space (W × H), feathered if asked. `owned` is a
   * target the caller releases after use.
   */
  private layerMask(clip: Clip, W: number, H: number, scale: number): { tex: WebGLTexture; owned: Target | null; invert: boolean; density: number } | null {
    const mk = clip.video?.mask;
    if (!mk || !mk.enabled) return null;
    const r = this.rasters.get(mk.raster.id);
    if (!r) return null;
    const feather = mk.feather * scale;
    // The mask sits centred on the canvas at its own pixel size (moved by x, y), like a pixel
    // layer, so changing the canvas size never stretches it.
    const cw = W / scale;
    const ch = H / scale;
    const mx = mk.x ?? 0;
    const my = mk.y ?? 0;
    const exact = Math.abs(cw - r.w) < 0.5 && Math.abs(ch - r.h) < 0.5 && !mx && !my;
    if (exact && feather < 0.5) return { tex: r.tex, owned: null, invert: mk.invert, density: mk.density };
    const t = this.pool.get(W, H);
    t.bind();
    const p = this.use('maskplace');
    this.bindTex(p, 'u_src', r.tex, 0);
    this.gl.uniform4f(p.u('u_r'), ((cw - r.w) / 2 + mx) / cw, ((ch - r.h) / 2 + my) / ch, r.w / cw, r.h / ch);
    this.draw();
    if (feather < 0.5) return { tex: t.tex, owned: t, invert: mk.invert, density: mk.density };
    const b = this.blur(t, feather);
    if (b !== t) this.pool.release(t);
    return { tex: b.tex, owned: b, invert: mk.invert, density: mk.density };
  }

  /** Drop readers not used recently (frees decoders and GPU memory). */
  gc(maxIdleMs = 4000) {
    const now = performance.now();
    for (const [k, r] of this.readers) {
      if (now - r.reader.lastUsed > maxIdleMs) {
        r.reader.dispose();
        this.readers.delete(k);
        const ft = this.frameTex.get(k);
        if (ft) {
          this.gl.deleteTexture(ft.tex);
          this.frameTex.delete(k);
        }
      }
    }
    this.pool.trim(3);
  }

  sourceTime(clip: Clip, t: Time, m?: MediaItem): number {
    return sourceSeconds(clip, t, m?.duration);
  }

  private uploadFrame(key: string, f: FrameInfo): SourceTex {
    const gl = this.gl;
    let st = this.frameTex.get(key);
    if (!st) {
      st = { tex: makeTexture(gl), w: 0, h: 0, premultiplied: true };
      this.frameTex.set(key, st);
    }
    if (st.sample === f.sample) return st;
    const vf = f.sample.toVideoFrame();
    try {
      gl.bindTexture(gl.TEXTURE_2D, st.tex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, vf);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      st.w = vf.displayWidth;
      st.h = vf.displayHeight;
    } finally {
      vf.close();
    }
    st.sample = f.sample;
    return st;
  }

  /** The file a still is shown from: TIFF, PSD, HEIC and the like from the PNG they were converted to. */
  private stillPath(m: MediaItem): string {
    return !m.decodable && m.optimized ? m.optimized.path : m.path;
  }

  private still(m: MediaItem): SourceTex | null {
    const path = this.stillPath(m);
    const s = this.stills.get(path);
    if (s === 'loading' || s === 'error') return null;
    if (s) return s;
    this.stills.set(path, 'loading');
    void (async () => {
      try {
        const res = await fetch(mediaUrl(path));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const bmp = await createImageBitmap(await res.blob(), { imageOrientation: 'from-image', premultiplyAlpha: 'premultiply', colorSpaceConversion: 'none' });
        const gl = this.gl;
        const tex = makeTexture(gl);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
        this.stills.set(path, { tex, w: bmp.width, h: bmp.height, premultiplied: true });
        bmp.close();
      } catch (err) {
        this.stills.set(path, 'error');
        this.offline.add(path);
        this.onOffline(m.id);
        console.warn('still load failed', path, err);
      }
      this.onInvalidate();
    })();
    return null;
  }

  private lut(path: string): { tex: WebGLTexture; size: number } | null {
    const l = this.luts.get(path);
    if (l === 'loading' || l === 'error') return null;
    if (l) return l;
    this.luts.set(path, 'loading');
    void (async () => {
      try {
        const text = await (await fetch(mediaUrl(path))).text();
        const cube = parseCube(text);
        const gl = this.gl;
        const tex = gl.createTexture()!;
        gl.bindTexture(gl.TEXTURE_3D, tex);
        const n = cube.size;
        const data = new Float32Array(n * n * n * 4);
        const [mn, mx] = [cube.domainMin, cube.domainMax];
        for (let i = 0; i < n * n * n; i++) {
          for (let c = 0; c < 3; c++) data[i * 4 + c] = (cube.data[i * 3 + c] - mn[c]) / (mx[c] - mn[c] || 1);
          data[i * 4 + 3] = 1;
        }
        gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, n, n, n, 0, gl.RGBA, gl.FLOAT, data);
        gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, w, gl.CLAMP_TO_EDGE);
        this.luts.set(path, { tex, size: n });
      } catch (err) {
        console.warn('LUT load failed', path, err);
        this.luts.set(path, 'error');
      }
      this.onInvalidate();
    })();
    return null;
  }

  private curves(key: string, build: () => Float32Array): WebGLTexture {
    let t = this.curveTex.get(key);
    if (t) return t;
    const gl = this.gl;
    t = makeTexture(gl);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 256, 1, 0, gl.RGBA, gl.FLOAT, build());
    this.curveTex.set(key, t);
    if (this.curveTex.size > 256) {
      const first = this.curveTex.keys().next().value!;
      gl.deleteTexture(this.curveTex.get(first)!);
      this.curveTex.delete(first);
    }
    return t;
  }

  // ─── layers ──────────────────────────────────────────────────────────────

  /** A mask file's header, read with two small range requests the first time it's asked for. */
  private maskHeader(path: string): MaskHeader | 'loading' | 'error' {
    const cur = this.maskFiles.get(path);
    if (cur) return cur;
    this.maskFiles.set(path, 'loading');
    void (async () => {
      try {
        const url = mediaUrl(path);
        const first = await fetch(url, { headers: { range: `bytes=0-${maskHeaderSize(0) - 1}` } });
        if (!first.ok) throw new Error(`HTTP ${first.status}`);
        const count = new DataView(await first.arrayBuffer()).getUint32(24, true);
        const res = await fetch(url, { headers: { range: `bytes=0-${maskHeaderSize(count) - 1}` } });
        this.maskFiles.set(path, parseMaskHeader(await res.arrayBuffer()));
      } catch {
        this.maskFiles.set(path, 'error');
      }
      this.onInvalidate();
    })();
    return 'loading';
  }

  private loadMaskFrame(path: string, h: MaskHeader, i: number) {
    const key = `${path}#${i}`;
    if (this.maskTex.has(key)) return;
    this.maskTex.set(key, 'loading');
    void (async () => {
      try {
        const res = await fetch(mediaUrl(path), { headers: { range: `bytes=${h.offsets[i]}-${h.offsets[i + 1] - 1}` } });
        const px = await inflate(new Uint8Array(await res.arrayBuffer()));
        if (h.filter === 1) unpackMaskFrame(px, h.width);
        if (!this.maskTex.has(key)) return;
        const gl = this.gl;
        const tex = makeTexture(gl);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, h.width, h.height, 0, gl.RED, gl.UNSIGNED_BYTE, px);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
        this.maskTex.set(key, { tex, w: h.width, h: h.height });
        // Keep a few dozen frames around playback position.
        if (this.maskTex.size > 48) {
          for (const [k, v] of this.maskTex) {
            if (this.maskTex.size <= 40) break;
            if (v === 'loading' || [...this.maskShown.values()].includes(v)) continue;
            gl.deleteTexture(v.tex);
            this.maskTex.delete(k);
          }
        }
      } catch {
        this.maskTex.delete(key);
      }
      this.onInvalidate();
    })();
  }

  /**
   * The mask for a source time: the exact frame when it's loaded, otherwise (while playing) the
   * last one shown, so a mask arriving a frame late doesn't flash the whole picture.
   * 'missing' when the file can't be read or doesn't cover the time.
   */
  private maskAt(path: string, srcT: number, exact: boolean): { tex: WebGLTexture; w: number; h: number } | 'missing' | null {
    const h = this.maskHeader(path);
    if (h === 'error') return 'missing';
    if (h === 'loading') return null;
    const i = maskFrameAt(h, srcT);
    if (i < 0) return 'missing';
    for (let k = i; k < Math.min(h.count, i + (this.playing ? 6 : 1)); k++) this.loadMaskFrame(path, h, k);
    const cur = this.maskTex.get(`${path}#${i}`);
    if (cur && cur !== 'loading') {
      this.maskShown.set(path, cur);
      return cur;
    }
    return exact ? null : (this.maskShown.get(path) ?? null);
  }

  /** Whether the mask for a source time is ready (export waits for it). Throws if it never will be. */
  maskReady(path: string, srcT: number): boolean {
    const r = this.maskAt(path, srcT, true);
    if (r === 'missing') throw new Error('A subject mask is missing or doesn’t cover the whole clip. Select the clip and click Analyze in its Subject mask effect');
    return !!r;
  }

  /** Import a source texture into a premultiplied float target of the given size. */
  private importTex(src: SourceTex, w: number, h: number, color?: SourceColor): Target {
    const out = this.pool.get(w, h);
    out.bind();
    const p = this.use('import');
    this.bindTex(p, 'u_src', src.tex, 0);
    this.gl.uniform1i(p.u('u_premultiplied'), src.premultiplied ? 1 : 0);
    this.gl.uniform1i(p.u('u_transfer'), color?.transfer ?? 0);
    this.gl.uniform1i(p.u('u_wide'), color?.wide ? 1 : 0);
    this.draw();
    return out;
  }

  private offlineSlate(w: number, h: number, label: string, scale: number): Target {
    const key = `offline:${label}:${w}x${h}`;
    let st = this.textTex.get(key);
    if (!st) {
      const c = new OffscreenCanvas(Math.max(2, w), Math.max(2, h));
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#3a1416';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#ffb3b3';
      ctx.font = `600 ${Math.max(10, 42 * scale)}px Inter, system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('Media offline', w / 2, h / 2 - 20 * scale);
      ctx.font = `400 ${Math.max(8, 22 * scale)}px Inter, system-ui, sans-serif`;
      ctx.fillStyle = '#e8a0a0';
      ctx.fillText(label.slice(0, 80), w / 2, h / 2 + 24 * scale);
      const tex = makeTexture(this.gl);
      this.gl.bindTexture(this.gl.TEXTURE_2D, tex);
      this.gl.texImage2D(this.gl.TEXTURE_2D, 0, this.gl.RGBA, this.gl.RGBA, this.gl.UNSIGNED_BYTE, c);
      st = { tex, w, h, premultiplied: false, stamp: key };
      this.textTex.set(key, st);
    }
    return this.importTex(st, w, h);
  }

  /**
   * The image a clip lays on the timeline at time t (before its transform): its composition's
   * output when it has one, otherwise its own picture.
   */
  private clipSource(seq: Sequence, clip: Clip, t: Time, scale: number): Layer | null {
    const comp = clip.video?.comp;
    if (comp?.enabled && clip.type !== 'adjustment') {
      const out = outputNode(comp);
      if (out) {
        const tgt = this.evalComp(seq, clip, comp, out.id, t, scale);
        return { tgt, w: tgt.width, h: tgt.height, rotation: 0, fitBase: true, extraOpacity: 1, dy: 0, extraScale: 1 };
      }
    }
    return this.clipPicture(seq, clip, t, scale);
  }

  /**
   * Produce the processed source image for a clip at time t (before transform): source, grade,
   * effects. Returns the target plus the layer's natural size in sequence pixels (× scale).
   */
  private clipPicture(seq: Sequence, clip: Clip, t: Time, scale: number): Layer | null {
    const project = this.project!;
    const lt = t - clip.start;
    let tgt: Target | null = null;
    let w = 0;
    let h = 0;
    let rotation = 0;
    let fitBase = true;
    let extraOpacity = 1;
    let dy = 0;
    let extraScale = 1;
    if (clip.type === 'media' && clip.mediaId) {
      const m = project.media[clip.mediaId];
      if (!m) return null;
      const mw = m.video?.width ?? 1920;
      const mh = m.video?.height ?? 1080;
      rotation = m.video?.rotation ?? 0;
      w = Math.max(2, Math.round(mw * scale));
      h = Math.max(2, Math.round(mh * scale));
      if (m.kind === 'image') {
        const st = this.still(m);
        if (st) tgt = this.importTex(st, w, h);
        else if (this.offline.has(this.stillPath(m))) tgt = this.offlineSlate(w, h, m.name, scale);
      } else if (m.kind === 'video') {
        if (this.offline.has(this.mediaPath(m))) tgt = this.offlineSlate(w, h, m.name, scale);
        else {
          const reader = this.getReader(clip.id, m);
          const srcT = this.sourceTime(clip, t, m);
          const f = reader?.frameAt(srcT, this.playing) ?? null;
          if (f) {
            if (srcT < f.start - 0.05 || srcT >= f.end + 0.05) this.stats.missingFrames++;
            if (srcT < f.start - 0.25 || srcT >= f.end + 0.25) this.stats.wrongFrames++;
            const st = this.uploadFrame(clip.id, f);
            tgt = this.importTex(st, w, h, sourceColor(m.video));
          } else {
            this.stats.missingFrames++;
            this.stats.wrongFrames++;
          }
        }
      } else return null;
    } else if (clip.type === 'color') {
      w = Math.round(seq.settings.width * scale);
      h = Math.round(seq.settings.height * scale);
      tgt = this.pool.get(w, h);
      tgt.bind();
      const p = this.use('solid');
      this.gl.uniform4fv(p.u('u_color'), parseColor(clip.color, [0, 0, 0, 1]));
      this.draw();
      fitBase = false;
    } else if (clip.type === 'text' && clip.text) {
      const r = renderText(clip.text, scale, lt, clip.duration);
      const key = `text:${clip.id}`;
      const stamp = `${JSON.stringify(clip.text)}|${scale}|${r.width}x${r.height}|${clip.text.animIn === 'typewriter' ? lt : 0}`;
      let st = this.textTex.get(key);
      if (!st || st.stamp !== stamp) {
        if (!st) st = { tex: makeTexture(this.gl), w: 0, h: 0, premultiplied: false, stamp };
        this.gl.bindTexture(this.gl.TEXTURE_2D, st.tex);
        this.gl.texImage2D(this.gl.TEXTURE_2D, 0, this.gl.RGBA, this.gl.RGBA, this.gl.UNSIGNED_BYTE, r.canvas);
        st.w = r.width;
        st.h = r.height;
        st.stamp = stamp;
        this.textTex.set(key, st);
      }
      w = r.width;
      h = r.height;
      tgt = this.importTex(st, w, h);
      fitBase = false;
      extraOpacity = r.opacity;
      dy = r.dy;
      extraScale = r.scale;
    } else if (clip.type === 'raster' && clip.raster) {
      const r = this.rasters.get(clip.raster.id);
      if (!r) return null;
      w = Math.max(2, Math.round(r.w * scale));
      h = Math.max(2, Math.round(r.h * scale));
      tgt = this.importTex({ tex: r.tex, w: r.w, h: r.h, premultiplied: true }, w, h);
    } else if (clip.type === 'nested' && clip.sequenceId) {
      const nested = project.sequences[clip.sequenceId];
      if (!nested || nested.id === seq.id) return null;
      const st = clip.in + lt * clip.speed;
      tgt = this.renderSequence(nested, st, scale, 1);
      w = tgt.width;
      h = tgt.height;
    } else return null;
    if (!tgt) return null;
    // color grade
    if (clip.video?.grade?.enabled) {
      for (const node of clip.video.grade.nodes) {
        if (!node.enabled) continue;
        const next = this.gradeNode(tgt, this.nodeAt(clip, node, t), false);
        this.pool.release(tgt);
        tgt = next;
      }
    }
    // effects
    if (clip.video) {
      const media = clip.mediaId ? project.media[clip.mediaId] : undefined;
      const srcT = media && media.kind === 'video' ? this.sourceTime(clip, t, media) : undefined;
      for (const fx of clip.video.effects) {
        if (!fx.enabled) continue;
        const next = this.effect(tgt, fx, lt, scale, t, srcT);
        if (next !== tgt) {
          this.pool.release(tgt);
          tgt = next;
        }
      }
    }
    return { tgt, w, h, rotation, fitBase, extraOpacity, dy, extraScale };
  }

  // ─── compositions (Composite page) ───────────────────────────────────────

  /** A transparent 1 × 1 texture: the backdrop of a layer drawn onto nothing. */
  private blank: WebGLTexture | null = null;
  private blankTex(): WebGLTexture {
    if (!this.blank) {
      const gl = this.gl;
      this.blank = makeTexture(gl);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    }
    return this.blank;
  }

  /**
   * Draw `src` into a new W × H target over `dst` (or over nothing): its centre at (x, y) output
   * px from the frame's centre, scaled by sx, sy (source px to output px), turned clockwise by
   * `rot` radians. With `edges` false the source's edge pixels extend past it (padded layers).
   */
  private drawLayer(dst: Target | null, src: Target, W: number, H: number, o: { x?: number; y?: number; sx?: number; sy?: number; rot?: number; opacity?: number; mode?: number; mask?: WebGLTexture | null; edges?: boolean }): Target {
    const gl = this.gl;
    const c = Math.cos(o.rot ?? 0);
    const sn = Math.sin(o.rot ?? 0);
    const isx = 1 / ((o.sx ?? 1) || 1e-6);
    const isy = 1 / ((o.sy ?? 1) || 1e-6);
    const m00 = isx * c;
    const m01 = isx * sn;
    const m10 = -isy * sn;
    const m11 = isy * c;
    const x = o.x ?? 0;
    const y = o.y ?? 0;
    const out = this.pool.get(W, H);
    out.bind();
    const p = this.use('layer');
    this.bindTex(p, 'u_dst', dst?.tex ?? this.blankTex(), 0);
    this.bindTex(p, 'u_src', src.tex, 1);
    gl.uniformMatrix3fv(p.u('u_inv'), false, new Float32Array([m00, m10, 0, m01, m11, 0, -(m00 * x + m01 * y), -(m10 * x + m11 * y), 1]));
    gl.uniform2f(p.u('u_outSize'), W, H);
    gl.uniform2f(p.u('u_srcSize'), src.width, src.height);
    gl.uniform4fv(p.u('u_crop'), o.edges === false ? [-1, -1, -1, -1] : [0, 0, 0, 0]);
    gl.uniform1f(p.u('u_opacity'), Math.max(0, Math.min(1, o.opacity ?? 1)));
    gl.uniform1i(p.u('u_mode'), o.mode ?? 0);
    gl.uniform1f(p.u('u_feather'), 0);
    this.bindTex(p, 'u_mask', o.mask ?? src.tex, 2);
    gl.uniform1i(p.u('u_hasMask'), o.mask ? 1 : 0);
    gl.uniform1i(p.u('u_maskInvert'), 0);
    gl.uniform1f(p.u('u_maskDensity'), 1);
    this.draw();
    return out;
  }

  /** Scale that fits a w × h picture into W × H: fit inside, fill or stretch. */
  private static fitScale(fit: string, w: number, h: number, W: number, H: number): [number, number] {
    if (fit === 'fill') return [Math.max(W / w, H / h), Math.max(W / w, H / h)];
    if (fit === 'stretch') return [W / w, H / h];
    if (fit === 'none') return [1, 1];
    return [Math.min(W / w, H / h), Math.min(W / w, H / h)];
  }

  /** A clip or media picture placed in the W × H frame like a clip on the timeline: fitted and upright. */
  private fitLayer(src: Layer, fit: string, W: number, H: number): Target {
    const rot90 = Math.abs(src.rotation) % 180 === 90;
    const [fx, fy] = src.fitBase ? Renderer.fitScale(fit, rot90 ? src.h : src.w, rot90 ? src.w : src.h, W, H) : [1, 1];
    const padded = src.tgt.width !== src.w || src.tgt.height !== src.h;
    return this.drawLayer(null, src.tgt, W, H, { y: src.dy, sx: fx * src.extraScale, sy: fy * src.extraScale, rot: (src.rotation * Math.PI) / 180, opacity: src.extraOpacity, edges: !padded });
  }

  /**
   * Evaluate a clip's composition at t up to node `id`, at the sequence's size × scale. The
   * caller owns the result; every other image goes back to the pool once nothing reads it.
   */
  evalComp(seq: Sequence, clip: Clip, comp: Comp, id: string, t: Time, scale: number): Target {
    const W = Math.max(2, Math.round(seq.settings.width * scale));
    const H = Math.max(2, Math.round(seq.settings.height * scale));
    const order = evalOrder(comp, id);
    const reads = new Map<string, number>();
    for (const nid of order) for (const src of Object.values(comp.nodes[nid].inputs)) if (src && comp.nodes[src]) reads.set(src, (reads.get(src) ?? 0) + 1);
    const results = new Map<string, Target | null>();
    // One target can be several nodes' image (a node passing its input through).
    const holders = new Map<Target, number>();
    const drop = (x: Target | null | undefined) => {
      if (!x) return;
      const n = (holders.get(x) ?? 1) - 1;
      if (n > 0) holders.set(x, n);
      else {
        holders.delete(x);
        this.pool.release(x);
      }
    };
    for (const nid of order) {
      const node = comp.nodes[nid];
      const input = (k: string) => {
        const src = node.inputs[k];
        return src ? (results.get(src) ?? null) : null;
      };
      let out = this.compNode(seq, clip, comp, node, input, t, scale, W, H);
      if (out && (out.width !== W || out.height !== H)) {
        // Effects that grow their image (a drop shadow) are cut back to the frame.
        const fitted = this.drawLayer(null, out, W, H, { edges: false });
        if (![...results.values()].includes(out)) this.pool.release(out);
        out = fitted;
      }
      results.set(nid, out);
      if (out) holders.set(out, (holders.get(out) ?? 0) + 1);
      for (const src of Object.values(node.inputs)) {
        if (!src || !reads.has(src)) continue;
        const n = reads.get(src)! - 1;
        reads.set(src, n);
        if (n === 0) drop(results.get(src));
      }
    }
    let final = results.get(id) ?? null;
    for (const x of holders.keys()) if (x !== final) this.pool.release(x);
    if (!final) {
      final = this.pool.get(W, H);
      final.clear();
    }
    return final;
  }

  /** A composition node's parameter at clip time `lt`. */
  private nodeParam(node: CompNode, key: string, lt: Time): never {
    const def = compNodeSpec(node)?.params.find((x) => x.key === key)?.default;
    const param = node.params[key];
    if (!param) return def as never;
    return (typeof param.value === 'number' ? evalParam(param as never, lt, def as number) : evalAny(param, lt, def)) as never;
  }

  /** The source second a media node shows at sequence time t: from its start offset, held on its last frame. */
  compMediaTime(clip: Clip, node: CompNode, t: Time, m: MediaItem): number {
    const lt = t - clip.start;
    const s = lt / FLICKS + Number(this.nodeParam(node, 'offset', lt) ?? 0);
    return Math.max(0, Math.min(s, Math.max(0, m.duration / FLICKS - 1e-3)));
  }

  /**
   * How a transform node's tracker moved its region since the reference frame, in output px
   * about the frame's centre: the clip's source motion carried through the way the
   * composition's clip node fits and turns the clip.
   */
  private compFollow(seq: Sequence, clip: Clip, comp: Comp, node: CompNode, t: Time, scale: number, W: number, H: number): Sim | null {
    const lt = t - clip.start;
    const id = String(this.nodeParam(node, 'tracker', lt) ?? '');
    const tracker = id ? clip.video?.trackers?.find((x) => x.id === id) : undefined;
    const m = tracker && clip.mediaId ? this.project?.media[clip.mediaId] : undefined;
    if (!tracker || !m?.video) return null;
    const motion = trackerMotion(tracker, Number(this.nodeParam(node, 'trackFrom', lt)) || 0, sourceFrame(this.sourceTime(clip, t, m), tracker.fps), m.video.height / m.video.width);
    if (!motion) return null;
    const clipNode = Object.values(comp.nodes).find((x) => x.type === 'clip');
    const rotation = m.video.rotation ?? 0;
    const rot90 = Math.abs(rotation) % 180 === 90;
    const mw = m.video.width * scale;
    const mh = m.video.height * scale;
    const [fx, fy] = Renderer.fitScale(String(clipNode?.params.fit?.value ?? 'fit'), rot90 ? mh : mw, rot90 ? mw : mh, W, H);
    // Frame-width units of the coded source → output px. Conjugating by a turn and a uniform
    // scale keeps the motion's own scale and turn and carries its move.
    const k = Math.sqrt(fx * fy) * mw;
    const r = (rotation * Math.PI) / 180;
    const c = Math.cos(r);
    const s = Math.sin(r);
    void seq;
    return { a: motion.a, b: motion.b, tx: k * (c * motion.tx - s * motion.ty), ty: k * (s * motion.tx + c * motion.ty) };
  }

  private compNode(seq: Sequence, clip: Clip, comp: Comp, node: CompNode, input: (k: string) => Target | null, t: Time, scale: number, W: number, H: number): Target | null {
    const gl = this.gl;
    const spec = compNodeSpec(node);
    if (!spec) return null;
    if (!node.enabled) {
      const k = spec.inputs[0]?.key;
      return k ? input(k) : null;
    }
    const lt = t - clip.start;
    const P = (k: string) => this.nodeParam(node, k, lt);
    const num = (k: string) => Number(P(k)) || 0;
    switch (node.type) {
      case 'output':
        return input('image');
      case 'clip': {
        const src = this.clipPicture(seq, clip, t, scale);
        if (!src) return null;
        const out = this.fitLayer(src, String(P('fit')), W, H);
        this.pool.release(src.tgt);
        return out;
      }
      case 'media': {
        const m = this.project?.media[String(P('media') ?? '')];
        if (!m || (m.kind !== 'video' && m.kind !== 'image')) return null;
        const w = Math.max(2, Math.round((m.video?.width ?? 1920) * scale));
        const h = Math.max(2, Math.round((m.video?.height ?? 1080) * scale));
        const key = `${clip.id}/${node.id}`;
        let tgt: Target | null = null;
        if (m.kind === 'image') {
          const st = this.still(m);
          if (st) tgt = this.importTex(st, w, h);
          else if (this.offline.has(this.stillPath(m))) tgt = this.offlineSlate(w, h, m.name, scale);
        } else if (this.offline.has(this.mediaPath(m))) tgt = this.offlineSlate(w, h, m.name, scale);
        else {
          const mt = this.compMediaTime(clip, node, t, m);
          const f = this.getReader(key, m)?.frameAt(mt, this.playing) ?? null;
          if (f) {
            tgt = this.importTex(this.uploadFrame(key, f), w, h, sourceColor(m.video));
            if (mt < f.start - 0.05 || mt >= f.end + 0.05) this.stats.missingFrames++;
            if (mt < f.start - 0.25 || mt >= f.end + 0.25) this.stats.wrongFrames++;
          } else {
            this.stats.missingFrames++;
            this.stats.wrongFrames++;
          }
        }
        if (!tgt) return null;
        const out = this.fitLayer({ tgt, w, h, rotation: m.video?.rotation ?? 0, fitBase: true, extraOpacity: 1, dy: 0, extraScale: 1 }, String(P('fit')), W, H);
        this.pool.release(tgt);
        return out;
      }
      case 'solid': {
        const out = this.pool.get(W, H);
        out.bind();
        const p = this.use('solid');
        gl.uniform4fv(p.u('u_color'), parseColor(String(P('color')), [0, 0, 0, 1]));
        this.draw();
        return out;
      }
      case 'text': {
        const style = { ...defaultTextStyle(String(P('text') ?? '')), size: Math.max(1, num('size')), color: String(P('color')), weight: P('bold') ? 700 : 400 };
        if (!style.text.trim()) return null;
        const r = renderText(style, scale, lt, clip.duration);
        const key = `comp:${clip.id}/${node.id}`;
        const stamp = `${JSON.stringify(style)}|${scale}|${r.width}x${r.height}`;
        let st = this.textTex.get(key);
        if (!st || st.stamp !== stamp) {
          if (!st) st = { tex: makeTexture(gl), w: 0, h: 0, premultiplied: false, stamp };
          gl.bindTexture(gl.TEXTURE_2D, st.tex);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, r.canvas);
          st.w = r.width;
          st.h = r.height;
          st.stamp = stamp;
          this.textTex.set(key, st);
        }
        const src = this.importTex(st, r.width, r.height);
        const out = this.drawLayer(null, src, W, H, { x: num('x') * scale, y: num('y') * scale + r.dy, sx: r.scale, sy: r.scale, opacity: r.opacity });
        this.pool.release(src);
        return out;
      }
      case 'transform': {
        const src = input('image');
        if (!src) return null;
        let x = num('x') * scale;
        let y = num('y') * scale;
        let s = num('scale') / 100;
        let rot = (num('rotation') * Math.PI) / 180;
        const follow = this.compFollow(seq, clip, comp, node, t, scale, W, H);
        if (follow) {
          // The position always follows; scale and turn only when asked.
          [x, y] = apply(follow, x, y);
          if (P('followScale')) s *= Math.hypot(follow.a, follow.b);
          if (P('followRotation')) rot += Math.atan2(follow.b, follow.a);
        }
        return this.drawLayer(null, src, W, H, { x, y, sx: s * (P('flipH') ? -1 : 1), sy: s * (P('flipV') ? -1 : 1), rot, opacity: num('opacity') / 100 });
      }
      case 'merge': {
        const bg = input('bg');
        const fg = input('fg');
        if (!fg) return bg;
        const mk = input('mask');
        const mask = mk
          ? this.pass(mk, 'compMask', (p) => {
              this.bindTex(p, 'u_mask', mk.tex, 1);
              gl.uniform1i(p.u('u_channel'), 0);
              gl.uniform1i(p.u('u_invert'), P('invertMask') ? 1 : 0);
              gl.uniform1i(p.u('u_mode'), 0);
            })
          : null;
        const s = num('scale') / 100;
        const out = this.drawLayer(bg, fg, W, H, { x: num('x') * scale, y: num('y') * scale, sx: s, sy: s, rot: (num('rotation') * Math.PI) / 180, opacity: num('opacity') / 100, mode: blendIndex[String(P('blend'))] ?? 0, mask: mask?.tex });
        this.pool.release(mask);
        return out;
      }
      case 'shape': {
        const out = this.pool.get(W, H);
        out.bind();
        const p = this.use('compShape');
        const hw = Math.max(0, num('width')) * scale * 0.5;
        const hh = Math.max(0, num('height')) * scale * 0.5;
        gl.uniform2f(p.u('u_outSize'), W, H);
        gl.uniform2f(p.u('u_center'), num('x') * scale, num('y') * scale);
        gl.uniform2f(p.u('u_half'), hw, hh);
        gl.uniform1f(p.u('u_rot'), (num('rotation') * Math.PI) / 180);
        gl.uniform1f(p.u('u_round'), (Math.max(0, Math.min(100, num('roundness'))) / 100) * Math.min(hw, hh));
        gl.uniform1f(p.u('u_feather'), Math.max(0, num('feather')) * scale);
        gl.uniform1i(p.u('u_ellipse'), P('shape') === 'ellipse' ? 1 : 0);
        gl.uniform1i(p.u('u_invert'), P('invert') ? 1 : 0);
        gl.uniform4fv(p.u('u_color'), parseColor(String(P('color')), [1, 1, 1, 1]));
        this.draw();
        return out;
      }
      case 'matte': {
        const img = input('image');
        const mk = input('mask');
        if (!img || !mk) return img;
        return this.pass(img, 'compMask', (p) => {
          this.bindTex(p, 'u_mask', mk.tex, 1);
          gl.uniform1i(p.u('u_channel'), P('channel') === 'luma' ? 1 : 0);
          gl.uniform1i(p.u('u_invert'), P('invert') ? 1 : 0);
          gl.uniform1i(p.u('u_mode'), 1);
        });
      }
      case 'effect': {
        const src = input('image');
        if (!src || !node.effect) return src;
        return this.effect(src, { id: node.id, type: node.effect, enabled: true, params: node.params }, lt, scale, t);
      }
    }
    return null;
  }

  /** A grade node with its window where its tracker has it at sequence time `t`. */
  nodeAt(clip: Clip, node: GradeNode, t: Time): GradeNode {
    if (!node.window.follow || !this.project || !clip.mediaId) return node;
    const m = this.project.media[clip.mediaId];
    if (!m?.video) return node;
    const w = followedWindow(node.window, clip.video?.trackers, this.sourceTime(clip, t, m), m.video.height / m.video.width);
    return w === node.window ? node : { ...node, window: w };
  }

  gradeNode(src: Target, node: GradeNode, showMask: boolean): Target {
    const gl = this.gl;
    return this.pass(src, 'grade', (p) => {
      const hasCurves = node.curves.master.length + node.curves.r.length + node.curves.g.length + node.curves.b.length > 0;
      gl.uniform1i(p.u('u_hasCurves'), hasCurves ? 1 : 0);
      if (hasCurves) {
        const key = JSON.stringify(node.curves);
        const tex = this.curves(key, () => {
          const r = sampleCurve(node.curves.r);
          const g = sampleCurve(node.curves.g);
          const b = sampleCurve(node.curves.b);
          const m = sampleCurve(node.curves.master);
          const d = new Float32Array(256 * 4);
          for (let i = 0; i < 256; i++) d.set([r[i], g[i], b[i], m[i]], i * 4);
          return d;
        });
        this.bindTex(p, 'u_curves', tex, 1);
      }
      const hasH = node.hueVsSat.length + node.hueVsHue.length + node.lumVsSat.length > 0;
      gl.uniform1i(p.u('u_hasHCurves'), hasH ? 1 : 0);
      if (hasH) {
        const key = JSON.stringify([node.hueVsSat, node.hueVsHue, node.lumVsSat]);
        const tex = this.curves(key, () => {
          const a = sampleCurve(node.hueVsSat, 256, { periodic: true, neutral: 0.5 });
          const b = sampleCurve(node.hueVsHue, 256, { periodic: true, neutral: 0.5 });
          const c = sampleCurve(node.lumVsSat, 256, { neutral: 0.5 });
          const d = new Float32Array(256 * 4);
          for (let i = 0; i < 256; i++) d.set([a[i], b[i], c[i], 1], i * 4);
          return d;
        });
        this.bindTex(p, 'u_hcurves', tex, 2);
      }
      const lut = node.lut?.path ? this.lut(node.lut.path) : null;
      gl.uniform1i(p.u('u_hasLut'), lut ? 1 : 0);
      if (lut) {
        this.bindTex(p, 'u_lut', lut.tex, 3, gl.TEXTURE_3D);
        gl.uniform1f(p.u('u_lutSize'), lut.size);
        gl.uniform1f(p.u('u_lutMix'), (node.lut!.intensity ?? 100) / 100);
      }
      gl.uniform1f(p.u('u_exposure'), node.exposure);
      gl.uniform1f(p.u('u_contrast'), node.contrast);
      gl.uniform1f(p.u('u_pivot'), node.pivot);
      gl.uniform1f(p.u('u_saturation'), node.saturation);
      gl.uniform1f(p.u('u_vibrance'), node.vibrance);
      gl.uniform2f(p.u('u_wb'), node.temperature, node.tint);
      gl.uniform4f(p.u('u_tone'), node.highlights, node.shadows, node.whites, node.blacks);
      const v = (x: { r: number; g: number; b: number; y: number }) => [x.r, x.g, x.b, x.y] as const;
      gl.uniform4f(p.u('u_lift'), ...v(node.lift));
      gl.uniform4f(p.u('u_gamma'), ...v(node.gamma));
      gl.uniform4f(p.u('u_gain'), ...v(node.gain));
      gl.uniform4f(p.u('u_offset'), ...v(node.offset));
      gl.uniform1f(p.u('u_mix'), node.mix);
      const q = node.qualifier;
      gl.uniform1i(p.u('u_qual'), q.enabled ? 1 : 0);
      gl.uniform4f(p.u('u_qHue'), (((q.hueCenter % 360) + 360) % 360) / 360, q.hueWidth / 360, q.hueSoft / 360, q.invert ? 1 : 0);
      gl.uniform4f(p.u('u_qSatLum'), q.satLow, q.satHigh, q.lumLow, q.lumHigh);
      gl.uniform1f(p.u('u_qSoft'), q.soft);
      const wdw = node.window;
      gl.uniform1i(p.u('u_win'), wdw.enabled ? (wdw.shape === 'ellipse' ? 1 : 2) : 0);
      gl.uniform4f(p.u('u_winRect'), wdw.x, wdw.y, wdw.w, wdw.h);
      gl.uniform3f(p.u('u_winParams'), (wdw.rotation * Math.PI) / 180, wdw.feather, wdw.invert ? 1 : 0);
      gl.uniform2f(p.u('u_aspect'), src.width, src.height);
      gl.uniform1i(p.u('u_showMask'), showMask ? 1 : 0);
    });
  }

  private blur(src: Target, radius: number, dims: 'both' | 'h' | 'v' = 'both'): Target {
    if (radius < 0.5) return src;
    const gl = this.gl;
    // Downsample for large radii to keep the tap count bounded.
    let cur = src;
    let factor = 1;
    while (radius / factor > 48 && cur.width > 8 && cur.height > 8) {
      const down = this.pass(cur, 'copy', () => undefined, [Math.max(1, cur.width >> 1), Math.max(1, cur.height >> 1)]);
      if (cur !== src) this.pool.release(cur);
      cur = down;
      factor *= 2;
    }
    const sigma = radius / factor / 2;
    const taps = Math.min(64, Math.ceil((sigma * 3) / 2));
    const run = (s: Target, dx: number, dy: number) =>
      this.pass(s, 'blur', (p) => {
        gl.uniform2f(p.u('u_dir'), dx / s.width, dy / s.height);
        gl.uniform1f(p.u('u_sigma'), Math.max(sigma, 0.5));
        gl.uniform1i(p.u('u_taps'), taps);
      });
    let out = cur;
    if (dims !== 'v') {
      const h = run(out, 1, 0);
      if (out !== src) this.pool.release(out);
      out = h;
    }
    if (dims !== 'h') {
      const v = run(out, 0, 1);
      if (out !== src) this.pool.release(out);
      out = v;
    }
    if (factor > 1) {
      const up = this.pass(out, 'copy', () => undefined, [src.width, src.height]);
      this.pool.release(out);
      out = up;
    }
    return out;
  }

  private effect(src: Target, fx: Effect, lt: Time, scale: number, t: Time, srcT?: number): Target {
    const spec = EFFECT_MAP[fx.type];
    if (!spec || spec.target !== 'video') return src;
    const gl = this.gl;
    const P = (k: string) => {
      const def = spec.params.find((x) => x.key === k)?.default;
      const param = fx.params[k];
      if (!param) return def as number;
      return typeof param.value === 'number' ? evalParam(param as never, lt, def as number) : (evalAny(param, lt, def) as never);
    };
    const pixel = (kind: number, a: number[] = [0, 0, 0, 0], b: number[] = [0, 0, 0, 0], c: number[] = [0, 0, 0, 0]) =>
      this.pass(src, 'pixel', (p) => {
        gl.uniform1i(p.u('u_kind'), kind);
        gl.uniform4fv(p.u('u_a'), a);
        gl.uniform4fv(p.u('u_b'), b);
        gl.uniform4fv(p.u('u_c'), c);
        gl.uniform2f(p.u('u_size'), src.width, src.height);
        gl.uniform1f(p.u('u_time'), t / FLICKS);
      });
    const col = (k: string) => parseColor(P(k) as unknown as string);
    switch (fx.type) {
      case 'aiMask': {
        const path = String(fx.params.mask?.value ?? '');
        if (!path || srcT == null) return src;
        const mt = this.maskAt(path, srcT, false);
        if (!mt || mt === 'missing') return src;
        let m = this.pool.get(src.width, src.height);
        m.bind();
        const cp = this.use('copy');
        this.bindTex(cp, 'u_src', mt.tex, 0);
        this.draw();
        // Feather and choke in source pixels: blur the mask, then move and soften its edge.
        const choke = (P('choke') as number) * scale;
        const feather = Math.max(0.5, (P('feather') as number) * scale);
        const R = Math.max(1, Math.abs(choke), feather);
        if (R > 1) {
          const b = this.blur(m, R);
          this.pool.release(m);
          m = b;
        }
        const level = 0.5 + choke / (2 * R);
        const soft = Math.min(0.5, feather / (4 * R));
        const mode = { subject: 0, background: 1, matte: 2 }[String(P('output'))] ?? 0;
        const out = this.pass(src, 'matte', (p) => {
          this.bindTex(p, 'u_mask', m.tex, 1);
          gl.uniform1f(p.u('u_lo'), level - soft);
          gl.uniform1f(p.u('u_hi'), level + soft);
          gl.uniform1i(p.u('u_mode'), mode);
        });
        this.pool.release(m);
        return out;
      }
      case 'brightnessContrast':
        return pixel(1, [P('brightness'), P('contrast'), 0, 0]);
      case 'hueSaturation':
        return pixel(2, [P('hue'), P('saturation'), P('lightness'), 0]);
      case 'blackWhite':
        return pixel(3, [P('amount'), 0, 0, 0], [P('red'), P('green'), P('blue'), 0]);
      case 'invert':
        return pixel(4, [P('amount'), 0, 0, 0]);
      case 'posterize':
        return pixel(5, [P('levels'), 0, 0, 0]);
      case 'tint':
        return pixel(6, [P('amount'), 0, 0, 0], col('black'), col('white'));
      case 'levels':
        return pixel(7, [P('inBlack'), P('inWhite'), P('gamma'), 0], [P('outBlack'), P('outWhite'), 0, 0]);
      case 'vignette':
        return pixel(8, [P('amount'), P('size'), P('feather'), P('roundness')]);
      case 'chromaKey':
        return pixel(9, [P('similarity'), P('smoothness'), P('spill'), P('showMatte') ? 1 : 0], col('key'));
      case 'lumaKey':
        return pixel(10, [P('threshold'), P('softness'), P('invert') ? 1 : 0, 0]);
      case 'grain':
        return pixel(11, [P('amount'), P('size') * scale, P('color'), 0]);
      case 'edgeFeather':
        return pixel(13, [P('amount') * scale, 0, 0, 0]);
      case 'colorBalance':
        return pixel(14, [P('sr'), P('sg'), P('sb'), 0], [P('mr'), P('mg'), P('mb'), 0], [P('hr'), P('hg'), P('hb'), 0]);
      case 'sepia':
        return pixel(15, [P('amount'), 0, 0, 0]);
      case 'threshold':
        return pixel(16, [P('level'), 0, 0, 0]);
      case 'pixelate':
        return pixel(20, [P('size') * scale, 0, 0, 0]);
      case 'mirror':
        return pixel(21, [P('horizontal') ? 1 : 0, P('vertical') ? 1 : 0, 0, 0]);
      case 'lensDistortion':
        return pixel(22, [P('amount'), 0, 0, 0]);
      case 'stabilize': {
        if (srcT == null) return src;
        const r = stabilizeCorrection(fx.params);
        if (!r) return src;
        // Frames outside the analysis (the clip was lengthened) hold the nearest analyzed warp.
        const k = Math.max(0, Math.min(r.m.poses.length - 1, Math.floor(srcT * r.m.fps + 1e-4) - r.m.first));
        const [b, c] = textureWarp(r.c, k, r.m.aspect);
        return pixel(23, [0, 0, 0, 0], [...b, 0], [...c, 0]);
      }
      case 'gaussianBlur':
        return this.blur(src, P('radius') * scale, (P('dims') as unknown as 'both') ?? 'both');
      case 'directionalBlur': {
        const a = (P('angle') * Math.PI) / 180;
        const len = P('length') * scale;
        return this.pass(src, 'mblur', (p) => {
          gl.uniform1i(p.u('u_kind'), 0);
          gl.uniform2f(p.u('u_vec'), (Math.cos(a) * len) / src.width, (Math.sin(a) * len) / src.height);
          gl.uniform1f(p.u('u_amount'), 0);
        });
      }
      case 'zoomBlur':
        return this.pass(src, 'mblur', (p) => {
          gl.uniform1i(p.u('u_kind'), 1);
          gl.uniform2f(p.u('u_vec'), 0.5 + P('cx') / 2, 0.5 + P('cy') / 2);
          gl.uniform1f(p.u('u_amount'), P('amount') / 200);
        });
      case 'sharpen': {
        const b = this.blur(src, Math.max(0.6, P('radius') * scale) * 2);
        const out = this.pass(src, 'combine', (p) => {
          this.bindTex(p, 'u_blur', b.tex, 1);
          gl.uniform1i(p.u('u_kind'), 0);
          gl.uniform4f(p.u('u_a'), P('amount'), 0, 0, 0);
        });
        if (b !== src) this.pool.release(b);
        return out;
      }
      case 'glow': {
        const bright = this.pass(src, 'bright', (p) => gl.uniform1f(p.u('u_threshold'), P('threshold')));
        const b = this.blur(bright, P('radius') * scale);
        if (b !== bright) this.pool.release(bright);
        const out = this.pass(src, 'combine', (p) => {
          this.bindTex(p, 'u_blur', b.tex, 1);
          gl.uniform1i(p.u('u_kind'), 1);
          gl.uniform4f(p.u('u_a'), P('intensity'), 0, 0, 0);
        });
        this.pool.release(b);
        return out;
      }
      case 'dropShadow': {
        // Shadow needs room outside the layer: pad the target.
        const pad = Math.ceil((P('distance') + P('softness') * 2) * scale) + 2;
        const padded = this.pool.get(src.width + pad * 2, src.height + pad * 2);
        padded.clear();
        this.compositeRaw(padded, src, pad, pad);
        const b = this.blur(padded, P('softness') * scale);
        const a = (P('angle') * Math.PI) / 180;
        const d = P('distance') * scale;
        const c = col('color');
        const out = this.pass(padded, 'combine', (p) => {
          this.bindTex(p, 'u_blur', b.tex, 1);
          gl.uniform1i(p.u('u_kind'), 2);
          gl.uniform4f(p.u('u_color'), c[0], c[1], c[2], (P('opacity') / 100) * c[3]);
          gl.uniform2f(p.u('u_offset'), (Math.cos(a) * d) / padded.width, (Math.sin(a) * d) / padded.height);
        });
        if (b !== padded) this.pool.release(b);
        this.pool.release(padded);
        // crop back to original size would lose the shadow; keep padded size (layer grows).
        return out;
      }
      case 'lut': {
        const path = P('file') as unknown as string;
        if (!path) return src;
        const lut = this.lut(path);
        if (!lut) return src;
        const node = { ...LUT_NODE, lut: { path, name: '', intensity: P('intensity') } };
        return this.gradeNode(src, node, false);
      }
    }
    return src;
  }

  /** Copy src into dst at a pixel offset (no blending). */
  private compositeRaw(dst: Target, src: Target, x: number, y: number) {
    const gl = this.gl;
    dst.bind();
    gl.viewport(x, y, src.width, src.height);
    const p = this.use('copy');
    this.bindTex(p, 'u_src', src.tex, 0);
    this.draw();
  }

  /** Composite a processed layer onto acc (ping-pong) using the clip's transform. */
  private compositeLayer(acc: Target, src: Layer, clip: Clip, lt: Time, scale: number, seq: Sequence, blend?: number, opacityOverride?: number): Target {
    const gl = this.gl;
    const v = clip.video!;
    const tr = v.transform;
    const W = acc.width;
    const H = acc.height;
    // natural layer size (processed target may be padded, e.g. drop shadow)
    const padX = (src.tgt.width - src.w) / 2;
    const padY = (src.tgt.height - src.h) / 2;
    const rot90 = Math.abs(src.rotation) % 180 === 90;
    const nw = rot90 ? src.h : src.w;
    const nh = rot90 ? src.w : src.h;
    let fx = 1;
    let fy = 1;
    if (src.fitBase) {
      const mode = v.fit;
      if (mode === 'fit') fx = fy = Math.min(W / nw, H / nh);
      else if (mode === 'fill') fx = fy = Math.max(W / nw, H / nh);
      else if (mode === 'stretch') {
        fx = W / nw;
        fy = H / nh;
      } else fx = fy = 1;
    }
    const s = (evalParam(tr.scale, lt, 100) / 100) * src.extraScale;
    const sx = fx * s * (evalParam(tr.scaleX, lt, 100) / 100) * (tr.flipH ? -1 : 1);
    const sy = fy * s * (evalParam(tr.scaleY, lt, 100) / 100) * (tr.flipV ? -1 : 1);
    const rot = ((evalParam(tr.rotation, lt, 0) + src.rotation) * Math.PI) / 180;
    const px = evalParam(tr.x, lt, 0) * scale;
    const py = evalParam(tr.y, lt, 0) * scale + src.dy;
    const ax = evalParam(tr.anchorX, lt, 0) * scale;
    const ay = evalParam(tr.anchorY, lt, 0) * scale;
    // forward: out = P + R * S * (src - A) ; with metadata rotation applied to the source first
    const c = Math.cos(rot);
    const sn = Math.sin(rot);
    // inverse: src = A + S^-1 * R^-1 * (out - P)
    const isx = 1 / (sx || 1e-6);
    const isy = 1 / (sy || 1e-6);
    // R^-1 = [c sn; -sn c]
    const m00 = isx * c;
    const m01 = isx * sn;
    const m10 = -isy * sn;
    const m11 = isy * c;
    const tx = ax - (m00 * px + m01 * py);
    const ty = ay - (m10 * px + m11 * py);
    // column-major mat3
    const inv = new Float32Array([m00, m10, 0, m01, m11, 0, tx, ty, 1]);
    const crop = [evalParam(tr.cropLeft, lt, 0), evalParam(tr.cropTop, lt, 0), evalParam(tr.cropRight, lt, 0), evalParam(tr.cropBottom, lt, 0)].map((x) => Math.min(1, Math.max(0, x / 100)));
    // crop is relative to the natural (unpadded) image: convert to padded target fractions
    const cw = src.tgt.width;
    const ch = src.tgt.height;
    const cropPad = padX || padY ? [(padX + crop[0] * src.w) / cw, (padY + crop[1] * src.h) / ch, (padX + crop[2] * src.w) / cw, (padY + crop[3] * src.h) / ch] : crop;
    const anyCrop = crop.some((x) => x > 0);
    // Before binding the output: feathering the mask renders through other targets and programs.
    const mask = this.layerMask(clip, W, H, scale);
    const out = this.pool.get(W, H);
    out.bind();
    const p = this.use('layer');
    this.bindTex(p, 'u_dst', acc.tex, 0);
    this.bindTex(p, 'u_src', src.tgt.tex, 1);
    gl.uniformMatrix3fv(p.u('u_inv'), false, inv);
    gl.uniform2f(p.u('u_outSize'), W, H);
    gl.uniform2f(p.u('u_srcSize'), cw, ch);
    gl.uniform4fv(p.u('u_crop'), anyCrop ? cropPad : padX || padY ? [-1, -1, -1, -1] : [0, 0, 0, 0]);
    const opacity = opacityOverride ?? (evalParam(v.opacity, lt, 100) / 100) * src.extraOpacity;
    gl.uniform1f(p.u('u_opacity'), Math.max(0, Math.min(1, opacity)));
    gl.uniform1i(p.u('u_mode'), blend ?? blendIndex[v.blendMode] ?? 0);
    gl.uniform1f(p.u('u_feather'), 0);
    this.bindTex(p, 'u_mask', mask?.tex ?? src.tgt.tex, 2);
    gl.uniform1i(p.u('u_hasMask'), mask ? 1 : 0);
    gl.uniform1i(p.u('u_maskInvert'), mask?.invert ? 1 : 0);
    gl.uniform1f(p.u('u_maskDensity'), mask?.density ?? 1);
    this.draw();
    if (mask?.owned) this.pool.release(mask.owned);
    void seq;
    return out;
  }

  // ─── sequence ────────────────────────────────────────────────────────────

  /**
   * Render `seq` at time t into a new target sized seq × scale. Caller owns the target
   * (release via releaseTarget()).
   */
  renderSequence(seq: Sequence, t: Time, scale: number, depth = 0): Target {
    const gl = this.gl;
    const W = Math.max(2, Math.round(seq.settings.width * scale));
    const H = Math.max(2, Math.round(seq.settings.height * scale));
    let acc = this.pool.get(W, H);
    const bg = depth === 0 ? parseColor(seq.settings.background, [0, 0, 0, 1]) : [0, 0, 0, 0];
    acc.clear(bg[0] * bg[3], bg[1] * bg[3], bg[2] * bg[3], bg[3]);
    if (depth > 8) return acc;
    const clipsByTrack = new Map<string, Clip[]>();
    for (const c of Object.values(seq.clips)) {
      const list = clipsByTrack.get(c.trackId);
      if (list) list.push(c);
      else clipsByTrack.set(c.trackId, [c]);
    }
    const transitionsByTrack = new Map<string, Transition[]>();
    for (const tr of Object.values(seq.transitions)) {
      const list = transitionsByTrack.get(tr.trackId) ?? [];
      list.push(tr);
      transitionsByTrack.set(tr.trackId, list);
    }
    const anySolo = seq.videoTracks.some((tk) => tk.solo);
    if (depth === 0 && this.playing) this.preroll(seq, t, clipsByTrack, transitionsByTrack, anySolo);
    for (const track of seq.videoTracks) {
      if (track.muted || (anySolo && !track.solo)) continue;
      const clips = clipsByTrack.get(track.id);
      if (!clips) continue;
      // transition?
      const trs = transitionsByTrack.get(track.id) ?? [];
      const active = trs.find((tr) => {
        const r = transitionRange(tr);
        return t >= r.start && t < r.end;
      });
      if (active) {
        const next = this.renderTransition(acc, seq, active, t, scale, depth);
        if (next !== acc) {
          this.pool.release(acc);
          acc = next;
        }
        continue;
      }
      const clip = clips.find((c) => c.enabled && c.start <= t && t < clipEnd(c));
      if (!clip || !clip.video) continue;
      this.stats.layers++;
      const lt = t - clip.start;
      if (clip.type === 'adjustment') {
        const next = this.applyAdjustment(acc, clip, lt, scale, t);
        if (next !== acc) {
          this.pool.release(acc);
          acc = next;
        }
        continue;
      }
      const src = this.clipSource(seq, clip, t, scale);
      if (!src) continue;
      const next = this.compositeLayer(acc, src, clip, lt, scale, seq);
      this.pool.release(src.tgt);
      this.pool.release(acc);
      acc = next;
    }
    void gl;
    return acc;
  }

  /**
   * While playing, open and seek the decoder of every video clip that starts showing within the
   * next 1.5 s, so its first frame is ready when it's needed. A transition shows its incoming
   * clip before the clip starts; without this its side was empty (black) or showed the frame
   * the clip was last viewed at, for the frames its decoder took to catch up.
   */
  private preroll(seq: Sequence, t: Time, clipsByTrack: Map<string, Clip[]>, transitionsByTrack: Map<string, Transition[]>, anySolo: boolean) {
    const project = this.project!;
    const ahead = Math.round(1.5 * FLICKS);
    for (const track of seq.videoTracks) {
      if (track.muted || (anySolo && !track.solo)) continue;
      const shows = new Map<string, Time>();
      for (const c of clipsByTrack.get(track.id) ?? []) shows.set(c.id, c.start);
      for (const tr of transitionsByTrack.get(track.id) ?? []) {
        const r = transitionRange(tr);
        for (const id of [tr.fromClipId, tr.toClipId]) if (id && shows.has(id)) shows.set(id, Math.min(shows.get(id)!, r.start));
      }
      for (const c of clipsByTrack.get(track.id) ?? []) {
        const from = shows.get(c.id)!;
        if (from <= t || from > t + ahead || !c.enabled || c.type !== 'media' || !c.mediaId || c.video?.comp?.enabled) continue;
        const m = project.media[c.mediaId];
        if (m?.kind !== 'video' || this.offline.has(this.mediaPath(m))) continue;
        // Asking for the first frame starts the seek and decodes a few frames ahead, then waits.
        this.getReader(c.id, m)?.frameAt(this.sourceTime(c, from, m), true);
      }
    }
  }

  private applyAdjustment(acc: Target, clip: Clip, lt: Time, scale: number, t: Time): Target {
    let cur = acc;
    if (clip.video!.grade.enabled)
      for (const node of clip.video!.grade.nodes) {
        if (!node.enabled) continue;
        const n = this.gradeNode(cur, node, false);
        if (cur !== acc) this.pool.release(cur);
        cur = n;
      }
    for (const fx of clip.video!.effects) {
      if (!fx.enabled) continue;
      const n = this.effect(cur, fx, lt, scale, t);
      if (n !== cur) {
        if (cur !== acc) this.pool.release(cur);
        cur = n;
      }
    }
    if (cur === acc) return acc;
    const opacity = evalParam(clip.video!.opacity, lt, 100) / 100;
    const mask = this.layerMask(clip, acc.width, acc.height, scale);
    if (opacity >= 0.999 && !mask) return cur;
    // mix(acc, adjusted, opacity × mask)
    const out = this.pool.get(acc.width, acc.height);
    out.bind();
    const p = this.use('maskmix');
    this.bindTex(p, 'u_from', acc.tex, 0);
    this.bindTex(p, 'u_to', cur.tex, 1);
    this.bindTex(p, 'u_mask', mask?.tex ?? acc.tex, 2);
    this.gl.uniform1i(p.u('u_hasMask'), mask ? 1 : 0);
    this.gl.uniform1i(p.u('u_maskInvert'), mask?.invert ? 1 : 0);
    this.gl.uniform1f(p.u('u_maskDensity'), mask?.density ?? 1);
    this.gl.uniform1f(p.u('u_p'), Math.max(0, Math.min(1, opacity)));
    this.draw();
    if (mask?.owned) this.pool.release(mask.owned);
    this.pool.release(cur);
    return out;
  }

  private renderTransition(acc: Target, seq: Sequence, tr: Transition, t: Time, scale: number, depth: number): Target {
    const gl = this.gl;
    const r = transitionRange(tr);
    const x = Math.min(1, Math.max(0, (t - r.start) / Math.max(1, tr.duration)));
    const p = tr.easing === 'hold' ? x : ease(tr.easing, x);
    const layerFor = (clipId: string | null): Target => {
      const empty = this.pool.get(acc.width, acc.height);
      empty.clear();
      if (!clipId) return empty;
      const clip = seq.clips[clipId];
      if (!clip || !clip.video || !clip.enabled) return empty;
      const src = this.clipSource(seq, clip, t, scale);
      if (!src) return empty;
      const out = this.compositeLayer(empty, src, clip, t - clip.start, scale, seq, 0);
      this.pool.release(src.tgt);
      this.pool.release(empty);
      return out;
    };
    const a = layerFor(tr.fromClipId);
    const b = layerFor(tr.toClipId);
    const kind = transitionIndex[tr.kind] ?? 0;
    if (kind === 10) {
      for (const x of [a, b]) {
        gl.bindTexture(gl.TEXTURE_2D, x.tex);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      }
    }
    const mixed = this.pool.get(acc.width, acc.height);
    mixed.bind();
    const prog = this.use('transition');
    this.bindTex(prog, 'u_from', a.tex, 0);
    this.bindTex(prog, 'u_to', b.tex, 1);
    gl.uniform1f(prog.u('u_p'), p);
    gl.uniform1i(prog.u('u_kind'), kind);
    gl.uniform4fv(prog.u('u_color'), tr.kind === 'dipWhite' ? [1, 1, 1, 1] : [0, 0, 0, 1]);
    gl.uniform1f(prog.u('u_soft'), 0.08);
    gl.uniform2f(prog.u('u_aspect'), acc.width, acc.height);
    this.draw();
    if (kind === 10) {
      for (const x of [a, b]) {
        gl.bindTexture(gl.TEXTURE_2D, x.tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      }
    }
    this.pool.release(a);
    this.pool.release(b);
    // composite the mixed track over acc (normal blend)
    const out = this.pool.get(acc.width, acc.height);
    out.bind();
    const lp = this.use('layer');
    this.bindTex(lp, 'u_dst', acc.tex, 0);
    this.bindTex(lp, 'u_src', mixed.tex, 1);
    gl.uniformMatrix3fv(lp.u('u_inv'), false, new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]));
    gl.uniform2f(lp.u('u_outSize'), acc.width, acc.height);
    gl.uniform2f(lp.u('u_srcSize'), acc.width, acc.height);
    gl.uniform4f(lp.u('u_crop'), -1, -1, -1, -1);
    gl.uniform1f(lp.u('u_opacity'), 1);
    gl.uniform1i(lp.u('u_mode'), 0);
    gl.uniform1f(lp.u('u_feather'), 0);
    this.draw();
    this.pool.release(mixed);
    void depth;
    return out;
  }

  releaseTarget(t: Target) {
    this.pool.release(t);
  }

  /** Wait until every video clip visible at t has its exact frame decoded (export). */
  async prepare(seq: Sequence, t: Time, timeoutMs = 20000): Promise<void> {
    const started = performance.now();
    const project = this.project!;
    const visit = async (s: Sequence, tt: Time, depth: number) => {
      if (depth > 8) return;
      const times = [tt];
      for (const c of Object.values(s.clips)) {
        // include clips needed by transitions
        const inTransition = Object.values(s.transitions).some((tr) => {
          const r = transitionRange(tr);
          return tt >= r.start && tt < r.end && (tr.fromClipId === c.id || tr.toClipId === c.id);
        });
        if (!inTransition && !(c.start <= tt && tt < clipEnd(c))) continue;
        if (c.type === 'nested' && c.sequenceId && project.sequences[c.sequenceId]) {
          await visit(project.sequences[c.sequenceId], c.in + (tt - c.start) * c.speed, depth + 1);
          continue;
        }
        // Photo rasters arrive from the main thread; wait for any this frame shows.
        for (const id of [c.type === 'raster' ? c.raster?.id : undefined, c.video?.mask?.enabled ? c.video.mask.raster.id : undefined]) {
          while (id && c.enabled && !this.rasters.has(id)) {
            if (performance.now() - started > timeoutMs) throw new Error(`Timed out loading the pixels of "${c.name}"`);
            await sleep(5);
          }
        }
        // Media its composition plays.
        const comp = c.video?.comp;
        const out = comp?.enabled && c.enabled ? outputNode(comp) : undefined;
        for (const nid of out ? evalOrder(comp!, out.id) : []) {
          const node = comp!.nodes[nid];
          const nm = node.type === 'media' && node.enabled ? project.media[String(node.params.media?.value ?? '')] : undefined;
          if (!nm) continue;
          if (nm.kind === 'image') {
            while (!this.still(nm) && !this.offline.has(this.stillPath(nm))) {
              if (performance.now() - started > timeoutMs) throw new Error(`Timed out loading ${nm.name}`);
              await sleep(5);
            }
            continue;
          }
          if (nm.kind !== 'video') continue;
          const nt = this.compMediaTime(c, node, tt, nm);
          for (;;) {
            if (this.offline.has(this.mediaPath(nm))) break;
            const reader = this.getReader(`${c.id}/${node.id}`, nm);
            const f = reader?.frameAt(nt, true);
            if (f && (covers(f, nt) || (nt >= f.start && reader!.exhausted))) break;
            if (performance.now() - started > timeoutMs) throw new Error(`Timed out decoding "${nm.name}" at ${nt.toFixed(3)}s`);
            await sleep(2);
          }
        }
        if (c.type !== 'media' || !c.mediaId || !c.video) continue;
        const m = project.media[c.mediaId];
        if (!m) continue;
        if (m.kind === 'image') {
          while (!this.still(m) && !this.offline.has(this.stillPath(m))) {
            if (performance.now() - started > timeoutMs) throw new Error(`Timed out loading ${m.name}`);
            await sleep(5);
          }
          continue;
        }
        const srcT = this.sourceTime(c, tt, m);
        for (;;) {
          if (this.offline.has(this.mediaPath(m))) break;
          const reader = this.getReader(c.id, m);
          const f = reader?.frameAt(srcT, true);
          // Past the last frame (the container can outlast the video), the last frame is right.
          if (f && (covers(f, srcT) || (srcT >= f.start && reader!.exhausted))) break;
          if (performance.now() - started > timeoutMs) throw new Error(`Timed out decoding "${m.name}" at ${srcT.toFixed(3)}s`);
          await sleep(2);
        }
        for (const fx of c.video.effects) {
          const path = fx.enabled && fx.type === 'aiMask' ? String(fx.params.mask?.value ?? '') : '';
          if (!path) continue;
          while (!this.maskReady(path, srcT)) {
            if (performance.now() - started > timeoutMs) throw new Error(`Timed out loading the subject mask of "${m.name}"`);
            await sleep(2);
          }
        }
      }
      void times;
    };
    for (const c of [t]) await visit(seq, c, 0);
    // fonts / LUTs referenced by grades
    for (const c of Object.values(seq.clips)) {
      if (!(c.start <= t && t < clipEnd(c)) || !c.video) continue;
      const paths = c.video.grade.nodes.map((n) => n.lut?.path ?? '');
      // LUT effects, on the clip and in its composition.
      for (const fx of [...c.video.effects, ...Object.values(c.video.comp?.enabled ? c.video.comp.nodes : {}).map((n) => ({ type: n.effect, enabled: n.enabled && n.type === 'effect', params: n.params }))])
        if (fx.enabled && fx.type === 'lut') paths.push(String(fx.params.file?.value ?? ''));
      for (const path of paths) while (path && (this.luts.get(path) === 'loading' || !this.luts.has(path))) {
        this.lut(path);
        if (performance.now() - started > timeoutMs) break;
        await sleep(5);
      }
    }
  }

  // ─── output ──────────────────────────────────────────────────────────────

  /** Draw a target into the canvas with viewer zoom/pan. Returns the frame rect in canvas px. */
  present(src: Target, view: ViewParams, seqW: number, seqH: number): { x: number; y: number; w: number; h: number } {
    const gl = this.gl;
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    let w: number;
    let h: number;
    if (!view.zoom) {
      const s = Math.min(cw / seqW, ch / seqH);
      w = seqW * s;
      h = seqH * s;
    } else {
      w = seqW * view.zoom;
      h = seqH * view.zoom;
    }
    const x = (cw - w) / 2 + view.panX;
    const y = (ch - h) / 2 + view.panY;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, cw, ch);
    const p = this.use('present');
    this.bindTex(p, 'u_src', src.tex, 0);
    gl.uniform4f(p.u('u_rect'), x, y, w, h);
    gl.uniform2f(p.u('u_canvas'), cw, ch);
    gl.uniform4f(p.u('u_bg'), 0.055, 0.058, 0.066, 1);
    gl.uniform1i(p.u('u_checker'), view.checker ? 1 : 0);
    gl.uniform1i(p.u('u_channel'), view.channel);
    gl.uniform1i(p.u('u_zebra'), view.zebra ? 1 : 0);
    gl.uniform1f(p.u('u_time'), performance.now() / 1000);
    gl.uniform1i(p.u('u_nearest'), w / src.width >= 2.5 ? 1 : 0);
    this.draw();
    return { x, y, w, h };
  }

  clearCanvas() {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0.055, 0.058, 0.066, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  /** Read a target back as straight-alpha RGBA8 (top row first). */
  readPixels(src: Target, out?: Uint8Array): Uint8Array {
    const gl = this.gl;
    // float premultiplied → 8-bit straight alpha via an RGBA8 target; ImageData, PNG and FFmpeg's rgba all expect straight alpha
    const tmp = new Target(gl, src.width, src.height, false);
    tmp.bind();
    const p = this.use('straight');
    this.bindTex(p, 'u_src', src.tex, 0);
    this.draw();
    const buf = out ?? new Uint8Array(src.width * src.height * 4);
    gl.readPixels(0, 0, src.width, src.height, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    tmp.dispose();
    return buf;
  }

  /**
   * The frame as Rec.709 limited-range I420 for a video encoder, with a plane layout
   * for VideoFrame. Converting here keeps the matrix and range the same on every
   * platform encoder, and lets the file carry Rec.709 tags instead of canvas sRGB.
   */
  readI420(src: Target): { data: Uint8Array; layout: { offset: number; stride: number }[] } {
    const gl = this.gl;
    const W = src.width;
    const H = src.height;
    const ch = Math.ceil(H / 2);
    const qw = Math.ceil(Math.ceil(W / 2) / 4); // texels per chroma row
    const tw = qw * 2; // always ≥ ceil(W / 4), the texels per luma row
    const th = H + ch;
    if (!this.yuvTarget || this.yuvTarget.width !== tw || this.yuvTarget.height !== th) {
      this.yuvTarget?.dispose();
      this.yuvTarget = new Target(gl, tw, th, false);
    }
    this.yuvTarget.bind();
    const p = this.use('yuv420');
    this.bindTex(p, 'u_src', src.tex, 0);
    gl.uniform2i(p.u('u_size'), W, H);
    gl.uniform1i(p.u('u_qw'), qw);
    this.draw();
    const data = new Uint8Array(tw * th * 4);
    gl.readPixels(0, 0, tw, th, gl.RGBA, gl.UNSIGNED_BYTE, data);
    const stride = tw * 4;
    return { data, layout: [{ offset: 0, stride }, { offset: H * stride, stride: qw * 4 }, { offset: H * stride + ch * qw * 4, stride: qw * 4 }] };
  }

  /** GPU scopes. Returns RGBA8 image (width × height) for the requested kind. */
  scope(src: Target, kind: 'waveform' | 'parade' | 'vectorscope' | 'histogram', width = 512, height = 256): Uint8Array {
    const gl = this.gl;
    const sw = kind === 'vectorscope' ? 256 : width;
    const sh = kind === 'vectorscope' ? 256 : height;
    // sample grid over the source pixels
    const gw = Math.min(src.width, kind === 'vectorscope' ? 384 : 512);
    const gh = Math.max(1, Math.min(src.height, Math.round((gw * src.height) / src.width)));
    const n = gw * gh;
    // Histogram counts are spread over enough rows that no half-float cell passes 2048,
    // where adding 1 stops changing the value; the rows are summed on readback.
    const ah = kind === 'histogram' ? Math.ceil(n / 2000) : sh;
    if (!this.scopeTarget || this.scopeTarget.width !== sw || this.scopeTarget.height !== ah) {
      this.scopeTarget?.dispose();
      this.scopeTarget = new Target(gl, sw, ah, true);
    }
    const acc = this.scopeTarget;
    acc.clear(0, 0, 0, 0);
    acc.bind();
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    const p = this.use('scopePoint');
    this.bindTex(p, 'u_src', src.tex, 0);
    gl.uniform2i(p.u('u_grid'), gw, gh);
    gl.uniform2f(p.u('u_out'), sw, ah);
    gl.bindVertexArray(this.scopeVao);
    const k = kind === 'waveform' ? 0 : kind === 'parade' ? 1 : kind === 'vectorscope' ? 2 : 3;
    gl.uniform1i(p.u('u_kind'), k);
    const intensity = kind === 'histogram' ? 1 : (sh * 2.5) / gh;
    gl.uniform1f(p.u('u_intensity'), intensity);
    for (let comp = 0; comp < (k === 1 || k === 3 ? 3 : 1); comp++) {
      gl.uniform1i(p.u('u_comp'), comp);
      gl.drawArrays(gl.POINTS, 0, n);
    }
    gl.disable(gl.BLEND);
    if (kind === 'histogram') {
      const cells = new Float32Array(sw * ah * 4);
      gl.readPixels(0, 0, sw, ah, gl.RGBA, gl.FLOAT, cells);
      const row = new Float32Array(sw * 4);
      for (let y = 0; y < ah; y++) for (let i = 0; i < sw * 4; i++) row[i] += cells[y * sw * 4 + i];
      const img = new Uint8Array(sw * sh * 4);
      let max = 1;
      for (let i = 0; i < sw * 4; i++) if (i % 4 !== 3) max = Math.max(max, row[i]);
      for (let x = 0; x < sw; x++) {
        for (let c = 0; c < 3; c++) {
          const v = Math.sqrt(row[x * 4 + c] / max);
          const top = Math.floor((1 - v) * sh);
          for (let y = top; y < sh; y++) img[(y * sw + x) * 4 + c] = 200;
        }
        for (let y = 0; y < sh; y++) img[(y * sw + x) * 4 + 3] = 255;
      }
      return img;
    }
    const out = this.pool.get(sw, sh);
    out.bind();
    const rp = this.use('scopeResolve');
    this.bindTex(rp, 'u_src', acc.tex, 0);
    gl.uniform1f(rp.u('u_gain'), 1.2);
    this.draw();
    const img = new Uint8Array(sw * sh * 4);
    // build RGBA8 copy for readback
    const tmp = new Target(gl, sw, sh, false);
    tmp.bind();
    const cp = this.use('copy');
    this.bindTex(cp, 'u_src', out.tex, 0);
    this.draw();
    gl.readPixels(0, 0, sw, sh, gl.RGBA, gl.UNSIGNED_BYTE, img);
    tmp.dispose();
    this.pool.release(out);
    // our FBO rows: row 0 = bottom of GL = scope value 0 (graph bottom) → flip for display (top row first)
    const flipped = new Uint8Array(img.length);
    const rowBytes = sw * 4;
    for (let y = 0; y < sh; y++) flipped.set(img.subarray(y * rowBytes, (y + 1) * rowBytes), (sh - 1 - y) * rowBytes);
    return flipped;
  }

  dispose() {
    for (const r of this.readers.values()) r.reader.dispose();
    this.readers.clear();
    this.pool.dispose();
  }
}

const LUT_NODE: GradeNode = {
  id: 'lut',
  label: 'LUT',
  enabled: true,
  exposure: 0,
  contrast: 0,
  pivot: 0.435,
  saturation: 100,
  vibrance: 0,
  temperature: 0,
  tint: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  lift: { r: 0, g: 0, b: 0, y: 0 },
  gamma: { r: 0, g: 0, b: 0, y: 0 },
  gain: { r: 0, g: 0, b: 0, y: 0 },
  offset: { r: 0, g: 0, b: 0, y: 0 },
  curves: { master: [], r: [], g: [], b: [] },
  hueVsSat: [],
  hueVsHue: [],
  lumVsSat: [],
  qualifier: { enabled: false, hueCenter: 0, hueWidth: 60, hueSoft: 20, satLow: 0, satHigh: 1, lumLow: 0, lumHigh: 1, soft: 0.1, invert: false },
  window: { enabled: false, shape: 'ellipse', x: 0, y: 0, w: 0.5, h: 0.5, rotation: 0, feather: 0.15, invert: false },
  mix: 1,
};

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
