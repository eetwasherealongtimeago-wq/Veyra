/**
 * Video and photo mode without exporting: a frame goes to photo mode and comes back onto the
 * timeline, later edits to that photo show up where it's used, an image clip switches to its
 * edited photo while the original file stays untouched, and a converted still (TIFF) is shown.
 */
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { appendToTimeline, clipCount, FFMPEG, importMedia, launch, makeMedia, menu, stubMessage, stubSave, tempDir, toastWith, type Veyra } from './helpers';

const SEC = 705_600_000;
const near = (a: number[], b: number[], tol = 10) => b.every((c, i) => Math.abs(a[i] - c) <= tol);
const sha = (f: string) => createHash('sha256').update(readFileSync(f)).digest('hex');

/** RGBA of program pixels at time `t` (seconds), at sequence size. */
const program = (v: Veyra, t: number, pts: [number, number][]) =>
  v.win.evaluate(
    async ([t, pts]) => {
      const vy = (window as any).__veyra;
      const s = vy.store.state;
      const seq = s.sequences[s.activeSequenceId];
      const bmp: ImageBitmap = await vy.viewerEngine('program').grab(Math.round((t as number) * 705_600_000), seq.settings.width, seq.id);
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const g = c.getContext('2d')!;
      g.drawImage(bmp, 0, 0);
      bmp.close();
      return (pts as [number, number][]).map(([x, y]) => [...g.getImageData(x, y, 1, 1).data]);
    },
    [t, pts] as const,
  );

/** Select a rectangle of the canvas and fill it with a colour, on the selected layer. */
async function fillRect(v: Veyra, x: number, y: number, w: number, h: number, color: string) {
  await v.win.evaluate(
    ([x, y, w, h, color]) => {
      const vy = (window as any).__veyra;
      vy.selection.shape('new', (g: OffscreenCanvasRenderingContext2D) => g.fillRect(x as number, y as number, w as number, h as number));
      vy.usePhoto.setState({ fg: color });
    },
    [x, y, w, h, color] as const,
  );
  await menu(v, 'Edit', 'Fill with foreground color');
  await v.win.evaluate(() => (window as any).__veyra.selection.deselect());
}

const projectPath = (v: Veyra) => v.win.evaluate(() => (window as any).__veyra.useEditor.getState().projectPath);
const mode = (v: Veyra) => v.win.evaluate(() => (window as any).__veyra.store.state.mode ?? 'video');

test('a frame goes to photo mode and back onto the timeline, and later edits follow it', async () => {
  test.setTimeout(240_000);
  const { clipA } = makeMedia();
  const dir = tempDir('roundtrip');
  const video = join(dir, 'Trip.veyra');
  const photo = join(dir, 'Trip frame.veyraphoto');
  const v = await launch();
  try {
    await importMedia(v, [clipA]);
    await appendToTimeline(v, 'bars');
    await expect.poll(() => clipCount(v)).toBeGreaterThan(0);
    await v.win.evaluate((t) => (window as any).__veyra.transports.program.seek(t), 2 * SEC);
    const [, before] = await program(v, 2, [[300, 250], [1000, 600]]);

    // The untitled project is saved first (after asking), so there's something to come back to.
    await stubMessage(v.app, 0);
    await stubSave(v.app, video);
    await menu(v, 'Clip', 'Edit frame in photo mode');
    const back = v.win.locator('.tb-back');
    await expect(back).toHaveText('Back to Trip', { timeout: 30_000 });
    expect(await mode(v)).toBe('photo');
    await expect(v.win.locator('.layers-list .layer-row:not(.canvas-row) .layer-name')).toHaveText([/^Frame 00:00:02[:;]00$/]);
    await fillRect(v, 200, 150, 300, 200, '#000000');
    await v.win.waitForTimeout(1500);
    await v.win.screenshot({ path: join(dir, 'roundtrip-photo.png') });

    // Back: the photo is saved beside the project and placed above the clip at 2 s.
    await stubSave(v.app, photo);
    await back.click();
    await toastWith(v, 'Trip frame is on V2 at 00:00:02');
    expect(await projectPath(v)).toBe(video);
    expect(await mode(v)).toBe('video');
    const placed = await v.win.evaluate((p) => {
      const s = (window as any).__veyra.store.state;
      const seq = s.sequences[s.activeSequenceId];
      const m: any = Object.values(s.media).find((x: any) => x.path === p);
      const c: any = Object.values(seq.clips).find((x: any) => x.mediaId === m?.id);
      return c ? { track: seq.videoTracks.findIndex((t: any) => t.id === c.trackId), start: c.start, selected: (window as any).__veyra.useEditor.getState().selection.includes(c.id) } : null;
    }, photo);
    expect(placed).toEqual({ track: 1, start: 2 * SEC, selected: true });
    let [black, outside] = await program(v, 2.5, [[300, 250], [1000, 600]]);
    expect(near(black, [0, 0, 0, 255])).toBe(true);
    expect(near(outside, before)).toBe(true);
    await v.win.screenshot({ path: join(dir, 'roundtrip-back.png') });

    // Edit the placed photo again from the media pool: the timeline shows the new version.
    await v.win.locator('.pool-item', { hasText: 'Trip frame' }).click({ button: 'right' });
    await v.win.locator('.menu-item', { hasText: 'Edit in photo mode' }).click();
    await expect(back).toHaveText('Back to Trip', { timeout: 30_000 });
    expect(await projectPath(v)).toBe(photo);
    await v.win.locator('.layers-list .layer-row', { hasText: 'Frame' }).click();
    await fillRect(v, 700, 400, 200, 100, '#ffffff');
    await back.click();
    await toastWith(v, 'Trip frame is updated everywhere it’s used');
    let white;
    [black, white] = await program(v, 2.5, [[300, 250], [800, 450]]);
    expect(near(black, [0, 0, 0, 255])).toBe(true);
    expect(near(white, [255, 255, 255, 255])).toBe(true);
    // Still one copy of the photo in the project, on one clip.
    expect(await v.win.evaluate((p) => Object.values((window as any).__veyra.store.state.media).filter((m: any) => m.path === p).length, photo)).toBe(1);
    expect(v.errors).toEqual([]);
  } finally {
    await v.close();
  }
});

