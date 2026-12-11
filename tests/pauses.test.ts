import { describe, expect, it } from 'vitest';
import { autoThreshold, isFiller, levelsDb, mergeRanges, quietRuns } from '../src/core/pauses';

describe('pauses', () => {
  it('reads peak levels in dBFS', () => {
    const lv = levelsDb(new Float32Array([-1, 1, -0.05, 0.1, 0, 0]));
    expect(lv[0]).toBeCloseTo(0, 5);
    expect(lv[1]).toBeCloseTo(-20, 5);
    expect(lv[2]).toBe(-90);
  });

  it('puts the threshold under speech and above the room tone', () => {
    const speech = Array.from({ length: 600 }, (_, i) => -12 + (i % 7));
    const room = Array.from({ length: 400 }, (_, i) => -62 + (i % 5));
    const t = autoThreshold([...speech, ...room]);
    expect(t).toBeGreaterThan(-56);
    expect(t).toBeLessThan(-25);
    // Music with no quiet parts: nothing is a pause.
    const music = Array.from({ length: 1000 }, (_, i) => -14 + (i % 6));
    expect(autoThreshold(music)).toBeLessThanOrEqual(-14);
  });

  it('finds pauses longer than the minimum and keeps some quiet next to speech', () => {
    // 100 bins a second: speech 0-1 s, quiet 1-2.5 s, speech 2.5-3.5 s, quiet 3.5-3.9 s, speech to 5 s, quiet to the end.
    const n = 600;
    const covered = new Uint8Array(n).fill(1);
    const loud = new Uint8Array(n);
    for (const [a, b] of [
      [0, 100],
      [250, 350],
      [390, 500],
    ])
      loud.fill(1, a, b);
    const runs = quietRuns(covered, loud, 100, { minPause: 0.8, keep: 0.2 });
    // The last pause reaches the end of what's checked, so nothing is kept after it.
    expect(runs).toEqual([
      [120, 230],
      [520, 600],
    ]);
    // Not covered (a gap between clips) is never a pause.
    covered.fill(0, 100, 250);
    expect(quietRuns(covered, loud, 100, { minPause: 0.8, keep: 0.2 })).toEqual([[520, 600]]);
  });

  it('knows filler words and merges ranges', () => {
    expect(isFiller({ t: 0, end: 1, text: ' Um,' })).toBe(true);
    expect(isFiller({ t: 0, end: 1, text: 'umbrella' })).toBe(false);
    expect(mergeRanges([[5, 8], [1, 3], [3, 4], [7, 9]])).toEqual([
      [1, 4],
      [5, 9],
    ]);
  });
});
