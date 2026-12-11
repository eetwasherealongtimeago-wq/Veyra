/**
 * Detect scenes: a video with four shots and a one-frame flash is cut at its three shot changes
 * (and the flash is left alone), with its linked audio; changes can be skipped in the dialog, the
 * cut undoes in one step, and the same changes can be marked on the media.
 */
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { appendToTimeline, FFMPEG, importMedia, launch, menu, tempDir, toastWith, type Veyra } from './helpers';

const SEC = 705_600_000;

function fourShots(dir: string) {
  const out = join(dir, 'shots.mp4');
  if (existsSync(out)) return out;
  execFileSync(FFMPEG, [
    '-v', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=2',
    '-f', 'lavfi', '-i', 'smptehdbars=s=640x360:r=30:d=2',
    '-f', 'lavfi', '-i', 'mandelbrot=s=640x360:r=30',
    '-f', 'lavfi', '-i', 'testsrc=s=640x360:r=30:d=2',
    '-f', 'lavfi', '-i', 'sine=f=440:d=8',
    '-filter_complex', "[2]trim=duration=2,setpts=PTS-STARTPTS[m];[0][1][m][3]concat=n=4:v=1:a=0,format=yuv420p,eq=brightness=0.5:enable='eq(n\\,75)'[v]",
    '-map', '[v]', '-map', '4', '-c:v', 'libx264', '-g', '30', '-c:a', 'aac', '-shortest', '-y', out,
  ]);
  return out;
}

const clips = (v: Veyra, kind: 'video' | 'audio') =>
  v.win.evaluate((kind) => {
    const s = (window as any).__veyra.store.state;
    const seq = s.sequences[s.activeSequenceId];
    const tracks = new Set((kind === 'video' ? seq.videoTracks : seq.audioTracks).map((t: any) => t.id));
    return Object.values(seq.clips)
      .filter((c: any) => tracks.has(c.trackId))
      .map((c: any) => c.start)
      .sort((a: number, b: number) => a - b);
  }, kind);

test('scene changes are found, can be skipped, and cut the clip and its audio', async () => {
  test.setTimeout(150_000);
  const dir = tempDir('scenes');
  const file = fourShots(dir);
  const v = await launch();
  try {
    await importMedia(v, [file]);
    await appendToTimeline(v, 'shots');
    await expect.poll(() => clips(v, 'video')).toEqual([0]);

    await menu(v, 'Clip', 'Detect scenes…');
    const dlg = v.win.locator('.scenes-dlg');
    const cards = dlg.locator('.scene-card');
    await expect(cards).toHaveCount(4, { timeout: 60_000 });
    await expect(dlg.locator('.scene-label .tnum')).toHaveText(['00:00:00:00', '00:00:02:00', '00:00:04:00', '00:00:06:00']);
    await expect(dlg.locator('.scenes-count')).toHaveText('4 scenes');
    await expect.poll(() => dlg.locator('.scene-thumb img').count(), { timeout: 30_000 }).toBe(4);
    await v.win.waitForTimeout(300);
    await dlg.screenshot({ path: join(dir, 'scenes-dialog.png') });

    // Skip the change at 4 s, then take it back.
    await cards.nth(2).click();
    await expect(dlg.locator('.scenes-count')).toHaveText('3 scenes, 1 skipped');
    await expect(dlg.getByRole('button', { name: 'Cut at 2 scene changes' })).toBeVisible();
    await cards.nth(2).click();
    await dlg.getByRole('button', { name: 'Cut at 3 scene changes' }).click();
    await toastWith(v, 'shots is cut into 4 clips, one per scene');
    expect(await clips(v, 'video')).toEqual([0, 2 * SEC, 4 * SEC, 6 * SEC]);
    expect(await clips(v, 'audio')).toEqual([0, 2 * SEC, 4 * SEC, 6 * SEC]);
    await v.win.screenshot({ path: join(dir, 'scenes-cut.png') });

    await v.win.keyboard.press('Control+z');
    await expect.poll(() => clips(v, 'video')).toEqual([0]);

    // The same file from the media pool: the changes go on as markers.
    await v.win.locator('.pool-item', { hasText: 'shots' }).click({ button: 'right' });
    await v.win.locator('.menu-item', { hasText: 'Detect scenes…' }).click();
    await expect(cards).toHaveCount(4, { timeout: 60_000 });
    await dlg.getByRole('button', { name: 'Add 3 markers' }).click();
    await toastWith(v, '3 scene changes are marked on shots');
    const markers = await v.win.evaluate(() => (Object.values((window as any).__veyra.store.state.media) as any[]).find((m) => m.name === 'shots').markers.map((m: any) => [m.t, m.name]));
    expect(markers).toEqual([
      [2 * SEC, 'Scene 2'],
      [4 * SEC, 'Scene 3'],
      [6 * SEC, 'Scene 4'],
    ]);
    expect(v.errors).toEqual([]);
  } finally {
    await v.close();
  }
});

test('sensitivity changes what counts as a cut, and the graph adds one by hand', async () => {
  test.setTimeout(120_000);
  const dir = tempDir('scenes-sens');
  const file = fourShots(dir);
  const v = await launch();
  try {
    await importMedia(v, [file]);
    await appendToTimeline(v, 'shots');
    await menu(v, 'Clip', 'Detect scenes…');
    const dlg = v.win.locator('.scenes-dlg');
    await expect(dlg.locator('.scene-card')).toHaveCount(4, { timeout: 60_000 });
    // Both ends of the slider: the three cuts stay, the flash never shows up.
    const slider = dlg.locator('.scenes-bar .slider');
    const box = (await slider.boundingBox())!;
    await v.win.mouse.click(box.x + box.width - 1, box.y + box.height / 2);
    await expect(dlg.locator('.scenes-sens')).toHaveText('Subtle changes too');
    await expect(dlg.locator('.scene-card')).toHaveCount(4);
    await v.win.mouse.click(box.x + 1, box.y + box.height / 2);
    await expect(dlg.locator('.scenes-sens')).toHaveText('Only clear cuts');
    await expect(dlg.locator('.scene-card')).toHaveCount(4);
    // Click the graph at 1 s (frame 30, inside the first shot) to add a cut by hand.
    const g = (await dlg.locator('.scenes-graph canvas').boundingBox())!;
    await v.win.mouse.click(g.x + (g.width * 30) / 240, g.y + g.height / 2);
    await expect(dlg.locator('.scene-card')).toHaveCount(5);
    await expect(dlg.locator('.scene-label .tnum').nth(1)).toHaveText(/^00:00:01:/);
    expect(v.errors).toEqual([]);
  } finally {
    await v.close();
  }
});
