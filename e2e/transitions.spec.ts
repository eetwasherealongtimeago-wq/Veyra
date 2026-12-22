/**
 * Transitions play without flashes: every frame of a dissolve shows both clips' real pictures,
 * even when the incoming clip was last viewed somewhere else and its decoder held that frame,
 * and playback doesn't start by stepping back to frames before the playhead.
 */
import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { appendToTimeline, clipCount, importMedia, launch, makeMedia, tempDir } from './helpers';

const SEC = 705_600_000;

test('a dissolve plays every frame of both clips, with no black or stale frames', async () => {
  test.setTimeout(120_000);
  const media = makeMedia();
  const v = await launch();
  try {
    await importMedia(v, [media.clipA, media.clipB]);
    await appendToTimeline(v, 'bars');
    await appendToTimeline(v, 'pattern');
    await expect.poll(() => clipCount(v)).toBe(3);
    // bars 0–4 s (media 0–4, so 2 s of handle after), pattern 4–7 s (media 1–4, 1 s before);
    // a 1 s dissolve centred on the cut at 4 s.
    await v.win.evaluate((SEC) => {
      (window as any).__veyra.store.apply('Setup', (p: any) => {
        const seq = p.sequences[p.activeSequenceId];
        const vt = seq.videoTracks[0].id;
        const vids = (Object.values(seq.clips) as any[]).filter((c) => c.trackId === vt).sort((a, b) => a.start - b.start);
        for (const c of Object.values(seq.clips) as any[]) if (c.trackId !== vt) delete seq.clips[c.id];
        const [a, b] = vids;
        a.in = 0;
        a.duration = 4 * SEC;
        b.start = 4 * SEC;
        b.in = 1 * SEC;
        b.duration = 3 * SEC;
        seq.transitions.tr1 = { id: 'tr1', trackId: vt, kind: 'dissolve', at: 4 * SEC, duration: 1 * SEC, align: 0.5, fromClipId: a.id, toClipId: b.id, easing: 'linear' };
      });
    }, SEC);

    const engine = () => (window as any).__veyra.viewerEngine('program');
    const playThrough = async (from: number, until: number) => {
      await v.win.evaluate(([from]) => (window as any).__veyra.transports.program.seek(Math.round(from * 705_600_000)), [from]);
      await v.win.waitForTimeout(800);
      await v.win.evaluate(() => (window as any).__veyra.transports.program.play());
      await expect.poll(() => v.win.evaluate(`(${engine})().stats?.t ?? 0`), { timeout: 20_000, intervals: [100] }).toBeGreaterThan(until * SEC);
      await v.win.evaluate(() => (window as any).__veyra.transports.program.pause());
      const sec = (ts: number[]) => ts.map((t) => +(t / SEC).toFixed(3));
      const st = (await v.win.evaluate(`(${engine})().stats`)) as { missedAt: number[]; heldAt: number[] };
      return { shown: sec(st.missedAt), held: sec(st.heldAt) };
    };

    // Look at the middle of the incoming clip first, so its decoder sits there.
    await v.win.evaluate(() => (window as any).__veyra.transports.program.seek(6 * 705_600_000));
    await v.win.waitForTimeout(1000);
    for (const pass of ['first', 'again']) {
      const r = await playThrough(2.5, 5.6);
      console.log(pass, r);
      // No frame is ever shown with a clip's picture missing or from elsewhere in the clip.
      expect(r.shown).toEqual([]);
      // Through the dissolve, both decoders are ready in time: nothing even had to be held.
      expect(r.held.filter((t) => t >= 3.4 && t < 4.6)).toEqual([]);
    }

    // Halfway through, the program shows both pictures mixed.
    await v.win.evaluate(() => (window as any).__veyra.transports.program.seek(4 * 705_600_000));
    await v.win.waitForTimeout(1000);
    await v.win.locator('.viewer-stage').last().screenshot({ path: join(tempDir('transitions'), 'dissolve-middle.png') });
  } finally {
    await v.close();
  }
});
