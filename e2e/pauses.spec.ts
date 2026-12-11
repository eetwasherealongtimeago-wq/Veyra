/**
 * Remove pauses: a clip with speech-like bursts and room tone between them loses its long pauses
 * (not the short one) on picture and sound alike, a stretch can be kept, the edit undoes in one
 * step, and a transcribed filler word goes too.
 */
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { appendToTimeline, FFMPEG, importMedia, launch, menu, tempDir, toastWith, type Veyra } from './helpers';

const SEC = 705_600_000;

function talk(dir: string) {
  const out = join(dir, 'talk.mp4');
  const on = 'between(t,0,0.999)+between(t,2.5,3.499)+between(t,3.9,4.899)+between(t,6.9,7.899)';
  execFileSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x305070:s=640x360:r=30:d=8', '-f', 'lavfi', '-i', `aevalsrc='0.5*sin(2*PI*440*t)*(${on})+0.0008*(random(0)-0.5)':s=48000:d=8`, '-c:v', 'libx264', '-c:a', 'aac', '-b:a', '192k', '-shortest', '-y', out]);
  return out;
}

/** [start, duration, in] of the clips on video or audio tracks, in seconds. */
const clips = (v: Veyra, kind: 'video' | 'audio') =>
  v.win.evaluate((kind) => {
    const s = (window as any).__veyra.store.state;
    const seq = s.sequences[s.activeSequenceId];
    const tracks = new Set((kind === 'video' ? seq.videoTracks : seq.audioTracks).map((t: any) => t.id));
    return (Object.values(seq.clips) as any[])
      .filter((c) => tracks.has(c.trackId))
      .sort((a, b) => a.start - b.start)
      .map((c) => [c.start, c.duration, c.in].map((x: number) => Math.round((x / 705_600_000) * 1000) / 1000));
  }, kind);

test('long pauses are removed from picture and sound, a stretch can be kept, and filler words go too', async () => {
  test.setTimeout(180_000);
  const dir = tempDir('pauses');
  const file = talk(dir);
  const v = await launch();
  try {
    await importMedia(v, [file]);
    await appendToTimeline(v, 'talk');
    await expect.poll(() => clips(v, 'audio')).toEqual([[0, 8, 0]]);

    await menu(v, 'Clip', 'Remove pauses…');
    const dlg = v.win.locator('.pauses-dlg');
    const sum = dlg.locator('.pauses-sum');
    await expect(sum).toHaveText(/^2 pauses, 2\.7 s shorter: 0:08 to 0:05$/, { timeout: 60_000 });
    await expect(dlg.getByRole('checkbox', { name: 'Remove um, uh and similar' })).toBeDisabled();
    await v.win.waitForTimeout(200);
    await dlg.screenshot({ path: join(dir, 'pauses-dialog.png') });

    // Keep the first pause, then change our mind.
    const g = (await dlg.locator('.scenes-graph canvas').boundingBox())!;
    const clickAt = (sec: number) => v.win.mouse.click(g.x + (g.width * sec) / 8, g.y + g.height / 2);
    await clickAt(1.75);
    await expect(sum).toHaveText(/^1 pause, 1\.6 s shorter/);
    await clickAt(1.75);
    // A longer minimum leaves only the 2 s pause.
    const minField = dlg.locator('.form [role=spinbutton]').first();
    const setMin = async (text: string) => {
      await minField.focus();
      await v.win.keyboard.press('Enter');
      await v.win.keyboard.type(text);
      await v.win.keyboard.press('Enter');
    };
    await setMin('1.8');
    await expect(sum).toHaveText(/^1 pause, 1\.6 s shorter/);
    await setMin('0.8');
    await expect(sum).toHaveText(/^2 pauses, 2\.7 s shorter/);

    await dlg.getByRole('button', { name: 'Remove 2 (2.7 s)' }).click();
    await toastWith(v, 'Removed 2 pauses: 2.7 s shorter');
    const expected = [
      [0, 1.2, 0],
      [1.2, 2.8, 2.3],
      [4, 1.3, 6.7],
    ];
    expect(await clips(v, 'audio')).toEqual(expected);
    expect(await clips(v, 'video')).toEqual(expected);
    await v.win.screenshot({ path: join(dir, 'pauses-done.png') });

    // The playhead was at the end, so it moves back by what was removed.
    await expect.poll(() => v.win.evaluate(() => Math.round(((window as any).__veyra.useEditor.getState().playhead / 705_600_000) * 1000) / 1000)).toBe(5.3);
    await v.win.keyboard.press('Control+z');
    await expect.poll(() => clips(v, 'audio')).toEqual([[0, 8, 0]]);

    // A transcript with a filler word in the short gap.
    await v.win.evaluate((SEC) => {
      const vy = (window as any).__veyra;
      vy.store.apply('Test transcript', (p: any) => {
        const m: any = Object.values(p.media).find((x: any) => x.name === 'talk');
        m.transcript = {
          language: 'en',
          model: 'test',
          createdAt: 0,
          words: [
            { t: 0.05 * SEC, end: 0.9 * SEC, text: 'Hello' },
            { t: 2.55 * SEC, end: 3.4 * SEC, text: 'there' },
            { t: 3.55 * SEC, end: 3.85 * SEC, text: 'um,' },
            { t: 3.95 * SEC, end: 4.8 * SEC, text: 'so' },
          ],
        };
      });
    }, SEC);
    await menu(v, 'Clip', 'Remove pauses…');
    await expect(sum).toHaveText(/^2 pauses and 1 filler word, 3\.0 s shorter/, { timeout: 30_000 });
    await dlg.getByRole('button', { name: /^Remove 3 / }).click();
    await toastWith(v, 'Removed 2 pauses and 1 filler word');
    const after = await clips(v, 'audio');
    expect(after.map((c) => c[2])).toEqual([0, 2.3, 3.833, 6.7]);
    expect(v.errors).toEqual([]);
  } finally {
    await v.close();
  }
});
