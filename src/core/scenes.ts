/**
 * Scene cut detection: how much each frame differs from the ones before it, and where the
 * picture changes to another shot.
 *
 * Frames are compared as small HSV images (hue weighted by saturation, so grey noise doesn't
 * count as colour change). A frame's score is its change from the previous frame relative to
 * the changes around it, so a cut stands out in a fast handheld shot as well as in a still one,
 * and a flash (a frame or two that differ, then the picture returns) is not taken for a cut.
 */

/** Change values are on a 0 to 255 scale; below this a change is never a cut at normal sensitivity. */
const MIN_CHANGE = 15;
/** At normal sensitivity a cut changes the picture this many times more than the frames around it. */
const MIN_RATIO = 3;
/** Frames on each side that set the local level of change. */
const WINDOW = 2;

/** A frame as 8-bit H, S, V per pixel (hue around the full 0 to 255 circle). */
export function hsvFrame(rgba: Uint8ClampedArray | Uint8Array, pixels: number): Uint8Array {
  const out = new Uint8Array(pixels * 3);
  for (let i = 0; i < pixels; i++) {
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
    const max = Math.max(r, g, b);
    const d = max - Math.min(r, g, b);
    let h = 0;
    if (d > 0) {
      if (max === r) h = (g - b) / d;
      else if (max === g) h = 2 + (b - r) / d;
      else h = 4 + (r - g) / d;
      h = ((h / 6 + 1) % 1) * 256;
    }
    out[i * 3] = Math.round(h) & 255;
    out[i * 3 + 1] = max ? Math.round((d / max) * 255) : 0;
    out[i * 3 + 2] = max;
  }
  return out;
}

/** How different two frames look, 0 (same) to about 255. */
export function frameChange(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length) / 3;
  if (!n) return 0;
  let dh = 0;
  let ds = 0;
  let dv = 0;
  for (let i = 0; i < n * 3; i += 3) {
    let h = Math.abs(a[i] - b[i]);
    if (h > 128) h = 256 - h;
    // Hue means little where there's hardly any colour.
    dh += h * 2 * (Math.min(a[i + 1], b[i + 1]) / 255);
    ds += Math.abs(a[i + 1] - b[i + 1]);
    dv += Math.abs(a[i + 2] - b[i + 2]);
  }
  return (dh + ds + dv) / (3 * n);
}

/**
 * Per-frame changes of a run of frames: `back1[i]` is frame i against frame i − 1, `back2[i]`
 * against i − 2 and `back3[i]` against i − 3 (NaN where there's no such frame).
 */
export interface FrameChanges {
  back1: Float32Array;
  back2: Float32Array;
  back3: Float32Array;
}

/**
 * Cut score per frame: 1 is a cut at normal sensitivity, higher is clearer. It needs both a large
 * change and a change much larger than the frames around it.
 */
export function cutScores(ch: FrameChanges): Float32Array {
  const d = ch.back1;
  const n = d.length;
  const out = new Float32Array(n);
  for (let i = 1; i < n; i++) {
    const v = d[i];
    if (!(v > 0)) continue;
    let sum = 0;
    let k = 0;
    for (let j = Math.max(1, i - WINDOW); j <= Math.min(n - 1, i + WINDOW); j++)
      if (j !== i && Number.isFinite(d[j])) {
        sum += d[j];
        k++;
      }
    const level = k ? sum / k : 0;
    const ratio = v / Math.max(level, 0.5);
    out[i] = Math.min(v / MIN_CHANGE, ratio / MIN_RATIO);
  }
  return out;
}

/**
 * A frame or two that differ and then the picture comes back (a flash, a glitch): frame i starts
 * one when a frame shortly after matches the one before i, and ends one when it matches a frame
 * shortly before i − 1.
 */
function isFlash(ch: FrameChanges, i: number): boolean {
  const v = ch.back1[i];
  const n = ch.back1.length;
  const back = (arr: Float32Array, j: number) => (j < n && Number.isFinite(arr[j]) ? arr[j] : Infinity);
  return Math.min(back(ch.back2, i + 1), back(ch.back3, i + 2), back(ch.back2, i), back(ch.back3, i)) < v * 0.35;
}

/** Score above which a frame is a cut, for a sensitivity from 0 (fewest cuts) to 1 (most). */
export function thresholdFor(sensitivity: number): number {
  const s = Math.min(1, Math.max(0, sensitivity));
  // 0.5 is normal (1); each end doubles or halves it.
  return Math.pow(2, 1 - 2 * s);
}

/**
 * Frames (indices into the run) where a new shot starts. Cuts closer than `minGap` frames keep
 * the clearer one.
 */
export function detectCuts(ch: FrameChanges, scores: Float32Array, threshold: number, minGap: number): number[] {
  const cuts: number[] = [];
  for (let i = 1; i < scores.length; i++) {
    if (scores[i] < threshold || isFlash(ch, i)) continue;
    const last = cuts[cuts.length - 1];
    if (last != null && i - last < minGap) {
      if (scores[i] > scores[last]) cuts[cuts.length - 1] = i;
      continue;
    }
    cuts.push(i);
  }
  return cuts;
}

/** Join runs analyzed in parts; each part after the first starts with `overlap` frames of the one before. */
export function joinChanges(parts: FrameChanges[], overlap: number): FrameChanges {
  const pick = (k: keyof FrameChanges) => {
    const total = parts.reduce((s, p, i) => s + p[k].length - (i ? overlap : 0), 0);
    const out = new Float32Array(total);
    let at = 0;
    parts.forEach((p, i) => {
      const a = p[k].subarray(i ? overlap : 0);
      out.set(a, at);
      at += a.length;
    });
    return out;
  };
  return { back1: pick('back1'), back2: pick('back2'), back3: pick('back3') };
}
