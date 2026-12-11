/**
 * Composite page: build a clip's composition in the node graph and check the program, the node
 * viewer and the export against FFmpeg's own composite of the same media; then pin a shape to a
 * tracker.
 */
import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { launch, importMedia, appendToTimeline, clipCount, stubOpen, tempDir, FFMPEG, type Veyra } from './helpers';

const FLICK = 705_600_000;
const W = 640;
const H = 360;
const at = (n: number) => Math.round((n * FLICK) / 30);

const ff = (args: string[]) => execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
const TAGS = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv'];

/** A frame of FFmpeg filter output as RGB24, decoding the BT.709 inputs as tagged. */
const raw = (inputs: string[], graph: string) =>
  execFileSync(FFMPEG, ['-v', 'error', ...inputs.flatMap((i) => ['-i', i]), '-filter_complex', graph, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 64 << 20 });

/** Mean absolute difference per channel between an RGBA and an RGB24 picture of the same size. */
function diffRgba(rgba: number[], rgb: Buffer): number {
  let d = 0;
  for (let i = 0; i < W * H; i++) for (let c = 0; c < 3; c++) d += Math.abs(rgba[i * 4 + c] - rgb[i * 3 + c]);
  return d / (W * H * 3);
}
function diffRgb(a: Buffer, b: Buffer): number {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]);
  return d / a.length;
}
function diffRgbaRgba(a: number[], b: number[]): number {
  let d = 0;
  for (let i = 0; i < a.length; i += 4) for (let c = 0; c < 3; c++) d += Math.abs(a[i + c] - b[i + c]);
  return d / ((a.length / 4) * 3);
}

/** The program frame at sequence frame n, `width` pixels wide, as RGBA. */
const grab = (win: Page, n: number, width = W): Promise<number[]> =>
  win.evaluate(
    async ([t, w]) => {
      const bmp: ImageBitmap = await (window as any).__veyra.viewerEngine('program').grab(t, w);
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const g = c.getContext('2d')!;
      g.drawImage(bmp, 0, 0);
      return [...g.getImageData(0, 0, bmp.width, bmp.height).data];
    },
    [at(n), width],
  );

const state = (win: Page) => win.evaluate(() => (window as any).__veyra.store.state);
async function comp(win: Page): Promise<{ enabled: boolean; nodes: Record<string, { id: string; type: string; name: string; inputs: Record<string, string | null>; params: Record<string, { value: unknown }> }> }> {
  const p = await state(win);
  const seq = p.sequences[p.activeSequenceId];
  return (Object.values(seq.clips) as any[]).find((c) => c.video)?.video?.comp;
}
const nodeOf = async (win: Page, type: string) => Object.values((await comp(win)).nodes).find((n) => n.type === type)!;

/** Set a number in the node settings: focus the field, Enter to type, then the value. */
async function setNumber(win: Page, label: string, value: number) {
  const field = win.locator('.comp-insp .insp-row', { has: win.locator('.insp-label', { hasText: new RegExp(`^${label}$`) }) }).locator('.field.num');
  await field.focus();
  await field.press('Enter');
  const input = win.locator('.comp-insp input.field.num.editing');
  await input.fill(String(value));
  await input.press('Enter');
}

async function addNode(win: Page, name: string) {
  await win.locator('.comp-graph .panel-head .btn', { hasText: 'Add node' }).click();
  await win.locator('.menu-item', { hasText: new RegExp(`^${name}$`) }).first().click();
}

const node = (win: Page, name: string) => win.locator(`[data-testid="comp-node-${name}"] .comp-head`);

async function setSequence(v: Veyra, w: number, h: number) {
  await v.win.evaluate(
    ([sw, sh]) => (window as any).__veyra.store.apply('Size', (p: any) => Object.assign(p.sequences[p.activeSequenceId].settings, { width: sw, height: sh, frameRate: { num: 30, den: 1 } })),
    [w, h],
  );
}

