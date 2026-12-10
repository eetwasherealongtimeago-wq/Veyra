import { describe, expect, it } from 'vitest';
import { ease, evalAny, evalParam, setParamAt } from '../src/core/params';
import type { Param } from '../src/core/model';

describe('ease', () => {
  it('runs from 0 to 1 for every curve', () => {
    for (const k of ['linear', 'ease', 'smooth', 'easeIn', 'easeOut'] as const) {
      expect(ease(k, 0)).toBeCloseTo(0);
      expect(ease(k, 1)).toBeCloseTo(1);
    }
  });
  it('starts slowly when easing in and ends slowly when easing out', () => {
    expect(ease('easeIn', 0.5)).toBeLessThan(0.5);
    expect(ease('easeOut', 0.5)).toBeGreaterThan(0.5);
    expect(ease('ease', 0.5)).toBeCloseTo(0.5);
    expect(ease('ease', 0.25)).toBeLessThan(0.25);
    expect(ease('linear', 0.3)).toBeCloseTo(0.3);
  });
});

describe('evalParam', () => {
  const p: Param<number> = {
    value: 0,
    keys: [
      { t: 0, v: 0, interp: 'linear' },
      { t: 100, v: 10, interp: 'hold' },
      { t: 200, v: 20, interp: 'linear' },
    ],
  };
  it('interpolates per segment and holds outside the keys', () => {
    expect(evalParam(p, -50)).toBe(0);
    expect(evalParam(p, 50)).toBeCloseTo(5);
    expect(evalParam(p, 150)).toBe(10); // hold until the next key
    expect(evalParam(p, 200)).toBe(20);
    expect(evalParam(p, 999)).toBe(20);
  });
  it('uses the static value without keys', () => {
    expect(evalParam({ value: 7 }, 123)).toBe(7);
    expect(evalParam(undefined, 0, 3)).toBe(3);
  });
  it('steps non-numeric params', () => {
    const s: Param<string> = { value: 'a', keys: [{ t: 0, v: 'a', interp: 'linear' }, { t: 10, v: 'b', interp: 'linear' }] };
    expect(evalAny(s, 5, '')).toBe('a');
    expect(evalAny(s, 10, '')).toBe('b');
  });
  it('sets the static value, or a key when animated', () => {
    const q: Param<number> = { value: 1 };
    setParamAt(q, 50, 2);
    expect(q.value).toBe(2);
    expect(q.keys ?? []).toHaveLength(0);
  });
});
