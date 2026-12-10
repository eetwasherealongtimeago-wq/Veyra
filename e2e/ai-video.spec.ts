/** AI in video mode: voice denoise, transcription and captions, on a real speech recording. */
import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { launch, importMedia, appendToTimeline, stubOpen, stubSave, tempDir, speechSample, rmsDb, AI_CACHE, type Veyra } from './helpers';

async function exportWav(v: Veyra, out: string, name: string) {
  await v.win.click('.tb-layouts button:has-text("Deliver")');
  await stubOpen(v.app, [out]);
  await v.win.click('.ef-folder');
  await v.win.locator('.ef-preset', { hasText: 'WAV, 24-bit' }).first().click();
  await v.win.locator('.ef-name').fill(name);
  await v.win.locator('.ef-name').press('Enter');
  await v.win.click('.ef-actions .btn');
  await expect(v.win.locator('.eq-row', { hasText: name })).toHaveClass(/done/, { timeout: 120_000 });
  return join(out, `${name}.wav`);
}

async function setParam(win: Page, label: string, value: number) {
  const row = win.locator('.fx-pop .fx-pop-row', { has: win.locator('label', { hasText: new RegExp(`^${label}$`) }) });
  await row.locator('.field.num').first().click();
  const input = row.locator('input.field.num');
  await input.fill(String(value));
  await input.press('Enter');
}

test('voice denoise removes background noise and keeps the voice', async () => {
  test.setTimeout(240_000);
  const { noisy } = await speechSample();
  const out = tempDir('denoise');
  const v = await launch({ env: { VEYRA_MODELS_DIR: AI_CACHE } });
  try {
    await importMedia(v, [noisy]);
    await appendToTimeline(v, 'jfk-noisy');
    const before = await exportWav(v, out, 'before');
    await v.win.click('.tb-layouts button:has-text("Audio")');
    await v.win.locator('.mixer .strip').first().locator('[data-tip="Add track effect"]').click();
    await v.win.locator('.menu-item', { hasText: 'Voice denoise' }).click();
    await expect(v.win.locator('.fx-pop .fx-pop-title')).toHaveText('Voice denoise');
    const after = await exportWav(v, out, 'after');
    const noiseBefore = rmsDb(before, 0.3, 1.8);
    const noiseAfter = rmsDb(after, 0.3, 1.8);
    const voiceBefore = rmsDb(before, 2.2, 12.5);
    const voiceAfter = rmsDb(after, 2.2, 12.5);
    console.log({ noiseBefore, noiseAfter, voiceBefore, voiceAfter });
    expect(noiseBefore - noiseAfter).toBeGreaterThan(15);
    expect(voiceBefore - voiceAfter).toBeLessThan(6);

    // At 0 % the export matches the original.
    await v.win.click('.tb-layouts button:has-text("Audio")');
    await v.win.locator('.mixer .strip').first().locator('.fx-slot', { hasText: 'Voice denoise' }).click();
    await setParam(v.win, 'Amount', 0);
    const bypass = await exportWav(v, out, 'bypass');
    expect(Math.abs(rmsDb(bypass, 0.3, 1.8) - noiseBefore)).toBeLessThan(0.5);
    expect(v.errors).toEqual([]);
  } finally {
    await v.close();
  }
});

