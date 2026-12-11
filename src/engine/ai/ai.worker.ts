/// <reference lib="webworker" />
/**
 * AI worker: runs downloaded models with ONNX Runtime (WebGPU when available, WebAssembly
 * otherwise). Models load on first use and stay cached here; the renderer terminates this
 * worker when AI has been idle for a while, which returns all of its memory to the system.
 */
import { env, AutoModel, AutoProcessor, SamModel, RawImage, Tensor, pipeline, type PreTrainedModel, type Processor } from '@huggingface/transformers';
import * as ort from 'onnxruntime-web/webgpu';
import { aiModel, type AiModelId } from '@shared/ai';
import { CanvasSink } from 'mediabunny';
import type { AiTask, FromAiWorker, Img, Mask, ToAiWorker, Word } from './protocol';
import { openInput } from '../decode/inputs';
import { buildMaskFile, deflate, packMaskFrame, unrotate } from '@core/maskfile';
import { boxOf, type SubjectBox } from '@core/reframe';


declare const self: DedicatedWorkerGlobalScope;

let modelsUrl = '';
let device: 'webgpu' | 'wasm' = 'wasm';
const post = (m: FromAiWorker, transfer: Transferable[] = []) => self.postMessage(m, transfer);

async function init(msg: Extract<ToAiWorker, { type: 'init' }>) {
  modelsUrl = msg.modelsUrl;
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = modelsUrl;
  env.useBrowserCache = false; // files are already on disk; a cache copy would double the storage
  ort.env.wasm.wasmPaths = { wasm: msg.runtimeUrl };
  ort.env.wasm.numThreads = msg.threads;
  ort.env.logLevel = 'error';
  let adapter: string | undefined;
  if (msg.device !== 'cpu' && 'gpu' in navigator) {
    try {
      type Info = { vendor?: string; architecture?: string; description?: string; isFallbackAdapter?: boolean };
      const gpu = (navigator as unknown as { gpu: { requestAdapter(o?: object): Promise<unknown> } }).gpu;
      const a = (await gpu.requestAdapter({ powerPreference: 'high-performance' })) as { info?: Info; isFallbackAdapter?: boolean } | null;
      const name = [a?.info?.vendor, a?.info?.architecture || a?.info?.description].filter(Boolean).join(' ');
      // A software adapter (SwiftShader) is much slower than the CPU path, so only a real GPU counts.
      const software = !!a && (a.info?.isFallbackAdapter || a.isFallbackAdapter || /swiftshader|llvmpipe|software/i.test(name));
      if (a && !software) {
        device = 'webgpu';
        adapter = name || 'GPU';
      }
    } catch {
      /* no WebGPU */
    }
  }
  post({ type: 'ready', device, adapter });
}

const fileUrl = (id: AiModelId, path: string) => `${modelsUrl}${aiModel(id).repo}/${path}`;

// ---- caches -----------------------------------------------------------------------------

const cache = new Map<string, Promise<unknown>>();
function once<T>(key: string, make: () => Promise<T>): Promise<T> {
  let p = cache.get(key) as Promise<T> | undefined;
  if (!p) {
    p = make();
    cache.set(key, p);
    p.catch(() => cache.delete(key));
  }
  return p;
}

const tdevice = () => (device === 'webgpu' ? 'webgpu' : 'wasm');
/** fp16 weights run on the GPU; on the CPU they are converted, which is slower but works. */
const dtypeOf = (id: AiModelId) => (id === 'birefnet-lite' || id === 'modnet' ? 'fp16' : id === 'whisper-turbo' ? 'q4f16' : 'q8');

function rawSession(id: AiModelId, file: string, external?: string): Promise<ort.InferenceSession> {
  return once(`ort:${id}`, () =>
    ort.InferenceSession.create(fileUrl(id, file), {
      executionProviders: device === 'webgpu' ? ['webgpu', 'wasm'] : ['wasm'],
      ...(external ? { externalData: [{ path: external.split('/').pop()!, data: fileUrl(id, external) }] } : {}),
    }),
  );
}

