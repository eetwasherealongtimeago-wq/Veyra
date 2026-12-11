import { describe, expect, it } from 'vitest';
import { duckKeys, speechSpans } from '../src/core/duck';

const S = 1000; // "flicks" per second, for readable numbers
const o = { amount: -15, down: 0.5, up: 1, bridge: 1 };

describe('ducking', () => {
  it('bridges short gaps between words and ignores clicks', () => {
    const n = 1000; // 10 s at 100 bins a second
    const covered = new Uint8Array(n).fill(1);
    const loud = new Uint8Array(n);
    loud.fill(1, 100, 200); // 1-2 s
    loud.fill(1, 250, 300); // 2.5-3 s: a 0.5 s gap, bridged
    loud.fill(1, 500, 510); // a 0.1 s click, ignored
    loud.fill(1, 700, 800); // 7-8 s
    expect(speechSpans(covered, loud, 100, 1)).toEqual([
      [100, 300],
      [700, 800],
    ]);
    expect(speechSpans(covered, loud, 100, 0.2)).toEqual([
      [100, 200],
      [250, 300],
      [700, 800],
    ]);
  });

  it('ramps down before speech and back up after it', () => {
    expect(duckKeys([[2 * S, 4 * S]], 0, 10 * S, o, S).map((k) => [k.t, k.v])).toEqual([
      [1500, 0],
      [2000, -15],
      [4000, -15],
      [5000, 0],
    ]);
  });

  it('joins stretches whose ramps would meet, so the music doesn’t bounce', () => {
    const keys = duckKeys(
      [
        [2 * S, 4 * S],
        [4.8 * S, 6 * S],
      ],
      0,
      10 * S,
      o,
      S,
    );
    expect(keys.map((k) => [k.t, k.v])).toEqual([
      [1500, 0],
      [2000, -15],
      [6000, -15],
      [7000, 0],
    ]);
  });

  it('keys are relative to the clip and cut at its edges', () => {
    // Clip from 3 s to 4.5 s: already down at its start, half way back up at its end.
    const keys = duckKeys([[2 * S, 4 * S]], 3 * S, 4.5 * S, o, S);
    expect(keys.map((k) => [k.t, k.v])).toEqual([
      [0, -15],
      [1000, -15],
      [1500, -7.5],
    ]);
    expect(duckKeys([[2 * S, 4 * S]], 6 * S, 9 * S, o, S)).toEqual([]);
  });
});
