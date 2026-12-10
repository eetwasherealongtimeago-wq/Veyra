import { describe, expect, it } from 'vitest';
import { apply, compose, correction, decodeMotion, edgeZoom, encodeMotion, followedWindow, IDENT, invert, motionFrameAt, smooth, textureWarp, trackerSample, type Sim, type StabilizeOptions, type Tracker } from '@core/tracking';

const rot = (deg: number, s = 1, tx = 0, ty = 0): Sim => ({ a: s * Math.cos((deg * Math.PI) / 180), b: s * Math.sin((deg * Math.PI) / 180), tx, ty });
const opts = (o: Partial<StabilizeOptions> = {}): StabilizeOptions => ({ method: 'smooth', smoothness: 50, rotation: true, zoom: true, crop: false, extraZoom: 0, ...o });

describe('tracking', () => {
  it('composes and inverts similarities', () => {
    const m = rot(10, 1.1, 0.02, -0.01);
    const n = rot(-3, 0.95, -0.03, 0.04);
    const [x, y] = apply(compose(m, n), 0.2, -0.1);
    const [x2, y2] = apply(m, ...apply(n, 0.2, -0.1));
    expect(x).toBeCloseTo(x2, 12);
    expect(y).toBeCloseTo(y2, 12);
    const id = compose(m, invert(m));
    expect(id.a).toBeCloseTo(1, 12);
    expect(id.b).toBeCloseTo(0, 12);
    expect(id.tx).toBeCloseTo(0, 12);
  });

  it('stores steps as a path and reads it back', () => {
    const steps = [rot(1, 1, 0.01, 0), rot(1, 1, 0.01, 0), rot(-2, 1.02, 0, 0.005)];
    const m = decodeMotion(encodeMotion(120, 30, 9 / 16, steps, 2))!;
    expect(m.first).toBe(120);
    expect(m.ref).toBe(2);
    expect(m.poses).toHaveLength(4);
    expect(m.poses[0]).toEqual({ x: 0, y: 0, angle: 0, zoom: 0 });
    expect(m.poses[2].angle).toBeCloseTo((2 * Math.PI) / 180, 6);
    expect(m.poses[3].zoom).toBeCloseTo(Math.log(1.02), 6);
    expect(decodeMotion([2, 0, 30, 1, 1, 0, 0, 0, 0, 0])).toBeNull();
    expect(decodeMotion([1, 0, 30, 1, 2, 0, 0, 0, 0, 0])).toBeNull();
    expect(decodeMotion([])).toBeNull();
  });

  it('keeps straight lines straight when smoothing, ends included', () => {
    const v = Float64Array.from({ length: 50 }, (_, i) => 3 + 0.5 * i);
    const s = smooth(v, 6);
    for (let i = 0; i < 50; i++) expect(s[i]).toBeCloseTo(v[i], 9);
    // Shake on a slow pan: the pan stays, the shake goes, at the ends too.
    const noisy = Float64Array.from({ length: 200 }, (_, i) => 0.001 * i + Math.sin(i * 2.1 + 0.7) * 0.01);
    const sm = smooth(noisy, 10);
    for (let i = 0; i < 200; i++) expect(Math.abs(sm[i] - 0.001 * i)).toBeLessThan(0.0025);
  });

  it('locks a shaking shot to its reference frame', () => {
    // The picture drifts right and wobbles; locking undoes the move frame by frame.
    const steps: Sim[] = [];
    for (let k = 0; k < 40; k++) steps.push(rot(Math.sin(k) * 0.5, 1, 0.004 + Math.sin(k * 1.7) * 0.003, Math.cos(k * 1.3) * 0.002));
    const m = decodeMotion(encodeMotion(0, 30, 0.5625, steps, 5))!;
    const c = correction(m, opts({ method: 'lock' }));
    // A point of frame 5 is wherever the path took it in frame k; the warp puts it back.
    const t5 = { a: Math.exp(m.poses[5].zoom) * Math.cos(m.poses[5].angle), b: Math.exp(m.poses[5].zoom) * Math.sin(m.poses[5].angle), tx: m.poses[5].x, ty: m.poses[5].y };
    for (const k of [0, 12, 39]) {
      const p = m.poses[k];
      const tk = { a: Math.exp(p.zoom) * Math.cos(p.angle), b: Math.exp(p.zoom) * Math.sin(p.angle), tx: p.x, ty: p.y };
      const inFrameK = apply(compose(tk, invert(t5)), 0.1, 0.05);
      const w = { a: c.warps[k * 4], b: c.warps[k * 4 + 1], tx: c.warps[k * 4 + 2], ty: c.warps[k * 4 + 3] };
      const [x, y] = apply(w, ...inFrameK);
      expect(x).toBeCloseTo(0.1, 5);
      expect(y).toBeCloseTo(0.05, 5);
    }
  });

  it('leaves rotation alone when told to', () => {
    const steps = Array.from({ length: 30 }, (_, k) => rot(k % 2 ? 2 : -2, 1, k % 2 ? 0.01 : -0.01, 0));
    const c = correction(decodeMotion(encodeMotion(0, 30, 0.5625, steps))!, opts({ method: 'lock', rotation: false, zoom: false }));
    for (let k = 0; k < 30; k++) {
      expect(c.warps[k * 4]).toBeCloseTo(1, 9);
      expect(c.warps[k * 4 + 1]).toBeCloseTo(0, 9);
    }
  });

  it('zooms just enough to hide the edges', () => {
    // One frame shifted right by 5 % of the width needs a 1 / (1 − 0.1) zoom.
    const warps = Float64Array.from([1, 0, 0, 0, 1, 0, 0.05, 0]);
    expect(edgeZoom(warps, 0.5625)).toBeCloseTo(1 / 0.9, 6);
    expect(edgeZoom(Float64Array.from([1, 0, 0, 0]), 0.5625)).toBe(1);
    // A 2° turn of a 16:9 frame
    const r = rot(2);
    const z = edgeZoom(Float64Array.from([r.a, r.b, 0, 0]), 0.5625);
    // cos θ + (width / height) sin θ, from the corner that swings furthest vertically
    expect(z).toBeCloseTo(Math.cos(Math.PI / 90) + (16 / 9) * Math.sin(Math.PI / 90), 6);
    const steps = [{ ...IDENT, tx: 0.05 }];
    const c = correction(decodeMotion(encodeMotion(0, 30, 0.5625, steps))!, opts({ method: 'lock', crop: true, extraZoom: 10 }));
    expect(c.needed).toBeCloseTo(1 / 0.9, 5);
    expect(c.scale).toBeCloseTo((1 / 0.9) * 1.1, 5);
  });

  it('maps a warp to texture coordinates', () => {
    // Warp moves the picture 0.1 frame widths left; the output samples 0.1 to the right.
    const c = { warps: Float64Array.from([1, 0, -0.1, 0]), scale: 1, needed: 1 };
    const [r0, r1] = textureWarp(c, 0, 0.5);
    const u = r0[0] * 0 + r0[1] * 0 + r0[2] + 0.5;
    const v = r1[0] * 0 + r1[1] * 0 + r1[2] + 0.5;
    expect(u).toBeCloseTo(0.6, 9);
    expect(v).toBeCloseTo(0.5, 9);
    // A 90° turn in a 2:1 frame: output right edge (u = 1) samples the source's bottom edge.
    const q = rot(90);
    const [a0, a1] = textureWarp({ warps: Float64Array.from([q.a, q.b, 0, 0]), scale: 1, needed: 1 }, 0, 0.5);
    const uu = a0[0] * 0.25 + a0[1] * 0 + a0[2] + 0.5;
    const vv = a1[0] * 0.25 + a1[1] * 0 + a1[2] + 0.5;
    expect(uu).toBeCloseTo(0.5, 9);
    expect(vv).toBeCloseTo(0, 9);
  });

  it('finds the frame for a source time', () => {
    const h = { first: 30, fps: 30, count: 60 };
    expect(motionFrameAt(h, 1)).toBe(0);
    expect(motionFrameAt(h, 2.99)).toBe(59);
    expect(motionFrameAt(h, 3)).toBe(-1);
    expect(motionFrameAt(h, 0.5)).toBe(-1);
  });
});

