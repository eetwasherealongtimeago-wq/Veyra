/// <reference lib="webworker" />
/**
 * AudioWorklet processors: downward expander (noise gate), de-esser, voice denoiser and an
 * EBU R128 loudness meter. Loaded with audioWorklet.addModule().
 */
declare const sampleRate: number;
declare function registerProcessor(name: string, ctor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: unknown);
}

const dbToLin = (db: number) => Math.pow(10, db / 20);

class GateProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'threshold', defaultValue: -50 },
      { name: 'range', defaultValue: 30 },
    ];
  }
  private env = 0;
  private gain = 1;
  process(inputs: Float32Array[][], outputs: Float32Array[][], params: Record<string, Float32Array>) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || !input.length) return true;
    const thr = dbToLin(params.threshold[0]);
    const floor = dbToLin(-params.range[0]);
    const att = Math.exp(-1 / (0.002 * sampleRate));
    const rel = Math.exp(-1 / (0.12 * sampleRate));
    const n = input[0].length;
    for (let i = 0; i < n; i++) {
      let peak = 0;
      for (let c = 0; c < input.length; c++) peak = Math.max(peak, Math.abs(input[c][i]));
      this.env = peak > this.env ? peak : this.env * rel + peak * (1 - rel);
      const target = this.env >= thr ? 1 : Math.max(floor, Math.pow(this.env / thr, 2));
      this.gain = target > this.gain ? target + (this.gain - target) * att : target + (this.gain - target) * rel;
      for (let c = 0; c < output.length; c++) output[c][i] = (input[c] ?? input[0])[i] * this.gain;
    }
    return true;
  }
}

/** Split-band de-esser: high-passed sidechain drives gain reduction on the high band only. */
class DeesserProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'freq', defaultValue: 6500 },
      { name: 'amount', defaultValue: 6 },
    ];
  }
  private lp: number[] = [];
  private env = 0;
  process(inputs: Float32Array[][], outputs: Float32Array[][], params: Record<string, Float32Array>) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || !input.length) return true;
    const fc = params.freq[0];
    const maxRed = params.amount[0];
    const a = Math.exp((-2 * Math.PI * fc) / sampleRate);
    const rel = Math.exp(-1 / (0.06 * sampleRate));
    const n = input[0].length;
    for (let i = 0; i < n; i++) {
      let hiPeak = 0;
      const his: number[] = [];
      const los: number[] = [];
      for (let c = 0; c < input.length; c++) {
        const x = input[c][i];
        this.lp[c] = (this.lp[c] ?? 0) * a + x * (1 - a);
        const lo = this.lp[c];
        const hi = x - lo;
        los.push(lo);
        his.push(hi);
        hiPeak = Math.max(hiPeak, Math.abs(hi));
      }
      this.env = hiPeak > this.env ? hiPeak : this.env * rel;
      const envDb = 20 * Math.log10(this.env + 1e-9);
      const thrDb = -30;
      const red = envDb > thrDb ? Math.min(maxRed, (envDb - thrDb) * 0.5) : 0;
      const g = dbToLin(-red);
      for (let c = 0; c < output.length; c++) {
        const ci = Math.min(c, input.length - 1);
        output[c][i] = los[ci] + his[ci] * g;
      }
    }
    return true;
  }
}

/**
 * Loudness meter (ITU-R BS.1770 K-weighting). Posts momentary (400 ms), short-term (3 s),
 * integrated (gated) loudness and true-ish peak ~10×/s.
 */