function hfModel(id: AiModelId, kind: 'auto' | 'sam' = 'auto') {
  const repo = aiModel(id).repo;
  return once(`hf:${id}`, async () => {
    const opts = { device: tdevice(), dtype: dtypeOf(id) } as Record<string, unknown>;
    // WebAssembly has 4 GB at most: without the arena and planned buffers, large models fit.
    if (device === 'wasm') opts.session_options = { enableCpuMemArena: false, enableMemPattern: false };
    const model = (await (kind === 'sam' ? SamModel : AutoModel).from_pretrained(repo, opts as never)) as PreTrainedModel;
    const processor = (await AutoProcessor.from_pretrained(repo)) as Processor;
    return { model, processor };
  });
}

// ---- helpers ----------------------------------------------------------------------------

const rgb = (img: Img) => {
  const n = img.width * img.height;
  const out = new Uint8ClampedArray(n * 3);
  for (let i = 0; i < n; i++) {
    out[i * 3] = img.data[i * 4];
    out[i * 3 + 1] = img.data[i * 4 + 1];
    out[i * 3 + 2] = img.data[i * 4 + 2];
  }
  return new RawImage(out, img.width, img.height, 3);
};

/** A single-channel tensor (any range) to a mask of the image size. */
async function tensorToMask(t: Tensor, width: number, height: number, sigmoid: boolean): Promise<Mask> {
  const [h, w] = t.dims.slice(-2);
  const src = t.data as Float32Array;
  let lo = Infinity;
  let hi = -Infinity;
  if (!sigmoid) for (let i = 0; i < src.length; i++) (lo = Math.min(lo, src[i])), (hi = Math.max(hi, src[i]));
  const u8 = new Uint8ClampedArray(w * h);
  for (let i = 0; i < w * h; i++) {
    const v = sigmoid ? 1 / (1 + Math.exp(-src[i])) : lo >= 0 && hi <= 1 ? src[i] : (src[i] - lo) / (hi - lo || 1);
    u8[i] = Math.round(v * 255);
  }
  const resized = await new RawImage(u8, w, h, 1).resize(width, height);
  return { data: new Uint8Array(resized.data.buffer, resized.data.byteOffset, width * height), width, height };
}

// ---- tasks ------------------------------------------------------------------------------


async function segment(job: Extract<AiTask, { task: 'segment' }>): Promise<Mask> {
  const { model, processor } = await hfModel(job.model);
  const { pixel_values } = (await processor(rgb(job.image))) as { pixel_values: Tensor };
  const session = (model as unknown as { sessions: Record<string, ort.InferenceSession> }).sessions.model;
  const out = (await model({ [session.inputNames[0]]: pixel_values })) as Record<string, Tensor>;
  const t = out[session.outputNames[0]] ?? Object.values(out)[0];
  // BiRefNet returns logits; MODNet returns a 0..1 matte.
  return tensorToMask(t, job.image.width, job.image.height, job.model === 'birefnet-lite');
}

/**
 * Subject masks for a run of video frames. Each frame is segmented on its own, then eased
 * toward the previous mask where they nearly agree, which removes flicker without smearing
 * fast motion.
 */
