import { describe, expect, it } from 'vitest';
import { floodMask, growMask, maskBounds, outlineSegments } from '../src/core/pixels';

/** An RGBA image from rows of characters: '#' black, '.' white, ' ' transparent, 'r' red. */
function img(rows: string[]) {
  const h = rows.length;
  const w = rows[0].length;
  const d = new Uint8ClampedArray(w * h * 4);
  const col: Record<string, number[]> = { '#': [0, 0, 0, 255], '.': [255, 255, 255, 255], ' ': [0, 0, 0, 0], r: [255, 0, 0, 255] };
  rows.forEach((r, y) => [...r].forEach((ch, x) => d.set(col[ch], (y * w + x) * 4)));
  return { d, w, h };
}

const show = (m: Uint8Array, w: number) => Array.from({ length: m.length / w }, (_, y) => [...m.subarray(y * w, y * w + w)].map((v) => (v >= 128 ? 'x' : '.')).join(''));

describe('flood fill', () => {
  const { d, w, h } = img(['##..#', '#...#', '..r..', '#####']);

  it('fills the connected similar pixels only', () => {
    expect(show(floodMask(d, w, h, 2, 0, 0, true), w)).toEqual(['..xx.', '.xxx.', 'xx.xx', '.....']);
  });

  it('fills every similar pixel when not contiguous', () => {
    expect(show(floodMask(d, w, h, 0, 0, 0, false), w)).toEqual(['xx..x', 'x...x', '.....', 'xxxxx']);
  });

  it('takes in nearby colors within the tolerance', () => {
    // red differs from white by 255 in two channels: only a full tolerance reaches it
    expect(floodMask(d, w, h, 2, 1, 254, true)[2 * w + 2]).toBe(0);
    expect(floodMask(d, w, h, 2, 1, 255, true)[2 * w + 2]).toBe(255);
  });

  it('treats transparent pixels as one color', () => {
    const t = new Uint8ClampedArray([10, 20, 30, 0, 200, 0, 0, 0, 0, 0, 0, 255]);
    expect([...floodMask(t, 3, 1, 0, 0, 0, true)]).toEqual([255, 255, 0]);
  });

  it('returns nothing outside the image', () => {
    expect(floodMask(d, w, h, -1, 0, 0, true).some((v) => v)).toBe(false);
  });
});

describe('grow and shrink', () => {
  const w = 7;
  const h = 7;
  const dot = new Uint8Array(w * h);
  dot[3 * w + 3] = 255;

  it('grows a pixel into a disc', () => {
    expect(show(growMask(dot, w, h, 2), w)).toEqual(['.......', '...x...', '..xxx..', '.xxxxx.', '..xxx..', '...x...', '.......']);
  });

  it('shrinks from the edges, including the image border', () => {
    const full = new Uint8Array(w * h).fill(255);
    const m = growMask(full, w, h, -2);
    expect(maskBounds(m, w, h, 1, 0, 127)).toEqual({ x: 2, y: 2, w: 3, h: 3 });
  });

  it('leaves the mask alone at radius 0', () => {
    expect([...growMask(dot, w, h, 0)]).toEqual([...dot]);
  });
});

describe('outlines and bounds', () => {
  it('traces a square as four merged edges', () => {
    const w = 4;
    const m = new Uint8Array(16);
    for (const p of [5, 6, 9, 10]) m[p] = 255;
    const s = [...outlineSegments(m, w, 4)];
    const segs = Array.from({ length: s.length / 4 }, (_, i) => s.slice(i * 4, i * 4 + 4).join(','));
    expect(segs.sort()).toEqual(['1,1,1,3', '1,1,3,1', '1,3,3,3', '3,1,3,3'].sort());
  });

  it('reads one channel of interleaved data', () => {
    const rgba = new Uint8Array(3 * 2 * 4);
    rgba[(1 * 3 + 2) * 4 + 3] = 255;
    expect(maskBounds(rgba, 3, 2, 4, 3)).toEqual({ x: 2, y: 1, w: 1, h: 1 });
    expect(maskBounds(new Uint8Array(6), 3, 2)).toBeNull();
  });
});
