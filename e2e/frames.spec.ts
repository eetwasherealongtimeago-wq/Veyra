import { test, expect } from '@playwright/test';
import { launch, makeMedia, importMedia, appendToTimeline, clipCount } from './helpers';

test('shows the exact source frame after jumps in either direction', async () => {
  const media = makeMedia();
  const v = await launch();
  try {
    await importMedia(v, [media.counter]);
    await appendToTimeline(v, 'counter');
    await expect.poll(() => clipCount(v)).toBe(1);
    // Jumps inside a GOP, back to the start, and onto the last frame.
    const frames = [0, 1, 45, 59, 40, 59, 30, 58, 10, 5, 4, 59];
    const got = await v.win.evaluate(async (frames) => {
      const veyra = (window as any).__veyra;
      const state = veyra.store.state;
      const rate = state.sequences[state.activeSequenceId].settings.frameRate;
      const out: number[] = [];
      for (const n of frames) {
        const t = Math.round((n * 705600000 * rate.den) / rate.num);
        const bmp: ImageBitmap = await veyra.viewerEngine('program').grab(t, 64);
        const c = new OffscreenCanvas(bmp.width, bmp.height);
        const g = c.getContext('2d')!;
        g.drawImage(bmp, 0, 0);
        const value = g.getImageData(bmp.width >> 1, bmp.height >> 1, 1, 1).data[1];
        out.push(Math.round((value * 219) / 255 / 3.5));
      }
      return out;
    }, frames);
    expect(got).toEqual(frames);
    expect(v.errors).toEqual([]);
  } finally {
    await v.close();
  }
});