async function matteVideo(job: Extract<AiTask, { task: 'matteVideo' }>, progress: (p: number, label?: string) => void) {
  const track = await openInput(job.path).video;
  if (!track) throw new Error('This clip has no video track to analyze');
  if (!(await track.canDecode())) throw new Error("This clip's video can't be decoded here. Create optimized media for it first");
  // The model sees the picture upright, but effects read the frame as stored, before the file's
  // rotation: each mask is turned back to that orientation before it's saved.
  const rotation = ((((await track.getRotation()) % 360) + 360) % 360) as 0 | 90 | 180 | 270;
  const W = await track.getDisplayWidth();
  const H = await track.getDisplayHeight();
  const k = Math.min(1, job.maxSide / Math.max(W, H));
  const w = Math.max(2, Math.round(W * k));
  const h = Math.max(2, Math.round(H * k));
  const [cw, ch] = rotation % 180 ? [h, w] : [w, h];
  const sink = new CanvasSink(track, { width: w, height: h, fit: 'fill', poolSize: 1 } as never);
  const times = Array.from({ length: job.count }, (_, i) => (job.first + i + 0.5) / job.fps);
  const frames: Uint8Array[] = [];
  let prev: Uint8Array | null = null;
  let i = 0;
  for await (const wc of sink.canvasesAtTimestamps(times)) {
    let mask: Uint8Array;
    if (!wc) mask = prev ? prev.slice() : new Uint8Array(w * h);
    else {
      const c = wc.canvas as OffscreenCanvas;
      const px = c.getContext('2d')!.getImageData(0, 0, w, h).data;
      mask = (await segment({ task: 'segment', model: job.model, image: { data: px, width: w, height: h } })).data;
      if (prev)
        for (let j = 0; j < mask.length; j++) {
          const d = mask[j] - prev[j];
          if (d > -40 && d < 40) mask[j] = Math.round(prev[j] + d * 0.6);
        }
    }
    frames.push(await deflate(packMaskFrame(unrotate(mask, w, h, rotation), cw)));
    prev = mask;
    i++;
    progress(i / job.count, `${i} of ${job.count} frames`);
  }
  return { file: buildMaskFile({ width: cw, height: ch, fps: job.fps, first: job.first, filter: 1 }, frames), width: cw, height: ch };
}

/** The subject on sampled frames of a video, upright as it plays, for smart reframe. */
async function subjectBoxes(job: Extract<AiTask, { task: 'subjectBoxes' }>, progress: (p: number, label?: string) => void) {
  const track = await openInput(job.path).video;
  if (!track) throw new Error('This clip has no video track to analyze');
  if (!(await track.canDecode())) throw new Error("This clip's video can't be decoded here. Create optimized media for it first");
  const W = await track.getDisplayWidth();
  const H = await track.getDisplayHeight();
  // Where the subject is needs far less detail than a matte: MODNet runs at 256 pixels on the
  // short side here (its processor would use 512, four times the work).
  const small = job.model === 'modnet';
  const k = small ? 256 / Math.min(W, H) : Math.min(1, job.maxSide / Math.max(W, H));
  const w = small ? Math.max(32, Math.round((W * k) / 32) * 32) : Math.max(2, Math.round(W * k));
  const h = small ? Math.max(32, Math.round((H * k) / 32) * 32) : Math.max(2, Math.round(H * k));
  const sink = new CanvasSink(track, { width: w, height: h, fit: 'fill', poolSize: 1 } as never);
  const net = small ? await hfModel('modnet') : null;
  const boxes: (SubjectBox | null)[] = [];
  for await (const wc of sink.canvasesAtTimestamps(job.times)) {
    if (!wc) boxes.push(null);
    else {
      const px = (wc.canvas as OffscreenCanvas).getContext('2d')!.getImageData(0, 0, w, h).data;
      let mask: Uint8Array;
      if (net) {
        // MODNet's own normalization: RGB to -1..1, planar.
        const n = w * h;
        const chw = new Float32Array(3 * n);
        for (let i = 0; i < n; i++) {
          chw[i] = px[i * 4] / 127.5 - 1;
          chw[n + i] = px[i * 4 + 1] / 127.5 - 1;
          chw[2 * n + i] = px[i * 4 + 2] / 127.5 - 1;
        }
        const session = (net.model as unknown as { sessions: Record<string, ort.InferenceSession> }).sessions.model;
        const out = (await net.model({ [session.inputNames[0]]: new Tensor('float32', chw, [1, 3, h, w]) })) as Record<string, Tensor>;
        mask = (await tensorToMask(out[session.outputNames[0]] ?? Object.values(out)[0], w, h, false)).data;
      } else mask = (await segment({ task: 'segment', model: job.model, image: { data: px, width: w, height: h } })).data;
      boxes.push(boxOf(mask, w, h));
    }
    progress(boxes.length / job.times.length, `${boxes.length} of ${job.times.length} frames`);
  }
  return { boxes };
}

