/// <reference lib="webworker" />
/**
 * AudioWorklet processors: downward expander (noise gate), de-esser and an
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

registerProcessor('veyra-gate', GateProcessor);
registerProcessor('veyra-deesser', DeesserProcessor);
registerProcessor('veyra-loudness', LoudnessProcessor);
