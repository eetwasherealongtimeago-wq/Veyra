import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { launch, makeMedia, importMedia, appendToTimeline, clipCount } from './helpers';

/** Grab program frames at timeline frames `frames` and read the frame index encoded in grey. */
function readFrames(win: Page, frames: number[]): Promise<number[]> {
  return win.evaluate(async (frames) => {
    const veyra = (window as any).__veyra;
    const state = veyra.store.state;
    const rate = state.sequences[state.activeSequenceId].settings.frameRate;
    const out: number[] = [];
    for (const n of frames) {
      const t = Math.round((n * 705600000 * rate.den) / rate.num);
      const bmp: ImageBitmap | null = await veyra.viewerEngine('program').grab(t, 64);
      if (!bmp) {
        out.push(-1);
        continue;
      }
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const g = c.getContext('2d')!;
      g.drawImage(bmp, 0, 0);
      const value = g.getImageData(bmp.width >> 1, bmp.height >> 1, 1, 1).data[1];
      out.push(Math.round((value * 219) / 255 / 3.5));
    }
    return out;
  }, frames);
}

test('shows the exact source frame after jumps, and when reversed', async () => {
  const media = makeMedia();
  const v = await launch();
  try {
    await importMedia(v, [media.counter]);
    await appendToTimeline(v, 'counter');
    await expect.poll(() => clipCount(v)).toBe(1);
    // Jumps inside a GOP, back to the start, and onto the last frame.
    const frames = [0, 1, 45, 59, 40, 59, 30, 58, 10, 5, 4, 59];
    expect(await readFrames(v.win, frames)).toEqual(frames);
    // Reversed, the first frame is the last of the range and the last is the first.
    await v.win.evaluate(() =>
      (window as any).__veyra.store.apply('reverse', (p: any) => {
        const c: any = Object.values(p.sequences[p.activeSequenceId].clips)[0];
        c.speed = -1;
      }),
    );
    expect(await readFrames(v.win, [0, 1, 30, 58, 59])).toEqual([59, 58, 29, 1, 0]);
    expect(v.errors).toEqual([]);
  } finally {
    await v.close();
  }
});

test('29.97 fps media on a 25 fps timeline resolves frames next to a source boundary', async () => {
  const media = makeMedia();
  const v = await launch();
  try {
    await v.win.evaluate(() =>
      (window as any).__veyra.store.apply('fps', (p: any) => {
        p.sequences[p.activeSequenceId].settings.frameRate = { num: 25, den: 1 };
      }),
    );
    await importMedia(v, [media.ntsc]);
    await appendToTimeline(v, 'ntsc');
    await expect.poll(() => clipCount(v)).toBe(1);
    // Timeline frame 835 is 33 µs before source frame 1001's start; 670 is 67 µs before.
    const ks = [670, 835, 836];
    const expected = ks.map((k) => Math.floor((k * 30000) / 25 / 1001) % 60);
    expect(await readFrames(v.win, ks)).toEqual(expected);
  } finally {
    await v.close();
  }
});
