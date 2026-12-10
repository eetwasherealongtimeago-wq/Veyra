import { describe, it, expect } from 'vitest';
import { unrotate } from '../src/core/maskfile';

/** Turn a w×h picture clockwise by 90° steps, as a player shows a rotated file. */
function show(px: Uint8Array, w: number, h: number, quarter: number): { px: Uint8Array; w: number; h: number } {
  let cur = { px, w, h };
  for (let q = 0; q < quarter; q++) {
    const out = new Uint8Array(cur.px.length);
    // Clockwise: stored (x, y) lands at (h - 1 - y, x) in an h×w picture.
    for (let y = 0; y < cur.h; y++) for (let x = 0; x < cur.w; x++) out[x * cur.h + (cur.h - 1 - y)] = cur.px[y * cur.w + x];
    cur = { px: out, w: cur.h, h: cur.w };
  }
  return cur;
}

describe('unrotate', () => {
  const w = 5;
  const h = 3;
  const stored = Uint8Array.from({ length: w * h }, (_, i) => i + 1);
  for (const r of [0, 90, 180, 270] as const)
    it(`turns a picture shown at ${r}° back to how it was stored`, () => {
      const shown = show(stored, w, h, r / 90);
      expect(Array.from(unrotate(shown.px, shown.w, shown.h, r))).toEqual(Array.from(stored));
    });
});
