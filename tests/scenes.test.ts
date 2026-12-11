import { describe, expect, it } from 'vitest';
import { cutScores, detectCuts, frameChange, hsvFrame, joinChanges, thresholdFor, type FrameChanges } from '../src/core/scenes';

const W = 32;
const H = 18;

/** A frame: a coloured background with a lighter square at (x, y), plus a little noise. */
function frame(bg: [number, number, number], x: number, y: number, seed: number, bright = 1) {
  const px = new Uint8ClampedArray(W * H * 4);
  let s = seed * 9301 + 49297;
  for (let j = 0; j < H; j++)
    for (let i = 0; i < W; i++) {
      s = (s * 9301 + 49297) % 233280;
      const n = (s / 233280 - 0.5) * 6;
      const sq = i >= x && i < x + 8 && j >= y && j < y + 8;
      const k = (j * W + i) * 4;
      for (let c = 0; c < 3; c++) px[k + c] = Math.min(255, (sq ? 230 : bg[c]) * bright + n);
      px[k + 3] = 255;
    }
  return hsvFrame(px, W * H);
}

function changes(frames: Uint8Array[]): FrameChanges {
  const n = frames.length;
  const out = { back1: new Float32Array(n).fill(NaN), back2: new Float32Array(n).fill(NaN), back3: new Float32Array(n).fill(NaN) };
  for (let i = 0; i < n; i++) {
    if (i >= 1) out.back1[i] = frameChange(frames[i - 1], frames[i]);
    if (i >= 2) out.back2[i] = frameChange(frames[i - 2], frames[i]);
    if (i >= 3) out.back3[i] = frameChange(frames[i - 3], frames[i]);
  }
  return out;
}

describe('scene cuts', () => {
  it('reads colour as hue, saturation and value', () => {
    const red = hsvFrame(new Uint8ClampedArray([255, 0, 0, 255]), 1);
    const blue = hsvFrame(new Uint8ClampedArray([0, 0, 255, 255]), 1);
    const grey = hsvFrame(new Uint8ClampedArray([128, 128, 128, 255]), 1);
    expect([...red]).toEqual([0, 255, 255]);
    expect(blue[0]).toBe(171);
    expect([...grey]).toEqual([0, 0, 128]);
    expect(frameChange(red, red)).toBe(0);
    expect(frameChange(red, blue)).toBeGreaterThan(50);
  });

  it('finds cuts between shots, not motion inside one or a flash', () => {
    const frames: Uint8Array[] = [];
    // Shot 1: a slow pan.
    for (let i = 0; i < 30; i++) frames.push(frame([40, 60, 120], 2 + (i >> 2), 4, i));
    // Shot 2, with a flash at frame 45.
    for (let i = 0; i < 30; i++) frames.push(frame([150, 90, 40], 20, 6, 100 + i, 30 + i === 45 ? 1.9 : 1));
    // Shot 3: a fast move (the square jumps every frame).
    for (let i = 0; i < 30; i++) frames.push(frame([30, 120, 60], (i * 7) % 24, (i * 5) % 10, 200 + i));
    const ch = changes(frames);
    const scores = cutScores(ch);
    const cuts = detectCuts(ch, scores, thresholdFor(0.5), 12);
    expect(cuts).toEqual([30, 60]);
    // The flash is a big change, but the picture comes back.
    expect(ch.back1[45]).toBeGreaterThan(15);
    // At the highest sensitivity the fast moves still aren't cuts.
    expect(detectCuts(ch, scores, thresholdFor(1), 12)).toEqual([30, 60]);
  });

  it('keeps the clearer of two cuts closer than the minimum gap', () => {
    const frames: Uint8Array[] = [];
    for (let i = 0; i < 20; i++) frames.push(frame([40, 60, 120], 4, 4, i));
    for (let i = 0; i < 3; i++) frames.push(frame([60, 60, 110], 6, 4, 50 + i));
    for (let i = 0; i < 20; i++) frames.push(frame([200, 200, 40], 20, 8, 80 + i));
    const ch = changes(frames);
    const scores = cutScores(ch);
    const cuts = detectCuts(ch, scores, thresholdFor(0.9), 8);
    expect(cuts).toEqual([23]);
  });

  it('joins runs analyzed in parts', () => {
    const frames = Array.from({ length: 40 }, (_, i) => frame(i < 25 ? [40, 60, 120] : [200, 40, 40], 4, 4, i));
    const whole = changes(frames);
    const a = changes(frames.slice(0, 20));
    const b = changes(frames.slice(17));
    const joined = joinChanges([a, b], 3);
    expect(joined.back1.length).toBe(40);
    for (let i = 3; i < 40; i++) expect(joined.back1[i]).toBeCloseTo(whole.back1[i], 5);
    expect(detectCuts(joined, cutScores(joined), 1, 8)).toEqual([25]);
  });
});
