/**
 * Duck music under speech: speech recorded with picture on A1, music on A2. The dialog picks the
 * roles, the music gets a ducking curve that the export really plays (15 dB lower while someone
 * speaks), and the inspector removes it.
 */
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { appendToTimeline, FFMPEG, importMedia, launch, menu, rmsDb, stubOpen, tempDir, toastWith, type Veyra } from './helpers';

const SEC = 705_600_000;

function media(dir: string) {
  const talk = join(dir, 'talk.mp4');
  const music = join(dir, 'music.wav');
  execFileSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x403020:s=640x360:r=30:d=10', '-f', 'lavfi', '-i', "aevalsrc='0.5*sin(2*PI*440*t)*(between(t,1,2.999)+between(t,6,7.999))':s=48000:d=10", '-c:v', 'libx264', '-c:a', 'aac', '-b:a', '192k', '-shortest', '-y', talk]);
  execFileSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', "aevalsrc='0.3*sin(2*PI*220*t)':s=48000:d=10", '-c:a', 'pcm_s16le', '-y', music]);
  return { talk, music };
}

const musicDuck = (v: Veyra) =>
  v.win.evaluate(() => {
    const s = (window as any).__veyra.store.state;
    const seq = s.sequences[s.activeSequenceId];
    const c: any = Object.values(seq.clips).find((x: any) => x.trackId === seq.audioTracks[1].id);
    return c.audio.duck ? c.audio.duck.keys.map((k: any) => [Math.round((k.t / 705_600_000) * 100) / 100, k.v]) : null;
  });

test('music goes down under speech in playback and export, and the inspector takes it off', async () => {
  test.setTimeout(240_000);
  const dir = tempDir('duck');
  const { talk, music } = media(dir);
  const v = await launch();
  try {
    await importMedia(v, [talk, music]);
    await appendToTimeline(v, 'talk');
    // The music on A2 under the whole clip.
    await v.win.evaluate((SEC) => {
      const vy = (window as any).__veyra;
      vy.store.apply('Test music', (p: any) => {
        const seq = p.sequences[p.activeSequenceId];
        const speech: any = Object.values(seq.clips).find((c: any) => c.trackId === seq.audioTracks[0].id);
        const m: any = Object.values(p.media).find((x: any) => x.name === 'music');
        const c = JSON.parse(JSON.stringify(speech));
        Object.assign(c, { id: 'clip-music', trackId: seq.audioTracks[1].id, mediaId: m.id, name: 'music', start: 0, in: 0, duration: 10 * SEC, linkId: undefined });
        c.audio.stream = 0;
        seq.clips[c.id] = c;
      });
    }, SEC);

    await menu(v, 'Clip', 'Duck music under speech…');
    const dlg = v.win.locator('.duck-dlg');
    const role = (i: number) => dlg.locator('.duck-track').nth(i).locator('.segmented [aria-selected="true"]');
    await expect(role(0)).toHaveText('Speech');
    await expect(role(1)).toHaveText('Music');
    await expect(role(2)).toHaveText('Leave');
    await expect(dlg.locator('.pauses-sum')).toHaveText(/^Someone speaks 4\.0 s of 10\.0 s, in 2 stretches; the music goes down 15 dB there\.$/, { timeout: 60_000 });
    await v.win.waitForTimeout(200);
    await dlg.screenshot({ path: join(dir, 'duck-dialog.png') });
    await dlg.getByRole('button', { name: 'Duck music' }).click();
    await toastWith(v, 'The music on A2 is 15 dB lower under speech in 2 places');
    expect(await musicDuck(v)).toEqual([
      [0.7, 0],
      [1, -15],
      [3, -15],
      [3.8, 0],
      [5.7, 0],
      [6, -15],
      [8, -15],
      [8.8, 0],
    ]);
    await v.win.screenshot({ path: join(dir, 'duck-timeline.png') });

    // Export with the speech muted: only the music, ducked where the speech was.
    await v.win.evaluate(() => (window as any).__veyra.store.apply('Mute speech', (p: any) => void (p.sequences[p.activeSequenceId].audioTracks[0].muted = true)));
    await v.win.click('.tb-layouts button:has-text("Deliver")');
    await stubOpen(v.app, [dir]);
    await v.win.click('.ef-folder');
    await v.win.locator('.ef-preset', { hasText: 'WAV, 24-bit' }).first().click();
    await v.win.locator('.ef-name').fill('ducked');
    await v.win.locator('.ef-name').press('Enter');
    await v.win.click('.ef-actions .btn');
    await expect(v.win.locator('.eq-row', { hasText: 'ducked' })).toHaveClass(/done/, { timeout: 120_000 });
    await v.win.click('.tb-layouts button:has-text("Edit")');
    const wav = join(dir, 'ducked.wav');
    const open = rmsDb(wav, 4.2, 5.4);
    const under = rmsDb(wav, 1.2, 2.8);
    const again = rmsDb(wav, 6.2, 7.8);
    // 0.3 amplitude, mono panned to the centre (-3 dB): about -16.5 dBFS.
    expect(open).toBeGreaterThan(-18);
    expect(open - under).toBeGreaterThan(13.5);
    expect(open - under).toBeLessThan(16.5);
    expect(open - again).toBeGreaterThan(13.5);

    // The inspector shows it on the music clip and takes it off.
    await v.win.evaluate(() => (window as any).__veyra.useEditor.setState({ selection: ['clip-music'], focus: 'timeline' }));
    const row = v.win.locator('.duck-row');
    await expect(row).toContainText('Down to -15 dB under speech');
    await row.getByRole('button', { name: 'Remove' }).click();
    await toastWith(v, 'Ducking is off on music');
    expect(await musicDuck(v)).toBeNull();
    await v.win.keyboard.press('Control+z');
    expect((await musicDuck(v))?.length).toBe(8);
    expect(v.errors).toEqual([]);
  } finally {
    await v.close();
  }
});