let sam: { key: string; embeddings: Record<string, Tensor>; inputs: { original_sizes: [number, number][]; reshaped_input_sizes: [number, number][] } } | null = null;

async function samEmbed(job: Extract<AiTask, { task: 'samEmbed' }>) {
  const { model, processor } = await hfModel('slimsam', 'sam');
  const inputs = (await processor(rgb(job.image))) as { pixel_values: Tensor; original_sizes: [number, number][]; reshaped_input_sizes: [number, number][] };
  const embeddings = (await (model as unknown as { get_image_embeddings(x: { pixel_values: Tensor }): Promise<Record<string, Tensor>> }).get_image_embeddings(inputs)) as Record<string, Tensor>;
  sam = { key: job.key, embeddings, inputs };
  return { ok: true as const };
}

async function samMask(job: Extract<AiTask, { task: 'samMask' }>): Promise<Mask & { score: number }> {
  if (!sam || sam.key !== job.key) throw new Error('The picture changed; click again.');
  const { model, processor } = await hfModel('slimsam', 'sam');
  const p = processor as unknown as { reshape_input_points(pts: unknown, o: unknown, r: unknown, box?: boolean): Tensor; post_process_masks(m: Tensor, o: unknown, r: unknown): Promise<Tensor[]> };
  const pts = job.points.map((q) => [q.x, q.y]);
  const input_points = p.reshape_input_points([[pts]], sam.inputs.original_sizes, sam.inputs.reshaped_input_sizes);
  const input_labels = new Tensor('int64', BigInt64Array.from(job.points.map((q) => BigInt(q.positive ? 1 : 0))), [1, 1, pts.length]);
  const extra: Record<string, Tensor> = {};
  if (job.box) extra.input_boxes = p.reshape_input_points([[job.box]], sam.inputs.original_sizes, sam.inputs.reshaped_input_sizes, true);
  const out = (await model({ ...sam.embeddings, input_points, input_labels, ...extra })) as { pred_masks: Tensor; iou_scores: Tensor };
  const masks = await p.post_process_masks(out.pred_masks, sam.inputs.original_sizes, sam.inputs.reshaped_input_sizes);
  const scores = out.iou_scores.data as Float32Array;
  let best = 0;
  for (let i = 1; i < scores.length; i++) if (scores[i] > scores[best]) best = i;
  const [, , h, w] = masks[0].dims;
  const all = masks[0].data as Uint8Array;
  const data = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) data[i] = all[best * w * h + i] ? 255 : 0;
  return { data, width: w, height: h, score: scores[best] };
}