class LoudnessProcessor extends AudioWorkletProcessor {
  private z: number[][] = [];
  private blockSum = 0;
  private blockCount = 0;
  private blocks: number[] = []; // 100 ms mean squares
  private integrated: number[] = [];
  private peak = 0;
  private coeffs: number[][];
  constructor() {
    super();
    this.coeffs = LoudnessProcessor.design(sampleRate);
    this.port.onmessage = (e) => {
      if (e.data === 'reset') {
        this.blocks = [];
        this.integrated = [];
        this.peak = 0;
      }
    };
  }
  static design(fs: number): number[][] {
    // Pre-filter (high shelf) and RLB high-pass, from BS.1770 with bilinear transform for arbitrary fs.
    const shelf = (() => {
      const f0 = 1681.974450955533;
      const G = 3.999843853973347;
      const Q = 0.7071752369554196;
      const K = Math.tan((Math.PI * f0) / fs);
      const Vh = Math.pow(10, G / 20);
      const Vb = Math.pow(Vh, 0.4996667741545416);
      const a0 = 1 + K / Q + K * K;
      return [(Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0];
    })();
    const hp = (() => {
      const f0 = 38.13547087602444;
      const Q = 0.5003270373238773;
      const K = Math.tan((Math.PI * f0) / fs);
      const a0 = 1 + K / Q + K * K;
      return [1, -2, 1, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0];
    })();
    return [shelf, hp];
  }
  private biquad(x: number, c: number[], s: number[]): number {
    const y = c[0] * x + s[0];
    s[0] = c[1] * x - c[3] * y + s[1];
    s[1] = c[2] * x - c[4] * y;
    return y;
  }
  process(inputs: Float32Array[][]) {
    const input = inputs[0];
    if (!input || !input.length) return true;
    const n = input[0].length;
    const blockLen = Math.round(sampleRate * 0.1);
    for (let i = 0; i < n; i++) {
      let sum = 0;
      for (let c = 0; c < Math.min(input.length, 2); c++) {
        const x = input[c][i];
        this.peak = Math.max(this.peak, Math.abs(x));
        this.z[c] ??= [0, 0, 0, 0];
        const s = this.z[c];
        const st1 = [s[0], s[1]];
        const st2 = [s[2], s[3]];
        const y1 = this.biquad(x, this.coeffs[0], st1);
        const y2 = this.biquad(y1, this.coeffs[1], st2);
        s[0] = st1[0];
        s[1] = st1[1];
        s[2] = st2[0];
        s[3] = st2[1];
        sum += y2 * y2;
      }
      this.blockSum += sum;
      this.blockCount++;
      if (this.blockCount >= blockLen) {
        this.blocks.push(this.blockSum / this.blockCount);
        if (this.blocks.length > 30) this.blocks.shift();
        this.blockSum = 0;
        this.blockCount = 0;
        const lufs = (ms: number) => -0.691 + 10 * Math.log10(ms + 1e-12);
        const mean = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);
        const momentary = lufs(mean(this.blocks.slice(-4)));
        const short = lufs(mean(this.blocks.slice(-30)));
        if (this.blocks.length >= 4) {
          const m400 = mean(this.blocks.slice(-4));
          if (lufs(m400) > -70) this.integrated.push(m400);
        }
        let integrated = -Infinity;
        if (this.integrated.length) {
          const abs = mean(this.integrated);
          const rel = lufs(abs) - 10;
          const gated = this.integrated.filter((x) => lufs(x) > rel);
          if (gated.length) integrated = lufs(mean(gated));
        }
        this.port.postMessage({ momentary, short, integrated, peak: 20 * Math.log10(this.peak + 1e-12) });
        this.peak *= 0.5;
      }
    }
    return true;
  }
}

/** A first-in first-out sample queue. */
class Fifo {
  buf = new Float32Array(4096);
  len = 0;
  push(src: ArrayLike<number>, n = src.length) {
    if (this.len + n > this.buf.length) {
      const b = new Float32Array(Math.max(this.buf.length * 2, this.len + n));
      b.set(this.buf.subarray(0, this.len));
      this.buf = b;
    }
    for (let i = 0; i < n; i++) this.buf[this.len + i] = src[i];
    this.len += n;
  }
  zeros(n: number) {
    this.push(new Float32Array(n));
  }
  /** Remove n samples into dst (zeros if the queue runs short). */
  pop(dst: Float32Array, n = dst.length) {
    const k = Math.min(n, this.len);
    dst.set(this.buf.subarray(0, k));
    dst.fill(0, k, n);
    this.buf.copyWithin(0, k, this.len);
    this.len -= k;
  }
}

/** Streaming linear-interpolation resampler. */
class Resampler {
  private pos = 0;
  private last = 0;
  constructor(private ratio: number) {}
  /** Resample `src` (input rate) and push the result (output rate) into `out`. */
  run(src: Float32Array, out: Fifo) {
    const step = 1 / this.ratio;
    const tmp: number[] = [];
    // pos is measured from the sample before src[0] (this.last)
    while (this.pos < src.length) {
      const i = Math.floor(this.pos);
      const f = this.pos - i;
      const a = i === 0 ? this.last : src[i - 1];
      const b = src[i];
      tmp.push(a + (b - a) * f);
      this.pos += step;
    }
    this.pos -= src.length;
    this.last = src[src.length - 1];
    out.push(tmp);
  }
}

const FRAME = 480; // RNNoise works on 10 ms frames at 48 kHz
let rnnModule: WebAssembly.Module | null = null;

/**
 * Voice denoiser: RNNoise (Xiph, BSD) separates speech from steady and changing background
 * noise. Amount mixes with the original; the speech gate lowers stretches without speech.
 * Adds 10 ms of latency, applied to the original too so the mix stays aligned.
 */
class DenoiseProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'amount', defaultValue: 100 },
      { name: 'gate', defaultValue: 0 },
    ];
  }
  private ex: Record<string, (...a: number[]) => number> | null = null;
  private mem: WebAssembly.Memory | null = null;
  private states: number[] = [];
  private ptr = 0;
  private ins: Fifo[] = [new Fifo(), new Fifo()];
  private wet: Fifo[] = [new Fifo(), new Fifo()];
  private dry: Fifo[] = [new Fifo(), new Fifo()];
  private up: Resampler[] = [];
  private down: Resampler[] = [];
  private wet48: Fifo[] = [new Fifo(), new Fifo()];
  private gateGain = [1, 1];
  private hold = [0, 0];
  private frame = new Float32Array(FRAME);
  private q = new Float32Array(128);
  private qd = new Float32Array(128);
  constructor(options?: { processorOptions?: { wasm?: ArrayBuffer } }) {
    super(options);
    try {
      const bytes = options?.processorOptions?.wasm;
      if (!rnnModule && bytes) rnnModule = new WebAssembly.Module(bytes);
      if (!rnnModule) return;
      const heap = () => new Uint8Array(this.mem!.buffer);
      const inst = new WebAssembly.Instance(rnnModule, {
        a: {
          // emscripten_resize_heap
          a: (size: number) => {
            const need = (size >>> 0) - this.mem!.buffer.byteLength;
            if (need > 0) this.mem!.grow(Math.ceil(need / 65536));
            return 1;
          },
          // emscripten_memcpy_big
          b: (dest: number, src: number, n: number) => void heap().copyWithin(dest, src, src + n),
        },
      });
      this.ex = inst.exports as unknown as Record<string, (...a: number[]) => number>;
      this.mem = inst.exports.c as WebAssembly.Memory;
      this.ex.d(); // static constructors
      this.states = [this.ex.f(0), this.ex.f(0)]; // rnnoise_create(default model)
      this.ptr = this.ex.g(FRAME * 4); // malloc
    } catch (e) {
      this.ex = null;
      this.port.postMessage({ error: String(e) });
    }
    const ratio = 48000 / sampleRate;
    if (ratio !== 1) {
      this.up = [new Resampler(ratio), new Resampler(ratio)];
      this.down = [new Resampler(1 / ratio), new Resampler(1 / ratio)];
    }
    // Prime both paths with the same delay: one frame, plus resampling slack.
    const delay = Math.ceil(FRAME / ratio) + (ratio !== 1 ? 2 : 0);
    for (let c = 0; c < 2; c++) {
      this.wet[c].zeros(delay);
      this.dry[c].zeros(delay);
    }
  }
  private denoise(c: number, gateThr: number) {
    const ex = this.ex!;
    const f32 = new Float32Array(this.mem!.buffer, this.ptr, FRAME);
    for (let i = 0; i < FRAME; i++) f32[i] = this.frame[i] * 32768;
    const vad = ex.j(this.states[c], this.ptr, this.ptr); // rnnoise_process_frame(st, out, in)
    const out = new Float32Array(this.mem!.buffer, this.ptr, FRAME);
    // Speech gate: stays open 200 ms after speech, closes over ~60 ms and opens in ~5 ms.
    if (vad >= gateThr) this.hold[c] = 20;
    else this.hold[c]--;
    const target = gateThr > 0 && this.hold[c] <= 0 ? 0.1 : 1;
    let g = this.gateGain[c];
    const k = target < g ? 1 / 2880 : 1 / 240;
    for (let i = 0; i < FRAME; i++) {
      g += (target - g) * k;
      this.frame[i] = (out[i] / 32768) * g;
    }
    this.gateGain[c] = g;
  }
  process(inputs: Float32Array[][], outputs: Float32Array[][], params: Record<string, Float32Array>) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || !input.length || !this.ex) {
      for (let c = 0; c < output.length; c++) {
        if (input?.length) output[c].set(input[Math.min(c, input.length - 1)]);
        else output[c].fill(0);
      }
      return true;
    }
    const mix = Math.max(0, Math.min(1, params.amount[0] / 100));
    const gateThr = Math.max(0, Math.min(1, params.gate[0] / 100));
    const n = output[0].length;
    for (let c = 0; c < Math.min(2, output.length); c++) {
      const x = input[Math.min(c, input.length - 1)];
      this.dry[c].push(x);
      const inQ = this.ins[c];
      if (this.up.length) this.up[c].run(x, inQ);
      else inQ.push(x);
      const outQ = this.up.length ? this.wet48[c] : this.wet[c];
      while (inQ.len >= FRAME) {
        inQ.pop(this.frame);
        this.denoise(c, gateThr);
        outQ.push(this.frame);
      }
      if (this.up.length && this.wet48[c].len) {
        const t = new Float32Array(this.wet48[c].len);
        this.wet48[c].pop(t);
        this.down[c].run(t, this.wet[c]);
      }
      this.wet[c].pop(this.q, n);
      this.dry[c].pop(this.qd, n);
      const o = output[c];
      for (let i = 0; i < n; i++) o[i] = this.q[i] * mix + this.qd[i] * (1 - mix);
    }
    for (let c = 2; c < output.length; c++) output[c].set(output[1]);
    return true;
  }
}

registerProcessor('veyra-gate', GateProcessor);
registerProcessor('veyra-denoise', DenoiseProcessor);
registerProcessor('veyra-deesser', DeesserProcessor);
registerProcessor('veyra-loudness', LoudnessProcessor);

export {};
