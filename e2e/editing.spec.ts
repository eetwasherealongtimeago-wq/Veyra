import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { launch, makeMedia, importMedia, appendToTimeline, clipCount, stubSave, stubOpen, menu, tempDir } from './helpers';

test('import, edit, play, save and reopen a project', async () => {
  const media = makeMedia();
  const dir = tempDir('edit');
  const v = await launch();
  try {
    await importMedia(v, [media.clipA, media.clipB, media.tone]);
    await expect(v.win.locator('.pool-item')).toHaveCount(4); // three files + the sequence
    await appendToTimeline(v, 'bars');
    await appendToTimeline(v, 'pattern');
    await expect.poll(() => clipCount(v)).toBe(3); // bars has video + audio

    // Split at 2 s and undo it
    await v.win.locator('.timeline .tl-canvas').click({ position: { x: 2 * 40, y: 8 } });
    await v.win.keyboard.press('Control+k');
    await expect.poll(() => clipCount(v)).toBe(5);
    await v.win.keyboard.press('Control+z');
    await expect.poll(() => clipCount(v)).toBe(3);

    // A dissolve on the cut at 6 s; the inspector's alignment places it where it says.
    await v.win.locator('.timeline .tl-canvas').click({ position: { x: 6 * 40, y: 8 } });
    await v.win.keyboard.press('Control+t');
    const transition = () =>
      v.win.evaluate(() => {
        const s = (window as any).__veyra.store.state;
        const tr: any = Object.values(s.sequences[s.activeSequenceId].transitions)[0];
        if (!tr) return null;
        const start = tr.at - Math.round(tr.duration * tr.align);
        return { id: tr.id, startsAtCut: start === tr.at, endsAtCut: start + tr.duration === tr.at };
      });
    await expect.poll(transition).not.toBeNull();
    await v.win.evaluate((id) => (window as any).__veyra.useEditor.setState({ selection: [], selectedTransition: id }), (await transition())!.id);
    await v.win.locator('.inspector button', { hasText: 'End at cut' }).click();
    await expect.poll(async () => (await transition())?.endsAtCut).toBe(true);
    await v.win.locator('.inspector button', { hasText: 'Start at cut' }).click();
    await expect.poll(async () => (await transition())?.startsAtCut).toBe(true);
    await v.win.keyboard.press('Control+z');
    await v.win.keyboard.press('Control+z');
    await v.win.keyboard.press('Control+z');
    await expect.poll(transition).toBeNull();

    // Playback moves the playhead
    const t0 = await v.win.evaluate(() => (window as any).__veyra.useEditor.getState().playhead);
    await v.win.keyboard.press('Space');
    await v.win.waitForTimeout(1500);
    await v.win.keyboard.press('Space');
    const t1 = await v.win.evaluate(() => (window as any).__veyra.useEditor.getState().playhead);
    expect(t1).toBeGreaterThan(t0);

    // The mixer measures loudness while playing (this needs the audio worklets).
    await v.win.click('.tb-layouts button:has-text("Audio")');
    await v.win.keyboard.press('Home');
    await v.win.keyboard.press('Space');
    await expect(v.win.locator('.lufs')).toContainText(/I −?\d+\.\d LUFS/, { timeout: 5000 });
    await v.win.keyboard.press('Space');

    // Scopes draw the program frame: count bright pixels (the grid stays dim).
    await v.win.click('.tb-layouts button:has-text("Color")');
    for (const kind of ['Waveform', 'Histogram']) {
      await v.win.locator('.scopes .panel-head button', { hasText: kind }).click();
      await expect
        .poll(() =>
          v.win.evaluate(() => {
            const c = document.querySelector<HTMLCanvasElement>('.scope-stage canvas')!;
            if (getComputedStyle(c).visibility !== 'visible' || !c.width) return 0;
            const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
            let n = 0;
            for (let i = 0; i < d.length; i += 4) if (Math.max(d[i], d[i + 1], d[i + 2]) > 120) n++;
            return n;
          }),
        )
        .toBeGreaterThan(300);
    }
    await expect(v.win.locator('.scope-stage .viewer-empty')).toHaveCount(0);
    await v.win.click('.tb-layouts button:has-text("Edit")');

    const file = join(dir, 'Edit test.veyra');
    await stubSave(v.app, file);
    await v.win.keyboard.press('Control+s');
    await expect(v.win.locator('.tb-save')).toHaveText(/Saved/);
    await expect(v.win.locator('.tb-center')).toContainText('Edit test');

    await menu(v, 'File', 'New project');
    await expect.poll(() => clipCount(v)).toBe(0);
    await stubOpen(v.app, [file]);
    await menu(v, 'File', 'Open project…');
    await expect.poll(() => clipCount(v)).toBe(3);
    await expect(v.win.locator('.tb-center')).toContainText('Edit test');
    expect(v.errors).toEqual([]);
  } finally {
    await v.close();
  }
});

test('recovers unsaved work after a crash', async () => {
  const media = makeMedia();
  const v = await launch();
  await importMedia(v, [media.clipA]);
  await appendToTimeline(v, 'bars');
  await appendToTimeline(v, 'bars');
  await expect.poll(() => clipCount(v)).toBe(4);
  await v.win.waitForTimeout(1200); // the journal flushes within half a second
  v.app.process().kill('SIGKILL');
  await new Promise((r) => setTimeout(r, 500));

  const again = await launch({ userData: v.userData, home: true });
  try {
    await expect(again.win.locator('.modal')).toContainText(/unsaved|Recover/i);
    await again.win.locator('.modal .btn', { hasText: /Recover/ }).first().click();
    await expect.poll(() => clipCount(again)).toBe(4);
  } finally {
    await again.close();
  }
});