describe('trackers', () => {
  const tracker: Tracker = { id: 't1', name: 'Tracker 1', w: 0.1, h: 0.1, fps: 30, samples: { 10: [0, 0, 1, 0], 11: [0.01, 0, 1, 0], 20: [0.1, 0.05, 1.2, 0.1] } };

  it('reads the nearest tracked frame, holding the ends', () => {
    expect(trackerSample(tracker, 10)!.frame).toBe(10);
    expect(trackerSample(tracker, 4)!.frame).toBe(10);
    expect(trackerSample(tracker, 14)!.frame).toBe(11);
    expect(trackerSample(tracker, 17)!.frame).toBe(20);
    expect(trackerSample(tracker, 99)!.frame).toBe(20);
    expect(trackerSample({ samples: {} }, 3)).toBeNull();
  });

  it('moves a window with the tracked region', () => {
    const asp = 0.5625;
    const win = { x: 0.02, y: 0.01, w: 0.2, h: 0.3, rotation: 5, follow: { tracker: 't1', from: 10, scale: true, rotation: true } };
    const at20 = followedWindow(win, [tracker], 20.5 / 30, asp);
    const [ex, ey] = apply({ a: 1.2 * Math.cos(0.1), b: 1.2 * Math.sin(0.1), tx: 0.1, ty: 0.05 * asp }, 0.02, 0.01 * asp);
    expect(at20.x).toBeCloseTo(ex, 9);
    expect(at20.y).toBeCloseTo(ey / asp, 9);
    expect(at20.w).toBeCloseTo(0.24, 9);
    expect(at20.rotation).toBeCloseTo(5 + (0.1 * 180) / Math.PI, 9);
    // On the frame it was drawn on, it stays put.
    expect(followedWindow(win, [tracker], 10.5 / 30, asp)).toMatchObject({ x: 0.02, y: 0.01, w: 0.2, rotation: 5 });
    // Position only.
    const still = followedWindow({ ...win, follow: { ...win.follow, scale: false, rotation: false } }, [tracker], 20.5 / 30, asp);
    expect(still.w).toBeCloseTo(0.2, 9);
    expect(still.rotation).toBeCloseTo(5, 9);
    // Without its tracker it stays where it was drawn.
    expect(followedWindow(win, [], 20.5 / 30, asp)).toBe(win);
  });
});
