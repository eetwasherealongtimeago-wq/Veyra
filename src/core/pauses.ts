/**
 * Pauses and filler words: find where nobody is speaking in the clips of a sequence, from the
 * audio level (so it works without a transcript and in any language), and filler words from
 * transcripts, as sequence-time ranges to remove.
 */
import type { TranscriptWord } from './model';

/** Level per bin in dBFS from interleaved min/max peaks, floored at -90. */
export function levelsDb(peaks: Float32Array): Float32Array {
  const n = peaks.length >> 1;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(Math.abs(peaks[i * 2]), Math.abs(peaks[i * 2 + 1]));
    out[i] = a > 3.2e-5 ? 20 * Math.log10(a) : -90;
  }
  return out;
}

function percentile(v: number[], p: number): number {
  if (!v.length) return -90;
  const s = [...v].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))];
}

/**
 * Quiet below this level (dBFS): 30 dB under the speech peaks, but clear of the noise floor.
 * When speech and floor are close (music, constant noise) there are no clear pauses, and the
 * threshold sits at the floor so little is found.
 */
export function autoThreshold(levels: ArrayLike<number>): number {
  const v = Array.from(levels);
  const floor = percentile(v, 0.1);
  const loud = percentile(v, 0.95);
  if (loud - floor < 10) return floor;
  return Math.max(floor + 6, loud - 30);
}

export interface PauseOptions {
  /** Shortest pause to remove, in seconds. */
  minPause: number;
  /** Seconds of quiet kept next to speech, so words aren't clipped. */
  keep: number;
}

/**
 * Pauses in a sequence-time grid: `covered[i]` is 1 where a clip being checked plays, `loud[i]` 1
 * where any of them is above its threshold. Returns [start, end) in bins.
 */
export function quietRuns(covered: Uint8Array, loud: Uint8Array, binsPerSec: number, o: PauseOptions): [number, number][] {
  const out: [number, number][] = [];
  const min = Math.round(o.minPause * binsPerSec);
  const keep = Math.round(o.keep * binsPerSec);
  let i = 0;
  const n = covered.length;
  while (i < n) {
    if (!covered[i] || loud[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j < n && covered[j] && !loud[j]) j++;
    if (j - i >= min) {
      // Keep some quiet next to speech; none where the run meets the edge of what's checked.
      const a = i > 0 && covered[i - 1] ? i + keep : i;
      const b = j < n && covered[j] ? j - keep : j;
      if (b - a >= Math.max(1, Math.round(0.1 * binsPerSec))) out.push([a, b]);
    }
    i = j;
  }
  return out;
}

const FILLERS = new Set(['um', 'umm', 'uh', 'uhh', 'uhm', 'er', 'erm', 'ah', 'ahh', 'hmm', 'hm', 'mm', 'mmm', 'eh']);

export const normWord = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');

export const isFiller = (w: TranscriptWord) => FILLERS.has(normWord(w.text));

/** Merge overlapping or touching ranges. */
export function mergeRanges(r: [number, number][]): [number, number][] {
  const s = r.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out: [number, number][] = [];
  for (const [a, b] of s) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}