test('an image clip is edited in photo mode and its clips switch to the photo; the image file is untouched', async () => {
  test.setTimeout(180_000);
  const dir = tempDir('roundtrip-image');
  const red = join(dir, 'red.png');
  execFileSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=1280x720', '-frames:v', '1', '-y', red]);
  const hash = sha(red);
  const v = await launch();
  try {
    await importMedia(v, [red]);
    await appendToTimeline(v, 'red');
    await expect.poll(() => clipCount(v)).toBe(1);
    await stubMessage(v.app, 0);
    await stubSave(v.app, join(dir, 'Poster.veyra'));
    await v.win.locator('.pool-item', { hasText: 'red' }).click({ button: 'right' });
    await v.win.locator('.menu-item', { hasText: 'Edit in photo mode' }).click();
    const back = v.win.locator('.tb-back');
    await expect(back).toHaveText('Back to Poster', { timeout: 30_000 });
    // The image is a linked layer; the edit goes on a pixel layer above it.
    await menu(v, 'Layer', /^New layer/);
    await fillRect(v, 200, 150, 300, 200, '#000000');
    const photo = join(dir, 'red edited.veyraphoto');
    await stubSave(v.app, photo);
    await back.click();
    await toastWith(v, 'The clip of red now shows the edited photo');
    const clip = await v.win.evaluate(() => {
      const s = (window as any).__veyra.store.state;
      const seq = s.sequences[s.activeSequenceId];
      const c: any = Object.values(seq.clips)[0];
      return s.media[c.mediaId].path;
    });
    expect(clip).toBe(photo);
    // The 1280×720 photo is fitted to the sequence.
    const k = await v.win.evaluate(() => {
      const s = (window as any).__veyra.store.state;
      return s.sequences[s.activeSequenceId].settings.width / 1280;
    });
    const [black, rest] = await program(v, 1, [[350 * k, 250 * k], [1000 * k, 600 * k]].map(([x, y]) => [Math.round(x), Math.round(y)] as [number, number]));
    expect(near(black, [0, 0, 0, 255])).toBe(true);
    expect(near(rest, [255, 0, 0, 255])).toBe(true);
    // Undo puts the original image back.
    await v.win.keyboard.press('Control+z');
    expect(await v.win.evaluate(() => {
      const s = (window as any).__veyra.store.state;
      const c: any = Object.values(s.sequences[s.activeSequenceId].clips)[0];
      return s.media[c.mediaId].name;
    })).toBe('red');
    expect(sha(red)).toBe(hash);
    expect(v.errors).toEqual([]);
  } finally {
    await v.close();
  }
});

test('a TIFF still is shown in the program from its converted copy', async () => {
  test.setTimeout(120_000);
  const dir = tempDir('roundtrip-tiff');
  const tif = join(dir, 'blue.tiff');
  execFileSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x2050c0:s=640x360', '-frames:v', '1', '-pix_fmt', 'rgb24', '-y', tif]);
  const v = await launch();
  try {
    await importMedia(v, [tif]);
    await appendToTimeline(v, 'blue');
    await expect.poll(async () => near((await program(v, 1, [[320, 180]]))[0], [0x20, 0x50, 0xc0, 255]), { timeout: 60_000 }).toBe(true);
  } finally {
    await v.close();
  }
});
