import { test, expect } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { launch, importMedia, appendToTimeline, stubOpen, tempDir, FFMPEG, type Veyra } from './helpers';

/** Peak level of a file in dBFS. */
function peakDb(file: string): number {
  const r = spawnSync(FFMPEG, ['-hide_banner', '-i', file, '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' });
  return Number(/max_volume: (-?[\d.]+) dB/.exec(r.stderr)?.[1] ?? NaN);
}

const ff = (args: string[]) => execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args]);

/** Audio clips on the active sequence: [track index, stream]. */
const audioClips = (v: Veyra) =>
  v.win.evaluate(() => {
    const s = (window as any).__veyra.store.state;
    const seq = s.sequences[s.activeSequenceId];
    return Object.values(seq.clips as Record<string, any>)
      .filter((c) => c.type === 'media' && c.audio && seq.audioTracks.some((t: any) => t.id === c.trackId))
      .map((c) => [seq.audioTracks.findIndex((t: any) => t.id === c.trackId), c.audio.stream] as [number, number])
      .sort((a, b) => a[0] - b[0]);
  });

async function exportWav(v: Veyra, out: string, name: string): Promise<number> {
  await v.win.click('.tb-layouts button:has-text("Deliver")');
  await stubOpen(v.app, [out]);
  await v.win.click('.ef-folder');
  await v.win.locator('.ef-preset', { hasText: 'WAV, 24-bit' }).first().click();
  await v.win.locator('.ef-name').fill(name);
  await v.win.locator('.ef-name').press('Enter');
  await v.win.click('.ef-actions .btn');
  await expect(v.win.locator('.eq-row', { hasText: name })).toHaveClass(/done/, { timeout: 120_000 });
  await v.win.click('.tb-layouts button:has-text("Edit")');
  return peakDb(join(out, `${name}.wav`));
}

test('an alternate audio stream is not placed as a second linked clip', async () => {
  const dir = tempDir('streams');
  // a phone-style file: stereo mix (default) plus a 4-channel alternate of the same scene
  const file = join(dir, 'phone.mov');
  ff([
    '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=3',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
    '-filter_complex', '[2:a]pan=4c|c0=c0|c1=c0|c2=c0|c3=c0[q]',
    '-map', '0:v', '-map', '1:a', '-map', '[q]',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac:a:0', '2',
    '-disposition:a:0', 'default', '-disposition:a:1', '0', file,
  ]);
  const v = await launch();
  try {
    await importMedia(v, [file]);
    const audio = await v.win.evaluate(() => Object.values((window as any).__veyra.store.state.media as Record<string, any>)[0].audio);
    expect(audio.streams).toBe(2);
    expect(audio.tracks.map((t: any) => t.channels)).toEqual([2, 4]);
    await appendToTimeline(v, 'phone');
    await expect.poll(() => audioClips(v)).toEqual([[0, 0]]);
    expect(v.errors).toEqual([]);
  } finally {
    await v.close();
  }
});

test('each clip of a multitrack recording plays its own stream', async () => {
  const dir = tempDir('multitrack');
  const out = tempDir('multitrack-out');
  // two stereo tracks: a loud one (about -6 dBFS) and a quiet one (about -18 dBFS)
  const file = join(dir, 'obs.mp4');
  ff([
    '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=3',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3,volume=4',
    '-f', 'lavfi', '-i', 'sine=frequency=880:duration=3',
    '-map', '0:v', '-map', '1:a', '-map', '2:a',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '2', file,
  ]);
  const v = await launch();
  try {
    await importMedia(v, [file]);
    await appendToTimeline(v, 'obs');
    await expect.poll(() => audioClips(v)).toEqual([[0, 0], [1, 1]]);

    // with the loud track muted, only the quiet stream is left in the mix
    await v.win.evaluate(() => {
      const st = (window as any).__veyra.store;
      st.apply('Mute', (p: any) => {
        p.sequences[p.activeSequenceId].audioTracks[0].muted = true;
      });
    });
    const quiet = await exportWav(v, out, 'quiet');
    expect(quiet).toBeLessThan(-14);
    expect(quiet).toBeGreaterThan(-22);

    await v.win.evaluate(() => {
      const st = (window as any).__veyra.store;
      st.apply('Swap', (p: any) => {
        const seq = p.sequences[p.activeSequenceId];
        seq.audioTracks[0].muted = false;
        seq.audioTracks[1].muted = true;
      });
    });
    const loud = await exportWav(v, out, 'loud');
    expect(loud).toBeGreaterThan(-9);
    expect(v.errors).toEqual([]);
  } finally {
    await v.close();
  }
});