test('builds a composition in the node graph, shown and exported like FFmpeg composites it', async () => {
  test.setTimeout(180_000);
  const dir = tempDir('composite');
  const a = join(dir, 'base.mp4');
  const b = join(dir, 'overlay.mp4');
  // Softened so 4:2:0 chroma and resampling at hard edges don't dominate the comparison.
  ff(['-f', 'lavfi', '-i', `testsrc2=size=${W}x${H}:rate=30:duration=2`, '-vf', 'gblur=sigma=2,format=yuv420p', '-c:v', 'libx264', '-crf', '8', ...TAGS, a]);
  ff(['-f', 'lavfi', '-i', `smptehdbars=size=${W}x${H}:rate=30:duration=2`, '-vf', 'gblur=sigma=3,format=yuv420p', '-c:v', 'libx264', '-crf', '8', ...TAGS, b]);
  const dec = (i: number) => `[${i}:v]scale=in_color_matrix=bt709:in_range=tv,format=rgb24`;
  const refBase = raw([a], `${dec(0)},select=eq(n\\,15)`);
  // The overlay at half size with its centre 160 px right of and 90 px above the frame's centre.
  const refComp = raw([a, b], `${dec(0)}[a];${dec(1)},scale=320:180:flags=area[s];[a][s]overlay=320:0,select=eq(n\\,15)`);
  const refOverlay = raw([b], `${dec(0)},select=eq(n\\,15)`);

  const v = await launch();
  try {
    await setSequence(v, W, H);
    await importMedia(v, [a, b]);
    await appendToTimeline(v, 'base');
    await expect.poll(() => clipCount(v)).toBe(1);
    const plain = await grab(v.win, 15);
    console.log({ plainVsFfmpeg: diffRgba(plain, refBase) });
    expect(diffRgba(plain, refBase)).toBeLessThan(2.5);

    await v.win.click('.tb-layouts button:has-text("Composite")');
    await expect(v.win.locator('.comp-empty')).toContainText('has no composition');
    await v.win.locator('.comp-empty .btn', { hasText: 'Create composition' }).click();
    await expect(node(v.win, 'Clip')).toBeVisible();
    await expect(node(v.win, 'Output')).toBeVisible();
    // The new composition is the clip as it was.
    expect(diffRgbaRgba(await grab(v.win, 15), plain)).toBeLessThan(0.5);

    // A title over the clip: with the Clip node selected, a source is laid over it with a Merge.
    await node(v.win, 'Clip').click();
    await addNode(v.win, 'Text');
    await expect(node(v.win, 'Merge 1')).toBeVisible();
    const m1 = await nodeOf(v.win, 'merge');
    expect(m1.inputs.bg).toBe((await nodeOf(v.win, 'clip')).id);
    expect(m1.inputs.fg).toBe((await nodeOf(v.win, 'text')).id);
    const white = (px: number[]) => px.filter((_, i) => i % 4 === 0 && px[i] > 235 && px[i + 1] > 235 && px[i + 2] > 235).length;
    const withTitle = await grab(v.win, 15);
    console.log({ whiteBefore: white(plain), whiteWithTitle: white(withTitle) });
    expect(white(withTitle)).toBeGreaterThan(white(plain) + 400);
    // Its text is edited in the node settings.
    await node(v.win, 'Text 1').click();
    await v.win.locator('.comp-insp textarea').fill('');
    await expect.poll(async () => white(await grab(v.win, 15))).toBeLessThan(white(plain) + 20);
    // Deleting the merge keeps the chain whole: the output reads the clip again.
    await node(v.win, 'Merge 1').click();
    await v.win.keyboard.press('Delete');
    await expect(node(v.win, 'Merge 1')).toHaveCount(0);
    expect((await nodeOf(v.win, 'output')).inputs.image).toBe((await nodeOf(v.win, 'clip')).id);
    await node(v.win, 'Text 1').click();
    await v.win.keyboard.press('Delete');
    expect(diffRgbaRgba(await grab(v.win, 15), plain)).toBeLessThan(0.5);

    // Other media over the clip, moved and scaled by a Transform node.
    await node(v.win, 'Clip').click();
    await addNode(v.win, 'Media');
    await node(v.win, 'Media 1').click();
    await v.win.locator('.comp-insp .insp-row', { hasText: 'Media' }).locator('select').selectOption({ label: 'overlay' });
    await addNode(v.win, 'Transform');
    const tr = await nodeOf(v.win, 'transform');
    expect(tr.inputs.image).toBe((await nodeOf(v.win, 'media')).id);
    expect((await nodeOf(v.win, 'merge')).inputs.fg).toBe(tr.id);
    await setNumber(v.win, 'Scale', 50);
    await setNumber(v.win, 'Position x', 160);
    await setNumber(v.win, 'Position y', -90);
    await expect.poll(async () => (await nodeOf(v.win, 'transform')).params.y.value).toBe(-90);
    const composed = await grab(v.win, 15);
    console.log({ compVsFfmpeg: diffRgba(composed, refComp) });
    expect(diffRgba(composed, refComp)).toBeLessThan(3);

    // A shape in the merge's mask: moved off the overlay it hides it, inverted it shows it.
    await node(v.win, 'Merge 1').click();
    await addNode(v.win, 'Shape');
    expect((await nodeOf(v.win, 'merge')).inputs.mask).toBe((await nodeOf(v.win, 'shape')).id);
    await setNumber(v.win, 'Center x', -320);
    await expect.poll(async () => diffRgbaRgba(await grab(v.win, 15), plain)).toBeLessThan(0.5);
    await v.win.locator('.comp-insp .insp-row', { has: v.win.locator('.insp-label', { hasText: /^Invert$/ }) }).locator('.check-box').click();
    await expect.poll(async () => diffRgba(await grab(v.win, 15), refComp)).toBeLessThan(3);

    // Wires are dragged from a node's output to an input; undo puts the old one back.
    const centreOf = async (sel: string) => {
      const b = (await v.win.locator(sel).boundingBox())!;
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    };
    const from = await centreOf('[data-testid="comp-node-Media 1"] .comp-out .comp-port');
    const to = await centreOf('[data-testid="comp-node-Merge 1"] [data-in="fg"] .comp-port');
    await v.win.mouse.move(from.x, from.y);
    await v.win.mouse.down();
    await v.win.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
    await v.win.mouse.move(to.x, to.y, { steps: 4 });
    await v.win.mouse.up();
    await expect.poll(async () => (await nodeOf(v.win, 'merge')).inputs.fg).toBe((await nodeOf(v.win, 'media')).id);
    expect(diffRgba(await grab(v.win, 15), refComp)).toBeGreaterThan(10);
    await v.win.keyboard.press('Control+z');
    await expect.poll(async () => (await nodeOf(v.win, 'merge')).inputs.fg).toBe(tr.id);
    expect(diffRgba(await grab(v.win, 15), refComp)).toBeLessThan(3);
    // Nodes move by dragging, as one undo step.
    const clipX = (await nodeOf(v.win, 'clip') as any).x;
    const head = await centreOf('[data-testid="comp-node-Clip"] .comp-head');
    await v.win.mouse.move(head.x, head.y);
    await v.win.mouse.down();
    await v.win.mouse.move(head.x + 30, head.y + 10, { steps: 3 });
    await v.win.mouse.move(head.x + 60, head.y + 20, { steps: 3 });
    await v.win.mouse.up();
    await expect.poll(async () => (await nodeOf(v.win, 'clip') as any).x).toBeGreaterThan(clipX + 20);
    await v.win.keyboard.press('Control+z');
    await expect.poll(async () => (await nodeOf(v.win, 'clip') as any).x).toBe(clipX);
    await v.win.waitForTimeout(500);

    // Double-click a node to see its own image in the viewer.
    await v.win.evaluate((t) => (window as any).__veyra.transports.program.seek(t), at(15));
    await node(v.win, 'Media 1').dblclick();
    await expect(v.win.locator('.comp-viewing')).toContainText('Viewing Media 1');
    const centre = async () => {
      const shot = await v.win.locator('.viewer canvas').first().screenshot();
      return v.win.evaluate(async (b64) => {
        const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
        const c = new OffscreenCanvas(bmp.width, bmp.height);
        const g = c.getContext('2d')!;
        g.drawImage(bmp, 0, 0);
        return [...g.getImageData(bmp.width >> 1, bmp.height >> 1, 1, 1).data.slice(0, 3)];
      }, shot.toString('base64'));
    };
    const mid = (H / 2) * W + W / 2;
    const overlayMid = [refOverlay[mid * 3], refOverlay[mid * 3 + 1], refOverlay[mid * 3 + 2]];
    const baseMid = [refBase[mid * 3], refBase[mid * 3 + 1], refBase[mid * 3 + 2]];
    const far = (p: number[], q: number[]) => Math.max(...p.map((x, i) => Math.abs(x - q[i])));
    await expect.poll(async () => far(await centre(), overlayMid), { timeout: 10_000 }).toBeLessThan(16);
    expect(far(overlayMid, baseMid)).toBeGreaterThan(40);
    await v.win.locator('.comp-viewing button').click();
    await expect.poll(async () => far(await centre(), baseMid), { timeout: 10_000 }).toBeLessThan(16);

    // Export renders the composition, other media included.
    await v.win.click('.tb-layouts button:has-text("Deliver")');
    await stubOpen(v.app, [dir]);
    await v.win.click('.ef-folder');
    await v.win.locator('.ef-preset', { hasText: 'H.264, high quality' }).first().click();
    await v.win.locator('.ef-name').fill('comp');
    await v.win.locator('.ef-name').press('Enter');
    await v.win.click('.ef-actions .btn');
    await expect(v.win.locator('.eq-row', { hasText: 'comp' })).toHaveClass(/done/, { timeout: 60_000 });
    const exported = raw([join(dir, 'comp.mp4')], `${dec(0)},select=eq(n\\,15)`);
    console.log({ exportVsShown: diffRgba(composed, exported), exportVsFfmpeg: diffRgb(exported, refComp) });
    // What H.264 at this size costs on a detailed picture: about 2 levels.
    expect(diffRgba(composed, exported)).toBeLessThan(3);
    expect(diffRgb(exported, refComp)).toBeLessThan(3.5);
    expect(v.errors).toEqual([]);
  } finally {
    await v.close();
  }
});

