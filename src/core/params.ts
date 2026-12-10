import type { Interp, Keyframe, Param } from './model';
import type { Time } from './time';

/** Eased progress for x in [0, 1]: easeIn starts slowly, easeOut ends slowly. */
export function ease(interp: Interp, x: number): number {
  switch (interp) {
    case 'hold':
      return 0;
    case 'ease':
    case 'smooth':
      return x * x * (3 - 2 * x);
    case 'easeIn':
      return x * x * x;
    case 'easeOut':
      return 1 - Math.pow(1 - x, 3);
    default:
      return x;
  }
}

/** Evaluate a numeric param at time t (relative to clip start). */
export function evalParam(param: Param<number> | undefined, t: Time, fallback = 0): number {
  if (!param) return fallback;
  const keys = param.keys;
  if (!keys || keys.length === 0) return param.value;
  if (t <= keys[0].t) return keys[0].v;
  const last = keys[keys.length - 1];
  if (t >= last.t) return last.v;
  // binary search for the segment
  let lo = 0;
  let hi = keys.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (keys[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const a = keys[lo];
  const b = keys[hi];
  const span = b.t - a.t;
  if (span <= 0) return b.v;
  const x = ease(a.interp, (t - a.t) / span);
  return a.v + (b.v - a.v) * x;
}

/** Evaluate any param: numbers interpolate, other types step (hold). */
export function evalAny<T>(param: Param<T> | undefined, t: Time, fallback: T): T {
  if (!param) return fallback;
  if (typeof param.value === 'number') return evalParam(param as unknown as Param<number>, t, fallback as unknown as number) as unknown as T;
  const keys = param.keys;
  if (!keys || keys.length === 0) return param.value;
  let v = keys[0].v;
  for (const k of keys) {
    if (k.t <= t) v = k.v;
    else break;
  }
  return v;
}

export function isAnimated(param: Param<unknown> | undefined): boolean {
  return !!param?.keys && param.keys.length > 0;
}

/**
 * Set a param's value at time t. If the param is animated, adds/updates a key at t;
 * otherwise sets the static value.
 */
export function setParamAt<T>(param: Param<T>, t: Time, v: T, interp: Interp = 'linear', tolerance = 0): void {
  if (!param.keys || param.keys.length === 0) {
    param.value = v;
    return;
  }
  const idx = param.keys.findIndex((k) => Math.abs(k.t - t) <= tolerance);
  if (idx >= 0) param.keys[idx].v = v;
  else {
    param.keys.push({ t, v, interp } as Keyframe<T>);
    param.keys.sort((a, b) => a.t - b.t);
  }
}

/** Turn animation on (adds a key with the current value at t) or off (keeps value at t). */
export function toggleAnimation(param: Param<number>, t: Time): void {
  if (param.keys && param.keys.length) {
    param.value = evalParam(param, t);
    delete param.keys;
  } else {
    param.keys = [{ t, v: param.value, interp: 'linear' }];
  }
}

export function removeKeyAt(param: Param<unknown>, t: Time, tolerance = 0): boolean {
  if (!param.keys) return false;
  const before = param.keys.length;
  param.keys = param.keys.filter((k) => Math.abs(k.t - t) > tolerance);
  if (param.keys.length === 0) delete param.keys;
  return (param.keys?.length ?? 0) !== before;
}

/** Shift all keys (used when trimming a clip's start so animation stays on the same source frames). */
export function shiftKeys(param: Param<unknown>, delta: Time): void {
  if (!param.keys) return;
  for (const k of param.keys) k.t += delta;
}

export function dbToGain(db: number): number {
  return db <= -96 ? 0 : Math.pow(10, db / 20);
}

export function gainToDb(g: number): number {
  return g <= 0 ? -Infinity : 20 * Math.log10(g);
}
