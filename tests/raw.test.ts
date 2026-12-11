import { describe, expect, it } from 'vitest';
import { DEFAULT_RAW, cameraMatrix, isRaw, librawSettings, multipliers, srgbFromBt709, whiteXY } from '../src/renderer/photo/raw';

const XYZ_TO_SRGB = [
  [3.2406, -1.5372, -0.4986],
  [-0.9689, 1.8758, 0.0415],
  [0.0557, -0.204, 1.057],
];

describe('camera raw', () => {
  it('knows raw files by extension', () => {
    expect(isRaw('/a/IMG_0001.CR3')).toBe(true);
    expect(isRaw('/a/DSC.arw')).toBe(true);
    expect(isRaw('/a/photo.jpg')).toBe(false);
  });

  it('places white points on the daylight and Planckian loci', () => {
    const [x, y] = whiteXY(6504);
    expect(x).toBeCloseTo(0.3127, 3);
    expect(y).toBeCloseTo(0.329, 2);
    const [xa, ya] = whiteXY(2856); // illuminant A
    expect(xa).toBeCloseTo(0.4476, 2);
    expect(ya).toBeCloseTo(0.4074, 2);
  });

  it('turns a temperature into camera multipliers that neutralize that white', () => {
    // A camera that records linear sRGB: D65 needs no correction.
    const d65 = multipliers(XYZ_TO_SRGB, 6504, 0)!;
    d65.forEach((m) => expect(m).toBeCloseTo(1, 1));
    // Warm light makes red strong: its multiplier drops and blue's rises.
    const warm = multipliers(XYZ_TO_SRGB, 3200, 0)!;
    expect(warm[0]).toBeLessThan(0.8);
    expect(warm[2]).toBeGreaterThan(1.5);
    // Tint towards magenta lowers green.
    expect(multipliers(XYZ_TO_SRGB, 6504, 50)![1]).toBeCloseTo(Math.SQRT1_2, 2);
    expect(multipliers([[0, 0, 0]], 5000, 0)).toBeNull();
  });

  it('turns LibRaw’s BT.709 output into sRGB', () => {
    const lut = srgbFromBt709();
    // BT.709 encoding as LibRaw writes it in 16 bits.
    const bt709 = (l: number) => Math.round(65536 * (l < 0.018 ? 4.5 * l : 1.099 * l ** 0.45 - 0.099));
    const srgb = (l: number) => Math.round(255 * (l <= 0.0031308 ? 12.92 * l : 1.055 * l ** (1 / 2.4) - 0.055));
    for (const l of [0, 0.001, 0.01, 0.05, 0.18, 0.5, 0.9]) expect(Math.abs(lut[bt709(l)] - srgb(l)), String(l)).toBeLessThanOrEqual(1);
    expect(lut[65535]).toBe(255);
  });

  it('brightens highlight recovery back to the clipped exposure', () => {
    const meta = { color_data: { cam_mul: [2, 1, 1.5, 0], pre_mul: [1.8, 1, 1.4, 0] } } as never;
    expect(librawSettings({ ...DEFAULT_RAW, autoBright: false, highlights: 'clip' }, meta, true).bright).toBe(1);
    expect(librawSettings({ ...DEFAULT_RAW, autoBright: false, highlights: 'blend' }, meta, true).bright).toBe(2);
    expect(librawSettings({ ...DEFAULT_RAW, autoBright: false, highlights: 'rebuild', wb: 'daylight' }, meta, true).bright).toBeCloseTo(1.8);
    // Auto brightness sets the levels itself.
    expect(librawSettings({ ...DEFAULT_RAW, autoBright: true }, meta, true).bright).toBe(1);
  });

  it('finds the colour matrix of a DNG from a camera LibRaw doesn’t know', () => {
    const zero = [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]];
    const a = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, 0]];
    const d65 = [[2, 0, 0], [0, 2, 0], [0, 0, 2], [0, 0, 0]];
    const meta = (cam_xyz: number[][], dng: { illuminant: number; colormatrix: number[][] }[]) => ({ color_data: { cam_xyz, dng_color: dng } }) as never;
    expect(cameraMatrix(meta(a, []))).toEqual(a.slice(0, 3));
    expect(cameraMatrix(meta(zero, [{ illuminant: 17, colormatrix: a }, { illuminant: 21, colormatrix: d65 }]))).toEqual(d65.slice(0, 3));
    expect(cameraMatrix(meta(zero, [{ illuminant: 17, colormatrix: a }, { illuminant: 65535, colormatrix: zero }]))).toEqual(a.slice(0, 3));
    expect(cameraMatrix(meta(zero, []))).toBeNull();
  });
});
