/**
 * Time in Veyra is an integer number of *flicks* (1/705,600,000 s).
 * Every common video frame rate (incl. NTSC 1000/1001 rates) and audio sample
 * rate divides evenly into a whole number of flicks, so edits stay exact and
 * a JS number holds ~147 days without precision loss.
 */
export type Time = number;

export const FLICKS = 705_600_000;

export interface Rational {
  num: number;
  den: number;
}

export const RATES = {
  '23.976': { num: 24000, den: 1001 },
  '24': { num: 24, den: 1 },
  '25': { num: 25, den: 1 },
  '29.97': { num: 30000, den: 1001 },
  '30': { num: 30, den: 1 },
  '48': { num: 48, den: 1 },
  '50': { num: 50, den: 1 },
  '59.94': { num: 60000, den: 1001 },
  '60': { num: 60, den: 1 },
  '120': { num: 120, den: 1 },
} as const satisfies Record<string, Rational>;

export function rateToFloat(r: Rational): number {
  return r.num / r.den;
}

export function rateLabel(r: Rational): string {
  const f = r.num / r.den;
  return Number.isInteger(f) ? String(f) : f.toFixed(3).replace(/0+$/, '');
}

/** Best rational for a float frame rate (snaps 29.97 → 30000/1001 etc.). */
export function rateFromFloat(fps: number): Rational {
  if (!Number.isFinite(fps) || fps <= 0) return { num: 30, den: 1 };
  for (const r of Object.values(RATES)) if (Math.abs(r.num / r.den - fps) < 0.005) return { ...r };
  const rounded = Math.round(fps);
  if (Math.abs(rounded - fps) < 0.001) return { num: rounded, den: 1 };
  const ntsc = Math.round(fps * 1.001);
  if (Math.abs((ntsc * 1000) / 1001 - fps) < 0.002) return { num: ntsc * 1000, den: 1001 };
  return { num: Math.round(fps * 1000), den: 1000 };
}

export function secondsToTime(s: number): Time {
  return Math.round(s * FLICKS);
}

export function timeToSeconds(t: Time): number {
  return t / FLICKS;
}

/** Duration of one frame in flicks (exact for all standard rates). */
export function frameDuration(rate: Rational): Time {
  return Math.round((FLICKS * rate.den) / rate.num);
}

/** Index of the frame that contains time t (floor). */
export function timeToFrame(t: Time, rate: Rational): number {
  return Math.floor((t * rate.num) / (FLICKS * rate.den) + 1e-9);
}

export function frameToTime(frame: number, rate: Rational): Time {
  return Math.round((frame * FLICKS * rate.den) / rate.num);
}

/** Snap a time to the nearest frame boundary. */
export function snapToFrame(t: Time, rate: Rational): Time {
  return frameToTime(Math.round((t * rate.num) / (FLICKS * rate.den)), rate);
}

/** Snap down to the start of the frame containing t. */
export function floorToFrame(t: Time, rate: Rational): Time {
  return frameToTime(timeToFrame(t, rate), rate);
}

export function samplesToTime(samples: number, sampleRate: number): Time {
  return Math.round((samples * FLICKS) / sampleRate);
}

export function timeToSamples(t: Time, sampleRate: number): number {
  return Math.round((t * sampleRate) / FLICKS);
}

function pad(n: number, w = 2): string {
  return String(Math.trunc(n)).padStart(w, '0');
}

/** Whether a rate conventionally uses drop-frame timecode. */
export function isDropFrameRate(rate: Rational): boolean {
  return rate.den === 1001 && (rate.num === 30000 || rate.num === 60000);
}

/**
 * SMPTE timecode. Drop-frame (;) for 29.97/59.94 unless dropFrame=false.
 * Negative times are prefixed with '-'.
 */
export function formatTimecode(t: Time, rate: Rational, opts: { dropFrame?: boolean; offset?: Time } = {}): string {
  const tt = t + (opts.offset ?? 0);
  const neg = tt < 0;
  let frame = timeToFrame(Math.abs(tt), rate);
  const fps = Math.round(rate.num / rate.den);
  const drop = (opts.dropFrame ?? true) && isDropFrameRate(rate);
  if (drop) {
    const dropFrames = fps === 60 ? 4 : 2;
    const framesPer10Min = fps * 60 * 10 - dropFrames * 9;
    const framesPerMin = fps * 60 - dropFrames;
    const d = Math.floor(frame / framesPer10Min);
    const m = frame % framesPer10Min;
    frame += dropFrames * 9 * d + (m > dropFrames ? dropFrames * Math.floor((m - dropFrames) / framesPerMin) : 0);
  }
  const ff = frame % fps;
  const totalSec = Math.floor(frame / fps);
  const ss = totalSec % 60;
  const mm = Math.floor(totalSec / 60) % 60;
  const hh = Math.floor(totalSec / 3600);
  return `${neg ? '-' : ''}${pad(hh)}:${pad(mm)}:${pad(ss)}${drop ? ';' : ':'}${pad(ff)}`;
}

/**
 * Parse user-entered timecode. Accepts "01:02:03:04", "1:02:03;04", "123" (frames),
 * "+10"/"-10" (relative frames, returned with relative=true), "2s", "1.5s".
 */
export function parseTimecode(input: string, rate: Rational): { time: Time; relative: boolean } | null {
  const s = input.trim();
  if (!s) return null;
  const rel = /^[+-]/.test(s);
  const sign = s.startsWith('-') ? -1 : 1;
  const body = rel ? s.slice(1).trim() : s;
  const secMatch = /^(\d+(?:\.\d+)?)\s*s$/i.exec(body);
  if (secMatch) return { time: sign * secondsToTime(Number(secMatch[1])), relative: rel };
  if (/^\d+$/.test(body)) {
    // Plain digits: if longer than 2 digits and not relative, interpret like NLEs: "1000" = 00:00:10:00
    if (!rel && body.length > 2) {
      const padded = body.padStart(8, '0');
      return parseTimecode(`${padded.slice(0, 2)}:${padded.slice(2, 4)}:${padded.slice(4, 6)}:${padded.slice(6, 8)}`, rate);
    }
    return { time: sign * frameToTime(Number(body), rate), relative: rel };
  }
  const parts = body.split(/[:;.]/).map((p) => Number(p));
  if (parts.some((p) => !Number.isFinite(p))) return null;
  while (parts.length < 4) parts.unshift(0);
  const [hh, mm, ss, ff] = parts.slice(-4);
  const fps = Math.round(rate.num / rate.den);
  let frames = ((hh * 60 + mm) * 60 + ss) * fps + ff;
  if (isDropFrameRate(rate) && body.includes(';')) {
    const dropFrames = fps === 60 ? 4 : 2;
    const totalMinutes = hh * 60 + mm;
    frames -= dropFrames * (totalMinutes - Math.floor(totalMinutes / 10));
  }
  return { time: sign * frameToTime(frames, rate), relative: rel };
}

/** Compact human duration, e.g. "1:23" or "1:02:03". */
export function formatDuration(t: Time): string {
  const total = Math.max(0, Math.round(t / FLICKS));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}