async function inpaint(job: Extract<AiTask, { task: 'inpaint' }>, progress: (p: number) => void): Promise<Img> {
  const { image, mask } = job;
  const W = image.width;
  const H = image.height;
  const out = new Uint8ClampedArray(image.data);
  if (job.model === 'migan') {
    const s = await rawSession('migan', 'onnx/migan_pipeline.onnx');
    progress(0.3);
    const chw = new Uint8Array(3 * W * H);
    const m = new Uint8Array(W * H);
    for (let i = 0; i < W * H; i++) {
      chw[i] = image.data[i * 4];
      chw[W * H + i] = image.data[i * 4 + 1];
      chw[2 * W * H + i] = image.data[i * 4 + 2];
      m[i] = mask.data[i] > 127 ? 0 : 255; // MI-GAN: 0 marks the hole
    }
    const r = (await s.run({ image: new ort.Tensor('uint8', chw, [1, 3, H, W]), mask: new ort.Tensor('uint8', m, [1, 1, H, W]) })).result.data as Uint8Array;
    for (let i = 0; i < W * H; i++) {
      if (mask.data[i] <= 127) continue;
      out[i * 4] = r[i];
      out[i * 4 + 1] = r[W * H + i];
      out[i * 4 + 2] = r[2 * W * H + i];
    }
    return { data: out, width: W, height: H };
  }
  // LaMa works on 512×512: fill a square around the hole (with context), then paste it back.
  let x0 = W;
  let y0 = H;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (mask.data[y * W + x] > 127) (x0 = Math.min(x0, x)), (x1 = Math.max(x1, x)), (y0 = Math.min(y0, y)), (y1 = Math.max(y1, y));
  if (x1 < 0) return { data: out, width: W, height: H };
  const side = Math.min(Math.max(W, H), Math.max(256, Math.round(Math.max(x1 - x0, y1 - y0) * 2.2)));
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const sx = Math.round(Math.min(Math.max(0, cx - side / 2), Math.max(0, W - side)));
  const sy = Math.round(Math.min(Math.max(0, cy - side / 2), Math.max(0, H - side)));
  const sw = Math.min(side, W);
  const sh = Math.min(side, H);
  const L = 512;
  const li = new Float32Array(3 * L * L);
  const lm = new Float32Array(L * L);
  for (let y = 0; y < L; y++)
    for (let x = 0; x < L; x++) {
      const px = sx + Math.min(sw - 1, Math.floor((x * sw) / L));
      const py = sy + Math.min(sh - 1, Math.floor((y * sh) / L));
      const k = py * W + px;
      li[y * L + x] = image.data[k * 4] / 255;
      li[L * L + y * L + x] = image.data[k * 4 + 1] / 255;
      li[2 * L * L + y * L + x] = image.data[k * 4 + 2] / 255;
      lm[y * L + x] = mask.data[k] > 127 ? 1 : 0;
    }
  const s = await rawSession('lama', 'inpainting_lama_2025jan.onnx');
  progress(0.3);
  const r = (await s.run({ image: new ort.Tensor('float32', li, [1, 3, L, L]), mask: new ort.Tensor('float32', lm, [1, 1, L, L]) })).output.data as Float32Array;
  // Bilinear sample of the 512 result back into the hole.
  const sample = (c: number, fx: number, fy: number) => {
    const ix = Math.min(L - 2, Math.max(0, Math.floor(fx)));
    const iy = Math.min(L - 2, Math.max(0, Math.floor(fy)));
    const ax = Math.min(1, Math.max(0, fx - ix));
    const ay = Math.min(1, Math.max(0, fy - iy));
    const o = c * L * L;
    return (r[o + iy * L + ix] * (1 - ax) + r[o + iy * L + ix + 1] * ax) * (1 - ay) + (r[o + (iy + 1) * L + ix] * (1 - ax) + r[o + (iy + 1) * L + ix + 1] * ax) * ay;
  };
  for (let y = sy; y < sy + sh; y++)
    for (let x = sx; x < sx + sw; x++) {
      const k = y * W + x;
      if (mask.data[k] <= 127) continue;
      const fx = ((x - sx + 0.5) * L) / sw - 0.5;
      const fy = ((y - sy + 0.5) * L) / sh - 0.5;
      for (let c = 0; c < 3; c++) out[k * 4 + c] = sample(c, fx, fy);
    }
  return { data: out, width: W, height: H };
}

/**
 * Real-ESRGAN in 128-pixel tiles. The model always enlarges 4×; for 2× (and 1×, which cleans up
 * noise and compression without changing the size) each tile is averaged down as it comes out, so
 * the 4× picture never has to fit in memory. Alpha is resampled bilinearly from the source.
 */
