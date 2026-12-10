import { describe, expect, it } from 'vitest';
import { pyramid, type Gray } from '../src/engine/track/motion';
import { stepRegion, type RegionState } from '../src/engine/track/region';

/** A textured badge (radius 34) moving over a still background of soft stripes. */
function badge(x: number, y: number) {
  return 0.5 + 0.25 * Math.sin(x * 0.45) * Math.cos(y * 0.38) + 0.15 * Math.sin((x + 2 * y) * 0.21) + (x * x + y * y < 60 ? 0.3 : 0);
}
function scene(w: number, h: number, cx: number, cy: number, angle: number, flat = false): Gray {
  const d = new Float32Array(w * h);
  const c = Math.cos(-angle);
  const s = Math.sin(-angle);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const r = Math.hypot(dx, dy);
      const bg = 0.35 + 0.1 * Math.sin(x * 0.05 + y * 0.02);
      if (r > 36) {
        d[y * w + x] = bg;
        continue;
      }
      const v = flat ? 0.8 : badge(c * dx - s * dy, s * dx + c * dy);
      // soft edge
      const k = Math.min(1, Math.max(0, 35 - r));
      d[y * w + x] = bg + (v - bg) * k;
    }
  return { w, h, d };
}

describe('region tracker', () => {
  const W = 320;
  const H = 200;
  const path = (k: number) => ({ x: 80 + k * 5 + 6 * Math.sin(k * 0.4), y: 100 + 30 * Math.sin(k * 0.15), a: k * 0.02 });

  it('follows a moving, turning object to within a pixel', () => {
    let prev = pyramid(scene(W, H, path(0).x, path(0).y, path(0).a), 3);
    let st: RegionState = { x: path(0).x, y: path(0).y, w: 48, h: 48, scale: 1, angle: 0, vx: 0, vy: 0 };
    let worst = 0;
    for (let k = 1; k <= 30; k++) {
      const p = path(k);
      const cur = pyramid(scene(W, H, p.x, p.y, p.a), 3);
      const r = stepRegion(prev, cur, st);
      expect(r).not.toBeNull();
      st = r!.state;
      worst = Math.max(worst, Math.hypot(st.x - p.x, st.y - p.y));
      prev = cur;
    }
    expect(worst).toBeLessThan(1);
    expect(st.angle).toBeCloseTo(path(30).a, 1);
    expect(st.scale).toBeGreaterThan(0.95);
    expect(st.scale).toBeLessThan(1.05);
  });

  it('finds the region again by matching its picture', () => {
    // What it falls back to when too few corners track (motion blur, plain surfaces).
    const a = pyramid(scene(W, H, 100, 100, 0, true), 3);
    const b = pyramid(scene(W, H, 109, 96, 0, true), 3);
    const r = stepRegion(a, b, { x: 100, y: 100, w: 90, h: 90, scale: 1, angle: 0, vx: 0, vy: 0 }, { flow: false });
    expect(r).not.toBeNull();
    expect(r!.method).toBe('match');
    expect(r!.state.x).toBeCloseTo(109, 0);
    expect(r!.state.y).toBeCloseTo(96, 0);
  });

  it('reports the object lost when it leaves', () => {
    const a = pyramid(scene(W, H, 100, 100, 0), 3);
    const b = pyramid(scene(W, H, 400, 100, 0), 3);
    expect(stepRegion(a, b, { x: 100, y: 100, w: 48, h: 48, scale: 1, angle: 0, vx: 0, vy: 0 })).toBeNull();
  });
});
