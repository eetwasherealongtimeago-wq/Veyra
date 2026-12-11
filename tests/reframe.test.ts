import { describe, expect, it } from 'vitest';
import { boxOf, positionKeys, reframePath, type Sample } from '../src/core/reframe';

const W = 100;
const H = 50;
function mask(x0: number, x1: number, y0: number, y1: number) {
  const m = new Uint8Array(W * H);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) m[y * W + x] = 255;
  return m;
}
const at = (cx: number) => ({ cx, cy: 0.4, x0: cx - 0.05, x1: cx + 0.05, y0: 0.2, y1: 0.9, area: 0.05 });

describe('smart reframe', () => {
  it('finds the subject in a mask', () => {
    const b = boxOf(mask(60, 80, 10, 50), W, H)!;
    expect(b.cx).toBeCloseTo(0.7, 2);
    expect(b.x0).toBeCloseTo(0.61, 1);
    expect(b.x1).toBeCloseTo(0.79, 1);
    // High on the subject, where a face would be.
    expect(b.cy).toBeLessThan(0.5);
    expect(boxOf(mask(0, 2, 0, 2), W, H)).toBeNull();
  });

  it('follows a moving subject smoothly and never past the picture’s edge', () => {
    const samples: Sample[] = Array.from({ length: 17 }, (_, i) => ({ t: i * 0.25, box: at(0.1 + (0.8 * i) / 16) }));
    const path = reframePath(samples, [], 4, { halfW: 0.2, halfH: 0.5 }, { mode: 'follow', smooth: 0.5 });
    expect(path[0].t).toBe(0);
    for (let i = 1; i < path.length; i++) expect(path[i].u).toBeGreaterThanOrEqual(path[i - 1].u - 1e-9);
    expect(Math.min(...path.map((p) => p.u))).toBeGreaterThanOrEqual(0.2);
    expect(Math.max(...path.map((p) => p.u))).toBeLessThanOrEqual(0.8);
    // A steady move is followed without lag, right up to the end of the shot.
    const atT = (t: number) => {
      const k = path.findIndex((p) => p.t >= t);
      const a = path[Math.max(0, k - 1)];
      const b = path[k];
      return a.u + ((b.u - a.u) * (t - a.t)) / (b.t - a.t || 1);
    };
    for (const t of [1, 2, 3, 3.5]) expect(atT(t)).toBeCloseTo(0.1 + 0.2 * t, 2);
    // It doesn't shake with the subject.
    const shaky: Sample[] = Array.from({ length: 17 }, (_, i) => ({ t: i * 0.25, box: at(0.5 + (i % 2 ? 0.03 : -0.03)) }));
    const calm = reframePath(shaky, [], 4, { halfW: 0.2, halfH: 0.5 }, { mode: 'follow', smooth: 1 });
    expect(Math.max(...calm.map((p) => Math.abs(p.u - 0.5)))).toBeLessThan(0.008);
    // No room vertically: centred.
    expect(path.every((p) => p.v === 0.5)).toBe(true);
    expect(path.some((p) => p.hold)).toBe(false);
  });

  it('holds one framing per shot and jumps at a cut', () => {
    const samples: Sample[] = [
      ...Array.from({ length: 8 }, (_, i) => ({ t: i * 0.25, box: at(0.3 + (i % 2) * 0.02) })),
      ...Array.from({ length: 8 }, (_, i) => ({ t: 2 + i * 0.25, box: i === 3 ? null : at(0.75) })),
    ];
    const path = reframePath(samples, [2], 4, { halfW: 0.2, halfH: 0.5 }, { mode: 'steady', smooth: 1 });
    expect(path.map((p) => [p.t, Math.round(p.u * 100) / 100, !!p.hold])).toEqual([
      [0, 0.32, false],
      [1.999, 0.32, true],
      [2, 0.75, false],
    ]);
    const keys = positionKeys(path, 1000, 500, 1000);
    expect(keys.x.map((k) => [k.t, k.v, k.interp])).toEqual([
      [0, 180, 'linear'],
      [1999, 180, 'hold'],
      [2000, -250, 'linear'],
    ]);
  });

  it('centres a shot with no subject', () => {
    const path = reframePath([{ t: 0, box: null }], [], 1, { halfW: 0.2, halfH: 0.5 }, { mode: 'follow', smooth: 1 });
    expect(path).toEqual([{ t: 0, u: 0.5, v: 0.5 }]);
  });
});