async function upscale(job: Extract<AiTask, { task: 'upscale' }>, progress: (p: number) => void): Promise<Img> {
  const s = await rawSession('realesrgan-x4', 'onnx/model.onnx', 'onnx/model.data');
  const { width: W, height: H, data } = job.image;
  const S = job.scale;
  const F = 4 / S; // model pixels per output pixel
  const T = 128; // the model's fixed tile
  const PAD = 8; // overlap on each side, cropped from the result
  const STEP = T - 2 * PAD;
  const OW = W * S;
  const OH = H * S;
  const out = new Uint8ClampedArray(OW * OH * 4);
  const tile = new Float32Array(3 * T * T);
  const cols = Math.ceil(W / STEP);
  const rows = Math.ceil(H / STEP);
  const R = T * 4;
  const alphaAt = (fx: number, fy: number) => {
    const x0 = Math.min(W - 1, Math.max(0, Math.floor(fx)));
    const y0 = Math.min(H - 1, Math.max(0, Math.floor(fy)));
    const x1 = Math.min(W - 1, x0 + 1);
    const y1 = Math.min(H - 1, y0 + 1);
    const ax = Math.min(1, Math.max(0, fx - x0));
    const ay = Math.min(1, Math.max(0, fy - y0));
    const a = (x: number, y: number) => data[(y * W + x) * 4 + 3];
    return (a(x0, y0) * (1 - ax) + a(x1, y0) * ax) * (1 - ay) + (a(x0, y1) * (1 - ax) + a(x1, y1) * ax) * ay;
  };
  for (let ty = 0; ty < rows; ty++)
    for (let tx = 0; tx < cols; tx++) {
      const ox = tx * STEP - PAD;
      const oy = ty * STEP - PAD;
      for (let y = 0; y < T; y++)
        for (let x = 0; x < T; x++) {
          const px = Math.min(W - 1, Math.max(0, ox + x));
          const py = Math.min(H - 1, Math.max(0, oy + y));
          const k = (py * W + px) * 4;
          tile[y * T + x] = data[k] / 255;
          tile[T * T + y * T + x] = data[k + 1] / 255;
          tile[2 * T * T + y * T + x] = data[k + 2] / 255;
        }
      const r = (await s.run({ image: new ort.Tensor('float32', tile, [1, 3, T, T]) })).upscaled_image.data as Float32Array;
      // The tile's core (without the overlap), in output pixels.
      const gx0 = (ox + PAD) * S;
      const gy0 = (oy + PAD) * S;
      const n = STEP * S;
      for (let y = 0; y < n; y++) {
        const gy = gy0 + y;
        if (gy >= OH) break;
        for (let x = 0; x < n; x++) {
          const gx = gx0 + x;
          if (gx >= OW) break;
          let rr = 0;
          let gg = 0;
          let bb = 0;
          const my = PAD * 4 + y * F;
          const mx = PAD * 4 + x * F;
          for (let j = 0; j < F; j++)
            for (let i = 0; i < F; i++) {
              const q = (my + j) * R + mx + i;
              rr += r[q];
              gg += r[R * R + q];
              bb += r[2 * R * R + q];
            }
          const o = (gy * OW + gx) * 4;
          const k = 255 / (F * F);
          out[o] = rr * k;
          out[o + 1] = gg * k;
          out[o + 2] = bb * k;
          out[o + 3] = alphaAt((gx + 0.5) / S - 0.5, (gy + 0.5) / S - 0.5);
        }
      }
      progress((ty * cols + tx + 1) / (rows * cols));
    }
  return { data: out, width: OW, height: OH };
}

async function depth(job: Extract<AiTask, { task: 'depth' }>): Promise<Mask> {
  const { model, processor } = await hfModel('depth-small');
  const inputs = (await processor(rgb(job.image))) as Record<string, Tensor>;
  const { predicted_depth } = (await model(inputs)) as { predicted_depth: Tensor };
  return tensorToMask(predicted_depth, job.image.width, job.image.height, false); // near = bright
}

