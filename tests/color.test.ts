import { describe, expect, it } from 'vitest';
import { isVisibleColor, parseColor, toHex } from '@core/color';

describe('colour strings', () => {
  it('parses the stored forms', () => {
    expect(parseColor('#fff')).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseColor('#F2558E')).toEqual({ r: 242, g: 85, b: 142, a: 1 });
    expect(parseColor('#00000080')!.a).toBeCloseTo(128 / 255);
    expect(parseColor('rgba(0,0,0,0.5)')).toEqual({ r: 0, g: 0, b: 0, a: 0.5 });
    expect(parseColor('rgb(10 20 30 / 50%)')).toEqual({ r: 10, g: 20, b: 30, a: 0.5 });
    expect(parseColor('transparent')).toEqual({ r: 0, g: 0, b: 0, a: 0 });
    expect(parseColor('')).toEqual({ r: 0, g: 0, b: 0, a: 0 });
    expect(parseColor('rgba(a,b,c)')).toBeNull();
    expect(parseColor('#12345')).toBeNull();
  });

  it('writes hex, with alpha only when not opaque', () => {
    expect(toHex({ r: 255, g: 0, b: 128, a: 1 })).toBe('#ff0080');
    expect(toHex(parseColor('rgba(0,0,0,0.5)')!)).toBe('#00000080');
    expect(toHex(parseColor('transparent')!)).toBe('#00000000');
  });

  it('knows when a colour draws nothing', () => {
    expect(isVisibleColor('transparent')).toBe(false);
    expect(isVisibleColor('')).toBe(false);
    expect(isVisibleColor('#11223300')).toBe(false);
    expect(isVisibleColor('#000000b0')).toBe(true);
    expect(isVisibleColor('#000')).toBe(true);
  });
});
