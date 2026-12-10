import { describe, it, expect } from 'vitest';
import { colorDescription, rollOff, sourceColor, toSdr, KNEE } from '../src/core/hdr';

const oetf = (l: number) => Math.pow(l, 1 / 2.4);
/** PQ code value for an absolute luminance in nits. */
function pq(nits: number) {
  const y = Math.pow(nits / 10000, 0.1593017578125);
  return Math.pow((0.8359375 + 18.8515625 * y) / (1 + 18.6875 * y), 78.84375);
}

describe('HDR to SDR', () => {
  it('recognizes HLG, PQ and BT.2020 sources and leaves the rest alone', () => {
    expect(sourceColor({ colorTransfer: 'arib-std-b67', colorPrimaries: 'bt2020' })).toEqual({ transfer: 1, wide: true });
    expect(sourceColor({ colorTransfer: 'smpte2084', colorPrimaries: 'bt2020' })).toEqual({ transfer: 2, wide: true });
    expect(sourceColor({ colorTransfer: 'bt2020-10', colorPrimaries: 'bt2020' })).toEqual({ transfer: 3, wide: true });
    expect(sourceColor({ colorTransfer: 'bt709', colorPrimaries: 'bt709' })).toEqual({ transfer: 0, wide: false });
    expect(sourceColor(undefined)).toEqual({ transfer: 0, wide: false });
    expect(colorDescription({ colorTransfer: 'arib-std-b67', colorPrimaries: 'bt2020' })).toBe('HDR, HLG. Shown and exported in SDR');
    expect(colorDescription({ colorTransfer: 'bt709' })).toBeNull();
    expect(toSdr([0.3, 0.6, 0.9], { transfer: 0, wide: false })).toEqual([0.3, 0.6, 0.9]);
  });

  it('keeps everything below the knee as it was graded, relative to reference white', () => {
    for (const l of [0.01, 0.05, 0.18, 0.5, KNEE - 0.01]) {
      const [r, g, b] = toSdr([pq(l * 203), pq(l * 203), pq(l * 203)], { transfer: 2, wide: false });
      expect(r).toBeCloseTo(oetf(l), 3);
      expect(g).toBeCloseTo(r, 6);
      expect(b).toBeCloseTo(r, 6);
    }
  });

  it('puts HLG reference white near SDR white and the peak at white', () => {
    const white = toSdr([0.75, 0.75, 0.75], { transfer: 1, wide: true });
    expect(white[0]).toBeGreaterThan(0.93);
    expect(white[0]).toBeLessThan(0.97);
    expect(toSdr([1, 1, 1], { transfer: 1, wide: true })[0]).toBeCloseTo(1, 3);
    expect(toSdr([pq(1000), pq(1000), pq(1000)], { transfer: 2, wide: true })[0]).toBeCloseTo(1, 3);
    // brighter than the assumed peak clips at white rather than going past it
    expect(toSdr([pq(4000), pq(4000), pq(4000)], { transfer: 2, wide: false })[0]).toBe(1);
  });

  it('rolls highlights off smoothly and keeps their hue', () => {
    expect(rollOff(KNEE)).toBe(KNEE);
    expect((rollOff(KNEE + 1e-4) - KNEE) / 1e-4).toBeCloseTo(1, 2);
    let last = 0;
    for (let x = 0; x <= 6; x += 0.05) {
      const y = rollOff(x);
      expect(y).toBeGreaterThanOrEqual(last);
      expect(y).toBeLessThanOrEqual(1);
      last = y;
    }
    // a bright orange stays orange: the ratio of linear channels is kept
    const lin = [2.4, 1.2, 0.3];
    const out = toSdr(lin.map((l) => pq(l * 203)) as [number, number, number], { transfer: 2, wide: false });
    const back = out.map((v) => Math.pow(v, 2.4));
    expect(back[1] / back[0]).toBeCloseTo(0.5, 3);
    expect(back[2] / back[0]).toBeCloseTo(0.125, 3);
  });

  it('converts BT.2020 primaries to BT.709', () => {
    // Rec. 709 red written in BT.2020 primaries comes back as pure red.
    const red2020 = [0.627404, 0.069097, 0.016391].map(oetf) as [number, number, number];
    const [r, g, b] = toSdr(red2020, { transfer: 3, wide: true });
    expect(r).toBeCloseTo(1, 2);
    expect(g).toBeCloseTo(0, 2);
    expect(b).toBeCloseTo(0, 2);
  });
});
