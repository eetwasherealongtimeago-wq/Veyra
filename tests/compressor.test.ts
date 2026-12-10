import { describe, expect, it } from 'vitest';
import { nodeMakeupDb } from '../src/engine/audio/compressor';

describe('compressor node makeup gain', () => {
  it('matches the closed form for a hard knee', () => {
    // Full-scale output is T(1 - 1/R) dB; makeup is 0.6 of its inverse.
    for (const [t, r] of [[-24.5, 20], [-1.5, 20], [-18, 3], [-40, 10]]) expect(nodeMakeupDb(t, 0, r)).toBeCloseTo(-0.6 * t * (1 - 1 / r), 4);
  });

  it('is zero when nothing is compressed', () => {
    expect(Math.abs(nodeMakeupDb(0, 0, 20))).toBeLessThan(1e-9);
    // Ratio 1 with a knee: the node's knee curve still bends a little.
    expect(Math.abs(nodeMakeupDb(-10, 6, 1))).toBeLessThan(0.1);
  });

  it('grows with lower thresholds and higher ratios, with a soft knee', () => {
    const base = nodeMakeupDb(-18, 6, 3);
    expect(base).toBeGreaterThan(0);
    expect(nodeMakeupDb(-30, 6, 3)).toBeGreaterThan(base);
    expect(nodeMakeupDb(-18, 6, 8)).toBeGreaterThan(base);
    // A soft knee moves the curve, so the makeup differs a little from a hard knee's.
    expect(nodeMakeupDb(-18, 0, 3)).toBeCloseTo(7.2, 6);
    expect(Math.abs(base - 7.2)).toBeLessThan(2);
  });
});
