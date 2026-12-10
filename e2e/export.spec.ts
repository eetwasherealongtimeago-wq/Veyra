import { test, expect } from '@playwright/test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { launch, makeMedia, importMedia, appendToTimeline, stubOpen, tempDir, probe } from './helpers';

test('exports an In/Out range to H.264 and verifies it', async () => {
  const media = makeMedia();
  const out = tempDir('export');
  const v = await launch();
  try {
    await importMedia(v, [media.clipA, media.clipB]);
    await appendToTimeline(v, 'bars');
    await appendToTimeline(v, 'pattern');
    // In at 5 s, Out at 7 s: crosses the cut between the two clips
    const tl = v.win.locator('.timeline .tl-canvas');
    await tl.click({ position: { x: 5 * 40 + 2, y: 8 } });
    await v.win.keyboard.press('i');
    await tl.click({ position: { x: 7 * 40 + 2, y: 8 } });
    await v.win.keyboard.press('o');
    await v.win.click('.tb-layouts button:has-text("Deliver")');
    await stubOpen(v.app, [out]);
    await v.win.click('.ef-folder');
    await v.win.locator('.ef-preset', { hasText: 'H.264, high quality' }).first().click();
    const name = v.win.locator('.ef-name');
    await name.fill('range');
    await name.press('Enter');
    await expect(v.win.locator('.ef-issue')).toHaveCount(0);
    await v.win.click('.ef-actions .btn');
    const row = v.win.locator('.eq-row', { hasText: 'range' });
    await expect(row).toHaveClass(/done/, { timeout: 200_000 });
    await expect(row).toContainText('Verified');

    const file = join(out, 'range.mp4');
    expect(existsSync(file)).toBe(true);
    const info = probe(file);
    const video = info.streams.find((s) => s.codec_type === 'video')!;
    expect(video.codec_name).toBe('h264');
    // Tagged as Rec.709 video like the source, not as the canvas's sRGB.
    expect([video.color_space, video.color_transfer, video.color_primaries, video.color_range]).toEqual(['bt709', 'bt709', 'bt709', 'tv']);
    expect(Number(video.nb_read_frames)).toBeGreaterThanOrEqual(59);
    expect(Number(video.nb_read_frames)).toBeLessThanOrEqual(61);
    expect(info.streams.some((s) => s.codec_type === 'audio')).toBe(true);
    expect(Number(info.format.duration)).toBeCloseTo(2, 0);
  } finally {
    await v.close();
  }
});
