import { describe, expect, it } from 'vitest';
import { circles, defaultFocus } from '../src/renderer/photo/lensblur';

describe('lens blur', () => {
  const depth = Uint8Array.from([0, 64, 128, 192, 255]);

  it('keeps the focus band sharp and blurs more the further a pixel is from it', () => {
    const c = circles(depth, { focus: 128 / 255, range: 0.2, radius: 20, near: true });
    expect(c[2]).toBe(0);
    expect(c[1]).toBeGreaterThan(0);
    expect(c[0]).toBeGreaterThan(c[1]);
    expect(c[3]).toBeGreaterThan(0);
    expect(c[4]).toBeGreaterThan(c[3]);
    expect(Math.max(...c)).toBeLessThanOrEqual(20);
  });

  it('leaves the foreground sharp when only the background should blur', () => {
    const c = circles(depth, { focus: 128 / 255, range: 0, radius: 20, near: false });
    expect(c[3]).toBe(0);
    expect(c[4]).toBe(0);
    expect(c[0]).toBeGreaterThan(0);
  });

  it('starts the focus on the nearest part of the centre', () => {
    const w = 40;
    const h = 30;
    const d = new Uint8Array(w * h).fill(40);
    for (let y = 12; y < 18; y++) for (let x = 22; x < 28; x++) d[y * w + x] = 230;
    const f = defaultFocus(d, w, h);
    expect(f.focus).toBeCloseTo(230 / 255, 2);
    expect(f.x).toBeCloseTo(24.5, 0);
    expect(f.y).toBeCloseTo(14.5, 0);
  });
});