test('a Transform node pins a shape to a tracker', async () => {
  test.setTimeout(120_000);
  const dir = tempDir('composite-track');
  const file = join(dir, 'moving.mp4');
  ff(['-f', 'lavfi', '-i', `testsrc2=size=${W}x${H}:rate=30:duration=4`, '-vf', 'format=yuv420p', '-c:v', 'libx264', '-crf', '20', file]);
  // A region moving along a known path, in source pixels of the 640×360 clip.
  const px = (n: number) => 132 + 4 * n;
  const py = (n: number) => 152 + 30 * Math.sin(n / 10);
  const v = await launch();
  try {
    // A 1280×720 sequence: the clip is fitted at twice its size, so the tracker's motion doubles.
    await setSequence(v, 1280, 720);
    await importMedia(v, [file]);
    await appendToTimeline(v, 'moving');
    await expect.poll(() => clipCount(v)).toBe(1);
    await v.win.evaluate(
      (samples) =>
        (window as any).__veyra.store.apply('Track', (p: any) => {
          const c = Object.values(p.sequences[p.activeSequenceId].clips).find((x: any) => x.video) as any;
          c.video.trackers = [{ id: 'trk', name: 'Badge', w: 0.1, h: 0.18, fps: 30, samples }];
        }),
      Object.fromEntries(Array.from({ length: 120 }, (_, n) => [n, [px(n) / W - 0.5, py(n) / H - 0.5, 1, 0]])),
    );

    await v.win.click('.tb-layouts button:has-text("Composite")');
    await v.win.locator('.comp-empty .btn', { hasText: 'Create composition' }).click();
    await node(v.win, 'Clip').click();
    await addNode(v.win, 'Shape');
    await node(v.win, 'Shape 1').click();
    await setNumber(v.win, 'Width', 40);
    await setNumber(v.win, 'Height', 40);
    await addNode(v.win, 'Transform');
    // Only the shape: remove the clip's own picture from the merge.
    await node(v.win, 'Clip').click();
    await v.win.keyboard.press('Delete');
    // The tracker is followed from the frame shown when it is picked: here the first.
    await v.win.evaluate(() => (window as any).__veyra.transports.program.seek(0));
    await node(v.win, 'Transform 1').click();
    await v.win.locator('.comp-insp .insp-row', { hasText: 'Follow tracker' }).locator('select').selectOption({ label: 'Badge' });
    await expect.poll(async () => (await nodeOf(v.win, 'transform')).params.tracker?.value).toBe('trk');
    expect((await nodeOf(v.win, 'transform')).params.trackFrom.value).toBe(0);

    /** Centre of the white pixels of the program frame, grabbed 640 wide (half the sequence). */
    const blob = async (n: number) => {
      const img = await grab(v.win, n);
      let sx = 0;
      let sy = 0;
      let k = 0;
      for (let i = 0; i < W * H; i++)
        if (img[i * 4] > 128) {
          sx += i % W;
          sy += Math.floor(i / W);
          k++;
        }
      return { x: sx / k + 0.5, y: sy / k + 0.5, k };
    };
    const start = await blob(0);
    expect(Math.abs(start.x - W / 2)).toBeLessThan(1);
    expect(Math.abs(start.y - H / 2)).toBeLessThan(1);
    for (const n of [25, 50, 75]) {
      const b = await blob(n);
      // Twice the source motion in the sequence, half that in the 640-wide grab.
      const want = { x: W / 2 + (px(n) - px(0)), y: H / 2 + (py(n) - py(0)) };
      console.log(n, b, want);
      expect(b.k).toBeGreaterThan(300);
      expect(Math.abs(b.x - want.x)).toBeLessThan(1);
      expect(Math.abs(b.y - want.y)).toBeLessThan(1);
    }
    expect(v.errors).toEqual([]);
  } finally {
    await v.close();
  }
});
