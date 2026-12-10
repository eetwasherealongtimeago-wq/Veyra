import { test, expect } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { launch, makeMedia, importMedia, appendToTimeline, stubOpen, tempDir, FFMPEG } from './helpers';

/** Peak level of a file in dBFS. */
function peakDb(file: string): number {
  const r = spawnSync(FFMPEG, ['-hide_banner', '-i', file, '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' });
  return Number(/max_volume: (-?[\d.]+) dB/.exec(r.stderr)?.[1] ?? NaN);
}

async function setParam(win: Page, label: string, value: number) {
  const row = win.locator('.fx-pop .fx-pop-row', { has: win.locator('label', { hasText: new RegExp(`^${label}$`) }) });
  await row.locator('.field.num').first().click();
  const input = row.locator('input.field.num');
  await input.fill(String(value));
  await input.press('Enter');
}

test('edits track and master effects in the mixer, and a limiter holds its ceiling', async () => {
  const media = makeMedia();
  const out = tempDir('mixer');
  const v = await launch();
  const exportWav = async (name: string) => {
    await v.win.click('.tb-layouts button:has-text("Deliver")');
    await stubOpen(v.app, [out]);
    await v.win.click('.ef-folder');
    await v.win.locator('.ef-preset', { hasText: 'WAV, 24-bit' }).first().click();
    await v.win.locator('.ef-name').fill(name);
    await v.win.locator('.ef-name').press('Enter');
    await v.win.click('.ef-actions .btn');
    await expect(v.win.locator('.eq-row', { hasText: name })).toHaveClass(/done/, { timeout: 120_000 });
    await v.win.click('.tb-layouts button:has-text("Audio")');
    return peakDb(join(out, `${name}.wav`));
  };
  try {
    await importMedia(v, [media.tone]);
    await appendToTimeline(v, 'tone');
    await v.win.click('.tb-layouts button:has-text("Audio")');
    const base = await exportWav('base');
    expect(base).toBeGreaterThan(-24);

    // Adding a track effect opens its editor; its values reach the model.
    await v.win.locator('.mixer .strip').first().locator('[data-tip="Add track effect"]').click();
    await v.win.locator('.menu-item', { hasText: 'Parametric EQ' }).click();
    await expect(v.win.locator('.fx-pop .fx-pop-title')).toHaveText('Parametric EQ');
    await setParam(v.win, 'Low shelf', 6);
    const eq = await v.win.evaluate(() => {
      const s = (window as any).__veyra.store.state;
      return s.sequences[s.activeSequenceId].audioTracks[0].effects[0].params.lowGain.value;
    });
    expect(eq).toBe(6);
    await v.win.locator('.fx-pop [data-tip="Remove effect"]').click();
    await expect(v.win.locator('.fx-pop')).toHaveCount(0);

    // A limiter on the master holds the level at its ceiling, without the node's own makeup gain.
    await v.win.locator('.mixer .strip.master [data-tip="Add master effect"]').click();
    await v.win.locator('.menu-item', { hasText: 'Limiter' }).click();
    const ceiling = Math.round(base) - 2; // the ceiling goes down to -24 dB
    await setParam(v.win, 'Ceiling', ceiling);
    const limited = await exportWav('limited');
    expect(limited).toBeLessThanOrEqual(ceiling + 0.1);
    expect(limited).toBeGreaterThan(ceiling - 1);
    expect(v.errors).toEqual([]);
  } finally {
    await v.close();
  }
});
