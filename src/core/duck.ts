/**
 * Ducking: lower music while someone speaks. Speech is where the speech tracks are above their
 * threshold; short gaps between words are bridged so the music doesn't pump, and the result is
 * a dB curve (`AudioProps.duck`) on each music clip that adds to its gain.
 */
import type { Keyframe } from './model';
import type { Time } from './time';

export interface DuckOptions {
  /** dB, negative. */
  amount: number;
  /** Seconds to go down, ending as speech starts. */
  down: number;
  /** Seconds to come back up after speech ends. */
  up: number;
  /** Gaps in speech shorter than this (seconds) stay ducked. */
  bridge: number;
}

/** Spans of speech on a grid ([start, end) in bins): bursts shorter than 0.15 s are ignored, short gaps bridged. */
export function speechSpans(covered: Uint8Array, loud: Uint8Array, binsPerSec: number, bridge: number): [number, number][] {
  const minSpeech = Math.round(0.15 * binsPerSec);
  const gap = Math.round(bridge * binsPerSec);
  const raw: [number, number][] = [];
  let i = 0;
  const n = loud.length;
  while (i < n) {
    if (!(covered[i] && loud[i])) {
      i++;
      continue;
    }
    let j = i;
    while (j < n && covered[j] && loud[j]) j++;
    raw.push([i, j]);
    i = j;
  }
  const out: [number, number][] = [];
  for (const r of raw) {
    const last = out[out.length - 1];
    if (last && r[0] - last[1] < gap) last[1] = r[1];
    else out.push([...r]);
  }
  return out.filter(([a, b]) => b - a >= minSpeech);
}

/**
 * Keyframes (relative to the clip start) that duck a clip from `start` to `end` during the speech
 * spans (sequence time). Spans whose fades would overlap are joined, so the level never bounces.
 */
export function duckKeys(spans: [Time, Time][], start: Time, end: Time, o: DuckOptions, flicksPerSec: number): Keyframe[] {
  const down = Math.round(o.down * flicksPerSec);
  const up = Math.round(o.up * flicksPerSec);
  // Join spans whose ramps would meet.
  const joined: [Time, Time][] = [];
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    const last = joined[joined.length - 1];
    if (last && a - down <= last[1] + up) last[1] = Math.max(last[1], b);
    else joined.push([a, b]);
  }
  const pts: [Time, number][] = [];
  for (const [a, b] of joined) {
    if (b + up <= start || a - down >= end) continue;
    pts.push([a - down, 0], [a, o.amount], [b, o.amount], [b + up, 0]);
  }
  if (!pts.length) return [];
  // Clip to the clip: the value at its edges, then the points inside.
  const at = (t: Time) => {
    if (t <= pts[0][0] || t >= pts[pts.length - 1][0]) return 0;
    for (let k = 1; k < pts.length; k++)
      if (t <= pts[k][0]) {
        const [t0, v0] = pts[k - 1];
        const [t1, v1] = pts[k];
        return t1 === t0 ? v1 : v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
      }
    return 0;
  };
  const keys: Keyframe[] = [];
  const push = (t: Time, v: number) => {
    const last = keys[keys.length - 1];
    if (last && last.t === t - start) last.v = v;
    else keys.push({ t: t - start, v: Math.round(v * 100) / 100, interp: 'linear' });
  };
  if (pts[0][0] < start) push(start, at(start));
  for (const [t, v] of pts) if (t >= start && t <= end) push(t, v);
  if (pts[pts.length - 1][0] > end) push(end, at(end));
  return keys;
}
