import { describe, expect, it } from 'vitest';
import { applySim, crop, fitSimilarity, frameMotion, goodFeatures, matchTemplate, pyramid, robustSimilarity, trackPoints, type Gray } from '../src/engine/track/motion';

/** A smooth texture with blobs (good corners), evaluated analytically so it can be warped exactly. */
const blobs = Array.from({ length: 60 }, (_, i) => ({ x: ((i * 97) % 300) + 10, y: ((i * 53) % 220) + 10, r: 4 + (i % 5) * 1.5, v: i % 2 ? 0.35 : -0.3 }));
function tex(x: number, y: number) {
  let v = 0.5 + 0.08 * Math.sin(0.11 * x + 0.05 * y) + 0.06 * Math.sin(0.04 * x - 0.09 * y + 1);
  for (const b of blobs) {
    const d = ((x - b.x) ** 2 + (y - b.y) ** 2) / (b.r * b.r);
    if (d < 9) v += b.v * Math.exp(-d);
  }
  return v;
}

/** The texture as seen after the content moved by `m` (about the frame centre). */
function frame(w: number, h: number, m = { a: 1, b: 0, tx: 0, ty: 0 }): Gray {
  const d = new Float32Array(w * h);
  const det = m.a * m.a + m.b * m.b;
  const cx = w / 2;
  const cy = h / 2;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      // inverse similarity
      const px = x - cx - m.tx;
      const py = y - cy - m.ty;
      const sx = (m.a * px + m.b * py) / det + cx;
      const sy = (-m.b * px + m.a * py) / det + cy;
      d[y * w + x] = tex(sx, sy);
    }
  return { w, h, d };
}

describe('motion estimation', () => {
  const W = 320;
  const H = 240;
  const A = frame(W, H);

  it('finds corners on the blobs, spread apart', () => {
    const pts = goodFeatures(pyramid(A)[0], 50, 8);
    expect(pts.length).toBeGreaterThan(20);
    for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) expect(Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y)).toBeGreaterThanOrEqual(8);
  });

  it('tracks points through a sub-pixel shift', () => {
    const B = frame(W, H, { a: 1, b: 0, tx: 3.4, ty: -2.1 });
    const pa = pyramid(A);
    const pts = goodFeatures(pa[0], 60, 8);
    const { src, dst } = trackPoints(pa, pyramid(B), pts);
    expect(src.length).toBeGreaterThan(pts.length * 0.6);
    const dx = dst.reduce((s, p, i) => s + p.x - src[i].x, 0) / src.length;
    const dy = dst.reduce((s, p, i) => s + p.y - src[i].y, 0) / src.length;
    expect(dx).toBeCloseTo(3.4, 1);
    expect(dy).toBeCloseTo(-2.1, 1);
  });

  it('recovers camera motion with rotation and zoom', () => {
    const ang = (1.5 * Math.PI) / 180;
    const s = 1.02;
    const truth = { a: s * Math.cos(ang), b: s * Math.sin(ang), tx: -6, ty: 4 };
    const { m, confidence } = frameMotion(pyramid(A), pyramid(frame(W, H, truth)));
    expect(confidence).toBeGreaterThan(0.5);
    expect(Math.atan2(m.b, m.a)).toBeCloseTo(ang, 2);
    expect(Math.hypot(m.a, m.b)).toBeCloseTo(s, 2);
    expect(m.tx).toBeCloseTo(-6, 0);
    expect(m.ty).toBeCloseTo(4, 0);
  });

  it('reports no motion for a still frame', () => {
    const { m } = frameMotion(pyramid(A), pyramid(A));
    expect(Math.abs(m.tx) + Math.abs(m.ty)).toBeLessThan(0.05);
    expect(m.a).toBeCloseTo(1, 3);
  });

  it('ignores points that move on their own', () => {
    const src = Array.from({ length: 40 }, (_, i) => ({ x: (i * 37) % 200, y: (i * 61) % 150 }));
    const truth = { a: 0.999, b: 0.03, tx: 5, ty: -3 };
    const dst = src.map((p, i) => (i % 5 === 0 ? { x: p.x + 40, y: p.y - 25 } : applySim(truth, p)));
    const { m, inliers } = robustSimilarity(src, dst, 1);
    expect(inliers.length).toBe(32);
    expect(m.b).toBeCloseTo(0.03, 4);
    expect(m.tx).toBeCloseTo(5, 3);
  });

  it('fits translation only when asked', () => {
    const src = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }];
    const dst = src.map((p) => ({ x: p.x * 1.1 + 2, y: p.y * 1.1 + 3 }));
    const m = fitSimilarity(src, dst, false, false);
    expect(m.a).toBe(1);
    expect(m.b).toBe(0);
  });

  it('finds a patch again by template matching, to a fraction of a pixel', () => {
    const B = frame(W, H, { a: 1, b: 0, tx: 7.3, ty: 5.6 });
    const tpl = crop(A, 120, 90, 40, 40);
    const r = matchTemplate(tpl, B, { x: 120, y: 90 }, 16, 2);
    expect(r.score).toBeGreaterThan(0.95);
    expect(r.x).toBeCloseTo(127.3, 0);
    expect(r.y).toBeCloseTo(95.6, 0);
  });
});
