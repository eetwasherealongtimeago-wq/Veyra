/** AI in video mode: voice denoise, transcription and captions, on a real speech recording. */
import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { inflateRawSync } from 'node:zlib';
import { launch, importMedia, appendToTimeline, stubOpen, stubSave, tempDir, speechSample, interviewSample, rmsDb, clipCount, menu, AI_CACHE, FFMPEG, type Veyra } from './helpers';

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

/** Frame `i` of a .vmask file, as 8-bit values. */
test('a clip filmed upright on a phone plays upright, from its proxy too, and its subject mask lines up', async () => {
  test.setTimeout(300_000);
  const out = tempDir('portrait');
  const stored = join(out, 'stored.mp4');
  const phone = join(out, 'phone.mp4');
  // Two seconds of the interview stored turned a quarter to the left, as a phone held upright
  // writes it, tagged to be shown turned a quarter to the right.
  execFileSync(FFMPEG, ['-v', 'error', '-y', '-ss', '5.005', '-i', await interviewSample(), '-t', '2.002', '-an', '-vf', 'transpose=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '12', stored]);
  execFileSync(FFMPEG, ['-v', 'error', '-y', '-display_rotation', '-90', '-i', stored, '-c', 'copy', phone]);
  // What a player shows (FFmpeg turns it upright), and the same frame upside down.
  const upright = execFileSync(FFMPEG, ['-v', 'error', '-i', phone, '-vf', 'select=eq(n\\,24),scale=128:128,format=gray', '-frames:v', '1', '-f', 'rawvideo', '-']);
  const flipped = Uint8Array.from(upright).reverse();
  const v = await launch({ env: { VEYRA_MODELS_DIR: AI_CACHE } });
  const mediaOf = () => v.win.evaluate(() => Object.values((window as any).__veyra.store.state.media)[0] as any);
  const showsUpright = async (what: string) => {
    const f = await grabFrame(v.win, 24, 128);
    let d = 0;
    let df = 0;
    for (let i = 0; i < 128 * 128; i++) {
      const y = 0.299 * f.px[i * 4] + 0.587 * f.px[i * 4 + 1] + 0.114 * f.px[i * 4 + 2];
      d += Math.abs(y - upright[i]);
      df += Math.abs(y - flipped[i]);
    }
    console.log(what, { upright: d / 128 / 128, upsideDown: df / 128 / 128 });
    expect(d / 128 / 128).toBeLessThan(10);
    expect(df / 128 / 128).toBeGreaterThan(25);
    return f.px;
  };
  try {
    expect(await v.win.evaluate(() => window.veyra.ai.download('modnet').then((s) => s.installed))).toBe(true);
    await v.win.evaluate(() =>
      (window as any).__veyra.store.apply('Square', (p: any) => {
        Object.assign(p.sequences[p.activeSequenceId].settings, { width: 720, height: 720, frameRate: { num: 24000, den: 1001 } });
      }),
    );
    await importMedia(v, [phone]);
    expect((await mediaOf()).video.rotation).toBe(90);
    await appendToTimeline(v, 'phone');
    await expect.poll(() => clipCount(v)).toBe(1);
    const original = await showsUpright('original');

    // The proxy keeps the stored orientation and the tag, so it plays the same way.
    await v.win.locator('.pool-item', { hasText: 'phone' }).click({ button: 'right' });
    await v.win.locator('.menu-item', { hasText: 'Create proxy' }).click();
    await expect.poll(async () => (await mediaOf()).proxy?.path ?? '', { timeout: 60_000 }).toMatch(/\.coded\.proxy\.mp4$/);
    const proxy = await showsUpright('proxy');
    // and the picture really comes from the proxy, a different encode
    expect(proxy.reduce((n, x, i) => n + Math.abs(x - original[i]), 0) / proxy.length).toBeGreaterThan(0.05);

    // The subject mask is found on the upright picture and lines up with it.
    await v.win.evaluate(() => {
      const veyra = (window as any).__veyra;
      const s = veyra.store.state;
      const id = (Object.values(s.sequences[s.activeSequenceId].clips) as any[])[0].id;
      veyra.useEditor.setState({ selection: [id], focus: 'timeline' });
    });
    await v.win.locator('.insp-sec', { has: v.win.locator('header', { hasText: 'Video effects' }) }).locator('[data-tip="Add effect"]').click();
    await v.win.locator('.menu-item', { hasText: 'Keying' }).hover();
    await v.win.locator('.menu-item', { hasText: 'Subject mask' }).click();
    const fx = v.win.locator('.fx', { hasText: 'Subject mask' });
    await fx.locator('.btn', { hasText: /^Analyze$/ }).click();
    await expect(fx.locator('.mask-status')).toHaveText('48 frames', { timeout: 180_000 });
    const keep = fx.locator('.insp-row', { has: v.win.locator('label', { hasText: /^Keep$/ }) }).locator('select');
    await keep.selectOption({ label: 'Show mask' });
    const shown = await grabFrame(v.win, 24, 128);
    const at = (x0: number, y0: number, x1: number, y1: number) => meanOf(shown.px, 128, 128, x0, y0, x1, y1, 4, 0);
    const mask = { face: at(0.36, 0.25, 0.46, 0.38), shirt: at(0.6, 0.62, 0.75, 0.72), window: at(0.78, 0.1, 0.95, 0.4), wall: at(0.02, 0.05, 0.12, 0.3) };
    console.log(mask);
    expect(mask.face).toBeGreaterThan(200);
    expect(mask.shirt).toBeGreaterThan(200);
    expect(mask.window).toBeLessThan(30);
    expect(mask.wall).toBeLessThan(30);

    // A project from an earlier version stored the rotation the wrong way round and a proxy
    // FFmpeg had turned upright. Opening it corrects the rotation and makes the proxy again.
    const baked = join(out, 'baked.proxy.mp4');
    execFileSync(FFMPEG, ['-v', 'error', '-y', '-i', phone, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', baked]);
    await v.win.evaluate((baked) => {
      (window as any).__veyra.store.apply('Old project', (p: any) => {
        const m = Object.values(p.media)[0] as any;
        m.video.rotation = 270;
        m.proxy = { ...m.proxy, path: baked };
        for (const c of Object.values(p.sequences[p.activeSequenceId].clips) as any[]) c.video.effects = [];
      });
    }, baked);
    const file = join(out, 'Old.veyra');
    await stubSave(v.app, file);
    await v.win.keyboard.press('Control+s');
    await expect(v.win.locator('.tb-save')).toHaveText(/Saved/);
    await menu(v, 'File', 'New project');
    await expect.poll(() => clipCount(v)).toBe(0);
    await stubOpen(v.app, [file]);
    await menu(v, 'File', 'Open project…');
    await expect.poll(() => clipCount(v)).toBe(1);
    await expect.poll(async () => (await mediaOf()).video.rotation).toBe(90);
    await expect.poll(async () => (await mediaOf()).proxy?.path ?? '', { timeout: 60_000 }).toMatch(/\.coded\.proxy\.mp4$/);
    await showsUpright('reopened');
    expect(v.errors).toEqual([]);
  } finally {
    await v.close();
  }
});

function maskFrame(file: Buffer, i: number): { w: number; h: number; px: Uint8Array } {
  const d = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const w = d.getUint16(6, true);
  const h = d.getUint16(8, true);
  const a = d.getUint32(28 + i * 4, true);
  const b = d.getUint32(28 + (i + 1) * 4, true);
  const px = new Uint8Array(inflateRawSync(file.subarray(a, b)));
  if (d.getUint16(10, true) === 1) for (let k = w; k < px.length; k++) px[k] = (px[k] + px[k - w]) & 255;
  return { w, h, px };
}

/** Mean of a rectangle (fractions of the frame) of an 8-bit single-channel image. */
function meanOf(px: ArrayLike<number>, w: number, h: number, x0: number, y0: number, x1: number, y1: number, stride = 1, ch = 0) {
  let sum = 0;
  let n = 0;
  for (let y = Math.floor(y0 * h); y < Math.floor(y1 * h); y++)
    for (let x = Math.floor(x0 * w); x < Math.floor(x1 * w); x++) {
      sum += px[(y * w + x) * stride + ch];
      n++;
    }
  return sum / n;
}

/** The program frame at timeline frame `n`, `size` pixels wide: RGBA bytes. */
async function grabFrame(win: Page, n: number, size: number): Promise<{ w: number; h: number; px: number[] }> {
  return win.evaluate(
    async ([n, size]) => {
      const veyra = (window as any).__veyra;
      const state = veyra.store.state;
      const rate = state.sequences[state.activeSequenceId].settings.frameRate;
      const t = Math.round((n * 705600000 * rate.den) / rate.num);
      const bmp: ImageBitmap = await veyra.viewerEngine('program').grab(t, size);
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const g = c.getContext('2d')!;
      g.drawImage(bmp, 0, 0);
      return { w: bmp.width, h: bmp.height, px: [...g.getImageData(0, 0, bmp.width, bmp.height).data] };
    },
    [n, size],
  );
}

test('subject mask separates a person from the background and plays it back', async () => {
  test.setTimeout(300_000);
  const file = await interviewSample();
  const out = tempDir('matte');
  const v = await launch({ env: { VEYRA_MODELS_DIR: AI_CACHE } });
  try {
    expect(await v.win.evaluate(() => window.veyra.ai.download('modnet').then((s) => s.installed))).toBe(true);
    await v.win.evaluate(() =>
      (window as any).__veyra.store.apply('Square', (p: any) => {
        Object.assign(p.sequences[p.activeSequenceId].settings, { width: 720, height: 720, frameRate: { num: 24000, den: 1001 } });
      }),
    );
    await importMedia(v, [file]);
    await appendToTimeline(v, 'interview');
    await expect.poll(() => clipCount(v)).toBe(2);
    // Two seconds of it, from frame 120 of the source.
    const clipId = await v.win.evaluate(() => {
      const veyra = (window as any).__veyra;
      const frame = 29_429_400; // 1001/24000 s in flicks
      veyra.store.apply('Trim', (p: any) => {
        for (const c of Object.values(p.sequences[p.activeSequenceId].clips) as any[]) {
          c.in = 120 * frame;
          c.duration = 48 * frame;
        }
      });
      const s = veyra.store.state;
      const seq = s.sequences[s.activeSequenceId];
      const id = (Object.values(seq.clips) as any[]).find((c) => c.video)!.id;
      veyra.useEditor.setState({ selection: [id], focus: 'timeline' });
      return id as string;
    });

    await v.win.locator('.insp-sec', { has: v.win.locator('header', { hasText: 'Video effects' }) }).locator('[data-tip="Add effect"]').click();
    await v.win.locator('.menu-item', { hasText: 'Keying' }).hover();
    await v.win.locator('.menu-item', { hasText: 'Subject mask' }).click();
    const fx = v.win.locator('.fx', { hasText: 'Subject mask' });
    await expect(fx.locator('.mask-status')).toHaveText('Not analyzed');
    const started = Date.now();
    await fx.locator('.btn', { hasText: /^Analyze$/ }).click();
    await expect(fx.locator('.mask-status')).toHaveText('48 frames', { timeout: 180_000 });
    console.log('analysis', (Date.now() - started) / 1000, 's');
    await expect(fx.locator('.btn', { hasText: 'Analyze again' })).toBeVisible();

    const maskPath = await v.win.evaluate((id) => {
      const s = (window as any).__veyra.store.state;
      return s.sequences[s.activeSequenceId].clips[id].video.effects[0].params.mask.value as string;
    }, clipId);
    const mask = readFileSync(maskPath);
    expect(mask.subarray(0, 4).toString()).toBe('VMSK');
    // About 8 KB a frame.
    expect(mask.length).toBeLessThan(500_000);
    // The person (face and shirt) is in the mask; the window to the right and the wall to the left are not.
    const m = maskFrame(mask, 24);
    expect([m.w, m.h]).toEqual([512, 512]);
    const face = meanOf(m.px, m.w, m.h, 0.36, 0.25, 0.46, 0.38);
    const shirt = meanOf(m.px, m.w, m.h, 0.6, 0.62, 0.75, 0.72);
    const window_ = meanOf(m.px, m.w, m.h, 0.78, 0.1, 0.95, 0.4);
    const wall = meanOf(m.px, m.w, m.h, 0.02, 0.05, 0.12, 0.3);
    console.log({ face, shirt, window_, wall });
    expect(face).toBeGreaterThan(200);
    expect(shirt).toBeGreaterThan(200);
    expect(window_).toBeLessThan(30);
    expect(wall).toBeLessThan(30);

    // Show mask: the program frame is the mask.
    const keep = fx.locator('.insp-row', { has: v.win.locator('label', { hasText: /^Keep$/ }) }).locator('select');
    await keep.selectOption({ label: 'Show mask' });
    const shown = await grabFrame(v.win, 24, 128);
    let diff = 0;
    for (let y = 0; y < 128; y++)
      for (let x = 0; x < 128; x++) diff += Math.abs(shown.px[(y * 128 + x) * 4] - m.px[Math.floor((y + 0.5) * 4) * 512 + Math.floor((x + 0.5) * 4)]);
    diff /= 128 * 128;
    console.log('mask vs shown', diff);
    expect(diff).toBeLessThan(12);
    await v.win.evaluate(() => (window as any).__veyra.transports.program.seek(24 * 29_429_400));
    await v.win.waitForTimeout(600);
    await v.win.screenshot({ path: join(out, 'matte-mask.png') });

    // Subject: the background is gone (transparent, so black in the program), the person is kept.
    await keep.selectOption({ label: 'Subject' });
    const subj = await grabFrame(v.win, 24, 128);
    const windowOf = (f: typeof subj) => meanOf(f.px, 128, 128, 0.78, 0.1, 0.95, 0.4, 4, 1);
    const shirtOf = (f: typeof subj) => meanOf(f.px, 128, 128, 0.6, 0.62, 0.75, 0.72, 4, 1);
    console.log({ window: windowOf(subj), shirt: shirtOf(subj) });
    expect(windowOf(subj)).toBeLessThan(8);
    expect(shirtOf(subj)).toBeGreaterThan(150);
    await v.win.waitForTimeout(600);
    await v.win.screenshot({ path: join(out, 'matte-subject.png') });

    // Background: the reverse.
    await keep.selectOption({ label: 'Background' });
    const bg = await grabFrame(v.win, 24, 128);
    expect(windowOf(bg)).toBeGreaterThan(150);
    expect(shirtOf(bg)).toBeLessThan(8);

    // Export waits for each frame's mask: the exported frame matches the program.
    await keep.selectOption({ label: 'Subject' });
    await v.win.click('.tb-layouts button:has-text("Deliver")');
    await stubOpen(v.app, [out]);
    await v.win.click('.ef-folder');
    await v.win.locator('.ef-preset', { hasText: 'H.264, high quality' }).first().click();
    await v.win.locator('.ef-name').fill('subject');
    await v.win.locator('.ef-name').press('Enter');
    await v.win.click('.ef-actions .btn');
    await expect(v.win.locator('.eq-row', { hasText: 'subject' })).toHaveClass(/done/, { timeout: 120_000 });
    const luma = execFileSync(FFMPEG, ['-v', 'error', '-i', join(out, 'subject.mp4'), '-vf', 'select=eq(n\\,24),scale=128:128,format=gray', '-frames:v', '1', '-f', 'rawvideo', '-']);
    console.log({ exportedWindow: meanOf(luma, 128, 128, 0.78, 0.1, 0.95, 0.4), exportedShirt: meanOf(luma, 128, 128, 0.6, 0.62, 0.75, 0.72) });
    expect(meanOf(luma, 128, 128, 0.78, 0.1, 0.95, 0.4)).toBeLessThan(24);
    expect(meanOf(luma, 128, 128, 0.6, 0.62, 0.75, 0.72)).toBeGreaterThan(140);
    await v.win.click('.tb-layouts button:has-text("Edit")');

    // Extending the clip past the analyzed frames asks for a new analysis.
    await v.win.evaluate((id) => {
      (window as any).__veyra.store.apply('Extend', (p: any) => {
        p.sequences[p.activeSequenceId].clips[id].duration = 60 * 29_429_400;
      });
    }, clipId);
    await expect(fx.locator('.mask-status')).toHaveText('Out of date');
    expect(v.errors).toEqual([]);
  } finally {
    await v.close();
  }
});
