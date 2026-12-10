import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Runs the voice denoiser worklet in Node with the real RNNoise build. */
type Proc = { process(i: Float32Array[][], o: Float32Array[][], p: Record<string, Float32Array>): boolean };
const registry = new Map<string, new (o?: unknown) => Proc>();
const g = globalThis as Record<string, unknown>;
const wasm = readFileSync(join(__dirname, '../node_modules/@jitsi/rnnoise-wasm/dist/rnnoise.wasm'));

beforeAll(async () => {
  g.sampleRate = 48000;
  g.registerProcessor = (name: string, ctor: new () => Proc) => registry.set(name, ctor);
  g.AudioWorkletProcessor = class {
    port = { postMessage: () => undefined };
  };
  await import('../src/engine/audio/processors');
});

function run(rate: number, input: Float32Array, amount: number, gate = 0): Float32Array {
  g.sampleRate = rate;
  const Ctor = registry.get('veyra-denoise')!;
  const p = new Ctor({ processorOptions: { wasm: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) } });
  const out = new Float32Array(input.length);
  const params = { amount: new Float32Array([amount]), gate: new Float32Array([gate]) };
  for (let i = 0; i + 128 <= input.length; i += 128) {
    const block = input.subarray(i, i + 128);
    const o = [new Float32Array(128), new Float32Array(128)];
    p.process([[block]], [o], params);
    out.set(o[0], i);
  }
  return out;
}

const rms = (x: Float32Array, from = 0, to = x.length) => {
  let s = 0;
  for (let i = from; i < to; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, to - from));
};
const db = (r: number) => 20 * Math.log10(r + 1e-12);

function noise(n: number, amp: number) {
  let seed = 7;
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    x[i] = ((seed / 0x7fffffff) * 2 - 1) * amp;
  }
  return x;
}

describe('voice denoise', () => {
  for (const rate of [48000, 44100]) {
    it(`removes steady background noise at ${rate} Hz`, () => {
      const x = noise(rate * 2, 0.05);
      const y = run(rate, x, 100);
      const after = rms(y, rate, rate * 2);
      expect(db(rms(x)) - db(after)).toBeGreaterThan(12);
    });
  }

  it('passes the original through exactly, one frame late, at amount 0', () => {
    const x = noise(48000, 0.2);
    const y = run(48000, x, 0);
    for (let i = 0; i < 1000; i++) expect(y[480 + i]).toBeCloseTo(x[i], 6);
    expect(Math.max(...y.subarray(0, 480).map(Math.abs))).toBe(0);
  });

  it('keeps the original aligned at 44.1 kHz too', () => {
    const x = noise(44100, 0.2);
    const y = run(44100, x, 0);
    const d = Math.ceil(480 / (48000 / 44100)) + 2;
    for (let i = 0; i < 1000; i++) expect(y[d + i]).toBeCloseTo(x[i], 6);
  });
});
