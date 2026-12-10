import { describe, expect, it } from 'vitest';
import { buildMaskFile, clipFrames, deflate, inflate, maskFrameAt, maskHeaderSize, maskInfo, packMaskFrame, parseMaskHeader, unpackMaskFrame } from '@core/maskfile';
import { media, put, setup } from './helpers';

describe('mask files', () => {
  it('round-trips frames with random access by offset', async () => {
    const w = 64;
    const h = 48;
    const frames = [0, 1, 2].map((k) => {
      const px = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px[y * w + x] = x < 20 + k * 10 ? 255 : x < 24 + k * 10 ? 128 : 0;
      return px;
    });
    const packed = await Promise.all(frames.map((f) => deflate(packMaskFrame(f, w))));
    const file = buildMaskFile({ width: w, height: h, fps: 30000 / 1001, first: 120, filter: 1 }, packed);
    const head = parseMaskHeader(file.buffer.slice(0, maskHeaderSize(3)));
    expect(head).toMatchObject({ width: 64, height: 48, first: 120, count: 3, filter: 1 });
    expect(head.fps).toBeCloseTo(29.97, 2);
    const back = unpackMaskFrame(await inflate(file.subarray(head.offsets[1], head.offsets[2])), w);
    // 255 and 0 are kept exactly; the edge value lands on the 64-level grid.
    expect(back[0]).toBe(255);
    expect(back[w - 1]).toBe(0);
    expect(back[30 + w * 10]).toBe(packMaskFrame(new Uint8Array([128]), 1)[0]);
    expect([...back.subarray(w * 47, w * 48)]).toEqual([...back.subarray(0, w)]);
  });

  it('snaps near-empty and near-full coverage and makes flat areas zeros', () => {
    const px = new Uint8Array([3, 16, 17, 123, 229, 230, 250, 255]);
    expect([...packMaskFrame(px, 8)]).toEqual([0, 0, 0, 128, 252, 255, 255, 255]);
    const two = new Uint8Array([10, 200, 250, 12, 200, 251]);
    const packed = packMaskFrame(two, 3);
    expect([...packed.subarray(3)]).toEqual([0, 0, 0]);
    expect([...unpackMaskFrame(packed, 3)]).toEqual([0, 220, 255, 0, 220, 255]);
  });

  it('rejects files it can’t read', () => {
    expect(() => parseMaskHeader(new ArrayBuffer(8))).toThrow('not a Veyra mask file');
    const f = buildMaskFile({ width: 2, height: 2, fps: 25, first: 0, filter: 0 }, [new Uint8Array(1), new Uint8Array(1)]);
    expect(() => parseMaskHeader(f.buffer.slice(0, 30))).toThrow('truncated');
    new DataView(f.buffer).setUint16(4, 2, true);
    expect(() => parseMaskHeader(f.buffer)).toThrow('newer version');
  });

  it('finds the frame for a source time, and nothing outside the analyzed range', () => {
    const h = { fps: 24000 / 1001, first: 120, count: 48 };
    const frame = 1001 / 24000;
    expect(maskFrameAt(h, 120 * frame)).toBe(0);
    expect(maskFrameAt(h, 120.5 * frame)).toBe(0);
    expect(maskFrameAt(h, 167.99 * frame)).toBe(47);
    expect(maskFrameAt(h, 168 * frame)).toBe(-1);
    expect(maskFrameAt(h, 119.9 * frame)).toBe(-1);
  });

  it('reads model and frame range from a mask file name', () => {
    expect(maskInfo('/c/ai/masks/m_1-modnet-120-48-1796914763725.vmask')).toEqual({ model: 'modnet', first: 120, count: 48 });
    expect(maskInfo('/c/ai/masks/m_1-birefnet-lite-0-1-5.vmask')).toEqual({ model: 'birefnet-lite', first: 0, count: 1 });
    expect(maskInfo('/c/ai/masks/other.png')).toBeNull();
  });
});

describe('frames a clip needs', () => {
  it('covers a trimmed clip at the media frame rate, with transition handles', () => {
    const { project, seq, v1 } = setup();
    const c = put(project, seq, 'm20', v1, 10, 4, 5);
    const m = project.media.m20;
    expect(clipFrames(c, m)).toEqual({ first: 150, count: 120 });
    // Half a second of handle each side.
    expect(clipFrames(c, m, 0.5 * 705_600_000, 0.5 * 705_600_000)).toEqual({ first: 135, count: 150 });
  });

  it('follows speed, reverse, freeze frames and the end of the media', () => {
    const { project, seq, v1 } = setup();
    const m = project.media.m20;
    const c = put(project, seq, 'm20', v1, 0, 4, 2);
    c.speed = 2;
    expect(clipFrames(c, m)).toEqual({ first: 60, count: 240 });
    c.speed = -1;
    // Reversed: the handle before the cut in is read after the clip's out point.
    expect(clipFrames(c, m, 1 * 705_600_000, 0)).toEqual({ first: 60, count: 150 });
    c.speed = 1;
    c.freezeAt = 3.5 * 705_600_000;
    expect(clipFrames(c, m)).toEqual({ first: 105, count: 1 });
    c.freezeAt = null;
    c.in = 18 * 705_600_000;
    expect(clipFrames(c, m)).toEqual({ first: 540, count: 60 });
    expect(clipFrames(c, media('x', 20))).toEqual({ first: 540, count: 60 });
  });
});