test('transcribes speech, edits by selecting words and makes captions', async () => {
  test.setTimeout(400_000);
  const { clean } = await speechSample();
  const out = tempDir('captions');
  const v = await launch({ env: { VEYRA_MODELS_DIR: AI_CACHE } });
  try {
    // Download outside the test's timing so a slow connection doesn't look like slow transcription.
    expect(await v.win.evaluate(() => window.veyra.ai.download('whisper-base').then((s) => s.installed))).toBe(true);
    await importMedia(v, [clean]);
    await v.win.locator('.pool-item', { hasText: 'jfk' }).dblclick();
    await v.win.locator('.panel-tabs button', { hasText: 'Transcript' }).click();
    await expect(v.win.locator('.tx-start')).toContainText('jfk');
    await v.win.locator('.tx-start .btn', { hasText: 'Transcribe' }).click();
    await expect(v.win.locator('.tx-w')).toHaveCount(22, { timeout: 180_000 });
    await expect(v.win.locator('.tx-body')).toContainText('ask not what your country can do for you');

    // A click on a word moves the source viewer there.
    await v.win.locator('.tx-w', { hasText: /^Americans/ }).click();
    const t = await v.win.evaluate(() => (window as any).__veyra.useEditor.getState().source.t / 705_600_000);
    expect(t).toBeGreaterThan(1.9);
    expect(t).toBeLessThan(2.3);
    await expect(v.win.locator('.tx-w.cur')).toHaveText(/Americans/);

    // Search finds both "your country".
    await v.win.locator('.tx-bar input').fill('your country');
    await expect(v.win.locator('.tx-hits')).toHaveText('1 of 2');
    await v.win.locator('.tx-bar input').press('Enter');
    await v.win.locator('.tx-bar input').press('Enter');
    await expect(v.win.locator('.tx-hits')).toHaveText('2 of 2');
    await v.win.locator('.tx-bar input').fill('');

    // Select the second sentence by dragging over its words, then insert it.
    const words = v.win.locator('.tx-w');
    await words.nth(14).hover();
    await v.win.mouse.down();
    await words.nth(21).hover();
    await v.win.mouse.up();
    await expect(v.win.locator('.tx-foot')).toContainText('8 words');
    await v.win.screenshot({ path: join(out, 'transcript.png') });
    await v.win.locator('.tx-foot .btn', { hasText: 'Insert' }).click();
    const clip = await v.win.evaluate(() => {
      const s = (window as any).__veyra.store.state;
      const seq = s.sequences[s.activeSequenceId];
      return Object.values(seq.clips).map((c: any) => ({ dur: c.duration / 705_600_000, in: c.in / 705_600_000 }));
    });
    expect(clip.length).toBe(1);
    expect(clip[0].in).toBeGreaterThan(8.2);
    expect(clip[0].in).toBeLessThan(8.7);
    expect(clip[0].dur).toBeGreaterThan(2.1);
    expect(clip[0].dur).toBeLessThan(2.8);

    // Captions follow the edit: one caption for the inserted sentence, as a title on a new track.
    const box = (await v.win.locator('.tx-body').boundingBox())!;
    await v.win.mouse.click(box.x + box.width / 2, box.y + box.height - 10);
    await v.win.locator('.tx-foot .btn', { hasText: 'Create captions' }).click();
    const caps = await v.win.evaluate(() => {
      const s = (window as any).__veyra.store.state;
      const seq = s.sequences[s.activeSequenceId];
      const track = seq.videoTracks[seq.videoTracks.length - 1];
      return { track: track.name, texts: Object.values(seq.clips).filter((c: any) => c.type === 'text').map((c: any) => c.text.text) };
    });
    expect(caps).toEqual({ track: 'Captions', texts: ['ask what you can do for your country.'] });
    await v.win.evaluate(() => (window as any).__veyra.transports.program.seek(705_600_000));
    await v.win.waitForTimeout(800);
    await v.win.screenshot({ path: join(out, 'captions.png') });

    const srt = join(out, 'captions.srt');
    await stubSave(v.app, srt);
    await v.win.locator('.panel-tabs button', { hasText: 'Transcript' }).click();
    await v.win.locator('.transcript [data-tip="Captions and transcript options"]').click();
    await v.win.locator('.menu-item', { hasText: 'Export captions' }).click();
    await expect.poll(() => { try { return readFileSync(srt, 'utf8'); } catch { return ''; } }).toMatch(/^1\n00:00:00,0\d\d --> 00:00:02,[3-7]\d\d\nask what you can do for your country\.\n$/);
    expect(v.errors).toEqual([]);
  } finally {
    await v.close();
  }
});