type AsrOutput = { text: string; chunks?: { text: string; timestamp: [number, number | null] }[] };

async function transcribe(job: Extract<AiTask, { task: 'transcribe' }>, progress: (p: number, label?: string) => void): Promise<{ words: Word[]; text: string }> {
  const id = job.model;
  const asr = await once(`asr:${id}`, () =>
    pipeline('automatic-speech-recognition', aiModel(id).repo, { device: tdevice(), dtype: { encoder_model: dtypeOf(id), decoder_model_merged: dtypeOf(id) } } as never),
  );
  const SR = 16000;
  const WIN = 30 * SR;
  const OVERLAP = 2 * SR;
  const words: Word[] = [];
  const total = job.audio.length;
  for (let start = 0; start < total; start += WIN - OVERLAP) {
    const end = Math.min(total, start + WIN);
    const chunk = job.audio.subarray(start, end);
    // Skip near-silent windows: Whisper invents text for silence.
    let energy = 0;
    for (let i = 0; i < chunk.length; i += 16) energy += chunk[i] * chunk[i];
    if (energy / (chunk.length / 16) > 1e-6) {
      const r = (await (asr as unknown as (a: Float32Array, o: unknown) => Promise<AsrOutput>)(chunk, { return_timestamps: 'word', ...(job.language ? { language: job.language } : {}), task: 'transcribe' })) as AsrOutput;
      const t0 = start / SR;
      const keepUntil = end < total ? (end - OVERLAP / 2) / SR : Infinity;
      const after = words.length ? words[words.length - 1].end - 0.05 : -Infinity;
      for (const c of r.chunks ?? []) {
        const s = t0 + c.timestamp[0];
        const e = t0 + (c.timestamp[1] ?? c.timestamp[0] + 0.3);
        if (s < after || s >= keepUntil) continue;
        const text = c.text.trim();
        if (text) words.push({ text, start: s, end: Math.max(e, s + 0.02) });
      }
    }
    progress(end / total, `${Math.round(end / SR)} of ${Math.round(total / SR)} s`);
    if (end >= total) break;
  }
  return { words, text: words.map((w) => w.text).join(' ') };
}

// ---- dispatch ---------------------------------------------------------------------------

async function run(id: number, job: AiTask) {
  const progress = (p: number, label?: string) => post({ type: 'progress', id, progress: p, label });
  switch (job.task) {
    case 'segment':
      return segment(job);
    case 'samEmbed':
      return samEmbed(job);
    case 'samMask':
      return samMask(job);
    case 'inpaint':
      return inpaint(job, progress);
    case 'upscale':
      return upscale(job, progress);
    case 'depth':
      return depth(job);
    case 'transcribe':
      return transcribe(job, progress);
    case 'matteVideo':
      return matteVideo(job, progress);
    case 'subjectBoxes':
      return subjectBoxes(job, progress);
  }
}

const transferables = (r: unknown): Transferable[] => {
  const x = r as { data?: { buffer?: ArrayBuffer }; file?: { buffer?: ArrayBuffer } } | null;
  const d = x?.data?.buffer ?? x?.file?.buffer;
  return d instanceof ArrayBuffer ? [d] : [];
};

// Jobs run one at a time: models share memory and the GPU.
let queue: Promise<void> = Promise.resolve();
// ONNX Runtime starts its CPU threads from this same script, named em-pthread; those threads
// belong to the runtime, which installs its own message handler.
if (!self.name.startsWith('em-pthread')) self.onmessage = (e: MessageEvent<ToAiWorker>) => {
  const msg = e.data;
  if (msg.type === 'init') {
    queue = queue.then(() => init(msg));
    return;
  }
  queue = queue.then(async () => {
    try {
      const result = await run(msg.id, msg.job);
      post({ type: 'result', id: msg.id, result }, transferables(result));
    } catch (err) {
      post({ type: 'error', id: msg.id, message: (err as Error)?.message ?? String(err) });
    }
  });
};
