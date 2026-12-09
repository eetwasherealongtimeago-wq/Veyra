import { describe, expect, it } from 'vitest';
import { FLICKS, RATES, formatTimecode, frameDuration, frameToTime, parseTimecode, rateFromFloat, samplesToTime, timeToFrame, snapToFrame } from '@core/time';

describe('time', () => {
  it('represents standard frame rates exactly', () => {
    for (const r of Object.values(RATES)) {
      const fd = frameDuration(r);
      expect(Number.isInteger((FLICKS * r.den) / r.num)).toBe(true);
      expect(frameToTime(1000, r)).toBe(fd * 1000);
      expect(timeToFrame(frameToTime(12345, r), r)).toBe(12345);
    }
  });
  it('represents common sample rates exactly', () => {
    for (const sr of [8000, 16000, 22050, 32000, 44100, 48000, 88200, 96000, 192000]) {
      expect(Number.isInteger(FLICKS / sr)).toBe(true);
      expect(samplesToTime(sr, sr)).toBe(FLICKS);
    }
  });
  it('formats non-drop and drop-frame timecode', () => {
    expect(formatTimecode(frameToTime(25 * 3600 + 25 * 61 + 3, RATES['25']), RATES['25'])).toBe('01:01:01:03');
    // 29.97 DF: frame 1800 is 00:01:00;02
    expect(formatTimecode(frameToTime(1800, RATES['29.97']), RATES['29.97'])).toBe('00:01:00;02');
    expect(formatTimecode(frameToTime(17982, RATES['29.97']), RATES['29.97'])).toBe('00:10:00;00');
  });
  it('parses timecode round trip including drop-frame', () => {
    for (const f of [0, 1, 1799, 1800, 17982, 107892]) {
      const tc = formatTimecode(frameToTime(f, RATES['29.97']), RATES['29.97']);
      const parsed = parseTimecode(tc, RATES['29.97'])!;
      expect(timeToFrame(parsed.time, RATES['29.97'])).toBe(f);
    }
    expect(parseTimecode('+10', RATES['25'])).toEqual({ time: frameToTime(10, RATES['25']), relative: true });
    expect(timeToFrame(parseTimecode('1000', RATES['25'])!.time, RATES['25'])).toBe(250);
    expect(parseTimecode('2s', RATES['25'])!.time).toBe(2 * FLICKS);
  });
  it('snaps float rates', () => {
    expect(rateFromFloat(29.97002997)).toEqual({ num: 30000, den: 1001 });
    expect(rateFromFloat(25)).toEqual({ num: 25, den: 1 });
    expect(rateFromFloat(23.976)).toEqual({ num: 24000, den: 1001 });
  });
  it('snaps to frames', () => {
    const r = RATES['24'];
    expect(snapToFrame(frameToTime(10, r) + 100, r)).toBe(frameToTime(10, r));
  });
});

import { sampleCurve, parseCube } from '@core/curves';
describe('curves', () => {
  it('identity without points and monotone through points', () => {
    const id = sampleCurve([]);
    expect(id[0]).toBe(0);
    expect(id[255]).toBeCloseTo(1);
    const c = sampleCurve([
      [0, 0],
      [0.25, 0.15],
      [0.75, 0.85],
      [1, 1],
    ]);
    for (let i = 1; i < c.length; i++) expect(c[i]).toBeGreaterThanOrEqual(c[i - 1] - 1e-6);
    expect(c[64]).toBeCloseTo(0.15, 1);
  });
  it('parses .cube LUTs', () => {
    const lines = ['TITLE "t"', 'LUT_3D_SIZE 2'];
    for (let b = 0; b < 2; b++) for (let g = 0; g < 2; g++) for (let r = 0; r < 2; r++) lines.push(`${r} ${g} ${b}`);
    const lut = parseCube(lines.join('\n'));
    expect(lut.size).toBe(2);
    expect(lut.data.length).toBe(24);
    expect(() => parseCube('LUT_3D_SIZE 2\n0 0 0')).toThrow(/Expected/);
  });
});
