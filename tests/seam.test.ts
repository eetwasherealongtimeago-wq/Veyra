import { describe, expect, it } from 'vitest';
import { matchEdges } from '../src/renderer/photo/seam';

const W = 160;
const H = 120;
const grad = (x: number, y: number) => [40 + x * 0.8, 60 + y * 0.6, 150 - x * 0.3];

function scene(fillOffset: number[], texture: (x: number, y: number) => number) {
  const orig = new Uint8ClampedArray(W * H * 4);
  const fill = new Uint8ClampedArray(W * H * 4);
  const hole = new Uint8Array(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const g = grad(x, y);
      const inside = (x - 80) ** 2 / 40 ** 2 + (y - 60) ** 2 / 30 ** 2 < 1;
      hole[i] = inside ? 255 : 0;
      for (let k = 0; k < 3; k++) {
        orig[i * 4 + k] = g[k];
        fill[i * 4 + k] = inside ? g[k] + fillOffset[k] + texture(x, y) : g[k];
      }
      orig[i * 4 + 3] = fill[i * 4 + 3] = 255;
    }
  return { orig, fill, hole };
}

describe('seamless fill edges', () => {
  it('takes out a colour drift so the fill meets its surroundings', () => {
    const { orig, fill, hole } = scene([25, -20, 15], () => 0);
    matchEdges(fill, orig, hole, W, H);
    // Off by at most the gradient across the rim, from a drift of 25.
    let worst = 0;
    let sum = 0;
    let n = 0;
    for (let i = 0; i < W * H; i++)
      if (hole[i])
        for (let k = 0; k < 3; k++) {
          const d = Math.abs(fill[i * 4 + k] - orig[i * 4 + k]);
          worst = Math.max(worst, d);
          sum += d;
          n++;
        }
    expect(worst).toBeLessThanOrEqual(6);
    expect(sum / n).toBeLessThan(2);
  });

  it('keeps the fill’s own texture', () => {
    const tex = (x: number, y: number) => ((x >> 1) + (y >> 1)) % 2 ? 12 : -12;
    const { orig, fill, hole } = scene([20, 20, 20], tex);
    matchEdges(fill, orig, hole, W, H);
    // In the middle of the hole the checker is still there, centred on the picture.
    let sum = 0;
    let amp = 0;
    let n = 0;
    for (let y = 50; y < 70; y++)
      for (let x = 70; x < 90; x++) {
        const i = y * W + x;
        const d = fill[i * 4] - orig[i * 4];
        sum += d;
        amp += Math.abs(d - tex(x, y));
        n++;
      }
    expect(Math.abs(sum / n)).toBeLessThan(3);
    expect(amp / n).toBeLessThan(3);
  });

  it('leaves everything outside the hole alone', () => {
    const { orig, fill, hole } = scene([30, 30, 30], () => 0);
    const before = fill.slice();
    matchEdges(fill, orig, hole, W, H);
    for (let i = 0; i < W * H; i++) if (!hole[i]) expect(fill[i * 4]).toBe(before[i * 4]);
  });
});
