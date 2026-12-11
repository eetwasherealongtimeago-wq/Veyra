/**
 * Photo AI end to end, with the real models (cached between runs): select subject, object select
 * with its hover preview, remove (selection and brush), remove background, upscale and lens blur,
 * all driven through the task bar, tools, menus and dialogs.
 */
import { test, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { launch, tempDir, AI_CACHE as MODELS, type Veyra } from './helpers';

mkdirSync(MODELS, { recursive: true });
const SHOTS = process.env.VEYRA_SHOTS || tempDir('photo-ai-shots');
const W = 320;
const H = 240;

let v: Veyra;
test.beforeAll(async () => {
  test.setTimeout(900_000);
  v = await launch({ home: true, env: { VEYRA_MODELS_DIR: MODELS } });
  const r = await v.win.evaluate(async () => {
    const out: Record<string, unknown> = {};
    for (const id of ['runtime', 'slimsam', 'migan', 'modnet', 'realesrgan-x4', 'depth-small'] as const) {
      const s = await window.veyra.ai.download(id);
      out[id] = { installed: s.installed, error: s.error };
    }
    return out;
  });
  for (const [id, s] of Object.entries(r)) expect(s, id).toEqual({ installed: true, error: undefined });
});
test.afterAll(async () => v?.close());

/** Draws a scene in the page, saves it as a PNG and opens it as a photo with one image layer. */
async function openScene(kind: 'disc' | 'floor', name: string) {
  const dir = tempDir('photo-ai');
  const path = join(dir, `${kind}.png`);
  await v.win.evaluate(
    async ([kind, path, w, h, name]) => {
      const c = new OffscreenCanvas(w as number, h as number);
      const g = c.getContext('2d')!;
      if (kind === 'disc') {
        const grad = g.createLinearGradient(0, 0, w as number, h as number);
        grad.addColorStop(0, '#2a6f8f');
        grad.addColorStop(1, '#7fb38a');
        g.fillStyle = grad;
        g.fillRect(0, 0, w as number, h as number);
        g.fillStyle = '#e0208a';
        g.beginPath();
        g.arc((w as number) * 0.5, (h as number) * 0.5, Math.min(w as number, h as number) * 0.22, 0, Math.PI * 2);
        g.fill();
      } else {
        // A checkered floor in perspective under a plain sky: near at the bottom, far at the horizon.
        const sky = g.createLinearGradient(0, 0, 0, 80);
        sky.addColorStop(0, '#7aa7d6');
        sky.addColorStop(1, '#c9dcef');
        g.fillStyle = sky;
        g.fillRect(0, 0, w as number, 80);
        const hy = 80;
        for (let y = hy; y < (h as number); y++) {
          const depth = (y - hy + 4) / ((h as number) - hy);
          const size = 3 + depth * 26;
          const row = Math.floor(Math.log(y - hy + 4) * 9);
          for (let x = 0; x < (w as number); x++) {
            const col = Math.floor((x - (w as number) / 2) / size);
            g.fillStyle = (row + col) % 2 ? '#3b3b3b' : '#d8d2c4';
            g.fillRect(x, y, 1, 1);
          }
        }
      }
      const bytes = new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
      await window.veyra.fs.writeBinary(path as string, bytes);
      const vy = (window as any).__veyra;
      vy.store.markSaved(); // the previous test's photo is thrown away without asking
      await vy.session.newPhotoProject(name, w, h, '#ffffff');
      await vy.photo.addImageLayers([path]);
    },
    [kind, path, W, H, name] as const,
  );
  await expect(v.win.locator('.layers-list .layer-row:not(.canvas-row)')).toHaveCount(1);
}

/** RGBA of a canvas pixel as rendered. */
const px = (x: number, y: number) =>
  v.win.evaluate(
    async ([x, y]) => {
      const vy = (window as any).__veyra;
      const s = vy.store.state;
      const seq = s.sequences[s.activeSequenceId];
      const bmp = await vy.viewerEngine('program').grab(0, seq.settings.width, seq.id);
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const g = c.getContext('2d')!;
      g.drawImage(bmp, 0, 0);
      bmp.close();
      return [...g.getImageData(x, y, 1, 1).data];
    },
    [x, y],
  );

/** The whole picture as rendered, as gray levels. */
const grayPicture = () =>
  v.win.evaluate(async () => {
    const vy = (window as any).__veyra;
    const s = vy.store.state;
    const seq = s.sequences[s.activeSequenceId];
    const bmp = await vy.viewerEngine('program').grab(0, seq.settings.width, seq.id);
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const g = c.getContext('2d')!;
    g.drawImage(bmp, 0, 0);
    bmp.close();
    const d = g.getImageData(0, 0, c.width, c.height).data;
    const out: number[] = [];
    for (let i = 0; i < d.length; i += 4) out.push(Math.round((d[i] + d[i + 1] + d[i + 2]) / 3));
    return { w: c.width, h: c.height, data: out };
  });

/** Overlap of the selection with the disc of the scene. */
const selectionIoU = () =>
  v.win.evaluate(
    ([w, h]) => {
      const m: Uint8Array | null = (window as any).__veyra.selection.mask();
      if (!m) return 0;
      const r = Math.min(w, h) * 0.22;
      let inter = 0;
      let uni = 0;
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const a = m[y * w + x] > 127;
          const b = (x + 0.5 - w / 2) ** 2 + (y + 0.5 - h / 2) ** 2 <= r * r;
          if (a && b) inter++;
          if (a || b) uni++;
        }
      return inter / uni;
    },
    [W, H],
  );

const layerNames = () => v.win.locator('.layers-list .layer-row:not(.canvas-row) .layer-name').allTextContents();
const history = () => v.win.evaluate(() => (window as any).__veyra.store.entries().map((e: any) => e.label));

/** Screen position of a canvas pixel (the canvas is fitted with a margin). */
async function at(x: number, y: number) {
  const st = (await v.win.locator('.pc-stage').boundingBox())!;
  const m = Math.min(20, st.width / 8, st.height / 8);
  const z = Math.min((st.width - 2 * m) / W, (st.height - 2 * m) / H);
  return { x: st.x + (st.width - W * z) / 2 + (x + 0.5) * z, y: st.y + (st.height - H * z) / 2 + (y + 0.5) * z };
}

const near = (a: number[], b: number[], tol: number) => b.every((c, i) => Math.abs(a[i] - c) <= tol);
/** The scene's background (gradient) colour at a pixel. */
const bgAt = (x: number, y: number) => {
  const t = (x * W + y * H) / (W * W + H * H);
  return [0x2a + (0x7f - 0x2a) * t, 0x6f + (0xb3 - 0x6f) * t, 0x8f + (0x8a - 0x8f) * t, 255];
};

test('select subject and remove it through the task bar, as one undo step', async () => {
  test.setTimeout(300_000);
  await openScene('disc', 'Subject');
  const bar = v.win.locator('.ptask');
  await expect(bar).toBeVisible();
  await v.win.screenshot({ path: join(SHOTS, 'photo-ai-taskbar.png') });
  await bar.locator('.ptask-btn', { hasText: 'Select subject' }).click();
  await expect.poll(selectionIoU, { timeout: 120_000 }).toBeGreaterThan(0.85);
  console.log('subject IoU', await selectionIoU());

  // With a selection the bar offers what to do with it.
  await expect(bar.locator('.ptask-btn')).toHaveText(['Remove', 'Mask', 'New layer', 'Invert', 'Deselect']);
  await v.win.screenshot({ path: join(SHOTS, 'photo-ai-selected.png') });
  await bar.locator('.ptask-btn', { hasText: 'Remove' }).click();
  await expect.poll(layerNames, { timeout: 120_000 }).toEqual(['Remove 1', 'disc']);
  // The disc is gone: its middle and edge look like the background now.
  for (const [x, y] of [
    [160, 120],
    [190, 140],
    [125, 100],
  ] as const)
    expect(near(await px(x, y), bgAt(x, y), 30), `${x},${y}: ${await px(x, y)}`).toBe(true);
  // Away from it nothing changed.
  expect(near(await px(20, 20), bgAt(20, 20), 3)).toBe(true);
  expect(await v.win.evaluate(() => (window as any).__veyra.selection.has())).toBe(false);
  expect((await history()).slice(-1)).toEqual(['Remove selected area']);
  await v.win.screenshot({ path: join(SHOTS, 'photo-ai-removed.png') });
  await v.win.keyboard.press('Control+z');
  await expect.poll(layerNames).toEqual(['disc']);
  expect(near(await px(160, 120), [0xe0, 0x20, 0x8a, 255], 4)).toBe(true);
});

test('object select outlines the object under the pointer, then selects it with a click', async () => {
  test.setTimeout(240_000);
  await v.win.locator('.pc-stage').click({ position: { x: 5, y: 5 } }); // focus the canvas
  await v.win.keyboard.press('Control+d');
  await v.win.keyboard.press('w');
  await v.win.keyboard.press('w');
  await expect(v.win.locator('.popts-tool')).toHaveText('Object select');
  const p = await at(165, 118);
  await v.win.mouse.move(p.x - 30, p.y);
  await v.win.mouse.move(p.x, p.y, { steps: 4 });
  await expect.poll(() => v.win.evaluate(() => !!(window as any).__veyra.photoAi.objectPreview()), { timeout: 120_000 }).toBe(true);
  // The preview tints the disc in the overlay, and only the disc.
  const tint = (x: number, y: number) =>
    v.win.evaluate(
      ([sx, sy]) => {
        const c = document.querySelector('.pc-overlay') as HTMLCanvasElement;
        const r = c.getBoundingClientRect();
        const k = c.width / r.width;
        return c.getContext('2d')!.getImageData(Math.round((sx - r.x) * k), Math.round((sy - r.y) * k), 1, 1).data[3];
      },
      [x, y],
    );
  await expect.poll(() => tint(p.x, p.y), { timeout: 10_000 }).toBeGreaterThan(60);
  // Its edge is outlined in white.
  const edge = await at(160 + Math.min(W, H) * 0.22 - 0.5, 120);
  expect(Math.max(await tint(edge.x - 1, edge.y), await tint(edge.x, edge.y), await tint(edge.x + 1, edge.y))).toBeGreaterThan(150);
  const outside = await at(20, 20);
  expect(await tint(outside.x, outside.y)).toBe(0);
  await v.win.screenshot({ path: join(SHOTS, 'photo-ai-object-hover.png') });
  await v.win.mouse.click(p.x, p.y);
  await expect.poll(selectionIoU, { timeout: 60_000 }).toBeGreaterThan(0.85);
  console.log('object IoU', await selectionIoU());

  // Alt-click inside subtracts what's clicked: nothing is left.
  await v.win.keyboard.down('Alt');
  await v.win.mouse.click(p.x, p.y);
  await v.win.keyboard.up('Alt');
  await expect.poll(() => v.win.evaluate(() => (window as any).__veyra.selection.has())).toBe(false);

  // A box around the disc selects it too.
  const a = await at(100, 60);
  const b = await at(220, 180);
  await v.win.mouse.move(a.x, a.y);
  await v.win.mouse.down();
  await v.win.mouse.move(b.x, b.y, { steps: 8 });
  await v.win.mouse.up();
  await expect.poll(selectionIoU, { timeout: 60_000 }).toBeGreaterThan(0.85);
  await v.win.keyboard.press('Control+d');
});

test('the remove brush paints over the disc and fills it on a new layer', async () => {
  test.setTimeout(240_000);
  await v.win.keyboard.press('j');
  await v.win.keyboard.press('j');
  await expect(v.win.locator('.popts-tool')).toHaveText('Remove tool');
  await v.win.evaluate(() => (window as any).__veyra.usePhoto.setState((s: any) => ({ options: { ...s.options, removeSize: 40 } })));
  // Zig-zag over the disc, as someone would paint it.
  const pts: [number, number][] = [];
  for (let y = 72; y <= 168; y += 16) pts.push([112, y], [208, y + 8]);
  const first = await at(...pts[0]);
  await v.win.mouse.move(first.x, first.y);
  await v.win.mouse.down();
  for (const q of pts.slice(1)) {
    const s = await at(...q);
    await v.win.mouse.move(s.x, s.y, { steps: 6 });
  }
  await v.win.screenshot({ path: join(SHOTS, 'photo-ai-remove-stroke.png') });
  await v.win.mouse.up();
  await expect.poll(layerNames, { timeout: 120_000 }).toEqual(['Remove 1', 'disc']);
  await v.win.screenshot({ path: join(SHOTS, 'photo-ai-remove-filled.png') });
  for (const [x, y] of [
    [160, 120],
    [140, 105],
  ] as const)
    expect(near(await px(x, y), bgAt(x, y), 30), `${x},${y}: ${await px(x, y)}`).toBe(true);
  // A second stroke goes on the same layer.
  const s = await at(160, 120);
  await v.win.mouse.click(s.x, s.y);
  await expect.poll(async () => (await history()).filter((h: string) => h === 'Remove').length, { timeout: 60_000 }).toBe(2);
  expect(await layerNames()).toEqual(['Remove 1', 'disc']);
});

test('remove background hides it with a layer mask', async () => {
  test.setTimeout(240_000);
  await v.win.locator('.layers-list .layer-row', { hasText: 'Remove 1' }).click();
  await v.win.keyboard.press('Delete');
  await expect.poll(layerNames).toEqual(['disc']);
  await v.win.locator('.layers-list .layer-row', { hasText: 'disc' }).click();
  await v.win.keyboard.press('v');
  await v.win.locator('.ptask .ptask-btn', { hasText: 'Remove background' }).click();
  await expect.poll(() => v.win.evaluate(() => {
    const vy = (window as any).__veyra;
    const s = vy.store.state;
    const seq = s.sequences[s.activeSequenceId];
    return Object.values(seq.clips).some((c: any) => !!c.video?.mask);
  }), { timeout: 120_000 }).toBe(true);
  // The background shows the white canvas; the disc stays.
  expect(near(await px(20, 20), [255, 255, 255, 255], 12), `${await px(20, 20)}`).toBe(true);
  expect(near(await px(300, 220), [255, 255, 255, 255], 12)).toBe(true);
  expect(near(await px(160, 120), [0xe0, 0x20, 0x8a, 255], 8)).toBe(true);
  await expect(v.win.locator('.layer-thumb.mask')).toHaveCount(1);
  await v.win.screenshot({ path: join(SHOTS, 'photo-ai-background.png') });
  expect((await history()).slice(-1)).toEqual(['Remove background']);
});

test('upscale with AI doubles the image and keeps the picture', async () => {
  test.setTimeout(300_000);
  const before = await px(160, 120);
  await v.win.evaluate(() => (window as any).__veyra.useEditor.setState({ dialog: { kind: 'aiUpscale' } }));
  const dlg = v.win.locator('.modal', { hasText: 'Upscale with AI' });
  await expect(dlg).toContainText('640 × 480 px');
  await dlg.locator('.btn', { hasText: 'Upscale' }).click();
  await expect.poll(() => v.win.evaluate(() => {
    const s = (window as any).__veyra.store.state;
    const seq = s.sequences[s.activeSequenceId];
    return [seq.settings.width, seq.settings.height];
  }), { timeout: 240_000 }).toEqual([640, 480]);
  const layer = await v.win.evaluate(() => {
    const s = (window as any).__veyra.store.state;
    const seq = s.sequences[s.activeSequenceId];
    const c: any = Object.values(seq.clips)[0];
    return { type: c.type, raster: [c.raster?.width, c.raster?.height], mask: [c.video.mask?.raster.width, c.video.mask?.raster.height] };
  });
  expect(layer).toEqual({ type: 'raster', raster: [640, 480], mask: [640, 480] });
  expect(near(await px(320, 240), before, 10), `${await px(320, 240)} vs ${before}`).toBe(true);
  expect(near(await px(40, 40), [255, 255, 255, 255], 12)).toBe(true);
  expect((await history()).slice(-1)).toEqual(['Upscale 2× with AI']);
});

test('lens blur keeps the focus sharp and blurs what is far from it', async () => {
  test.setTimeout(300_000);
  await openScene('floor', 'Floor');
  const energy = (p: { w: number; data: number[] }, y0: number, y1: number) => {
    let e = 0;
    let n = 0;
    for (let y = y0; y < y1; y++)
      for (let x = 1; x < p.w; x++) {
        e += Math.abs(p.data[y * p.w + x] - p.data[y * p.w + x - 1]);
        n++;
      }
    return e / n;
  };
  const before = await grayPicture();
  await v.win.evaluate(() => (window as any).__veyra.useEditor.setState({ dialog: { kind: 'lensBlur' } }));
  const dlg = v.win.locator('.modal', { hasText: 'Lens blur' });
  const cv = dlg.locator('.lensblur-frame canvas');
  await expect(cv).toBeVisible({ timeout: 120_000 });
  // Focus on the near floor at the bottom.
  const box = (await cv.boundingBox())!;
  await v.win.mouse.click(box.x + box.width / 2, box.y + box.height * 0.92);
  await dlg.locator('.segmented button', { hasText: 'Depth' }).click();
  await v.win.screenshot({ path: join(SHOTS, 'photo-ai-lensblur-depth.png') });
  await dlg.locator('.segmented button', { hasText: 'Result' }).click();
  await v.win.screenshot({ path: join(SHOTS, 'photo-ai-lensblur.png') });
  await dlg.locator('.btn', { hasText: 'Apply' }).click();
  await expect(dlg).toHaveCount(0, { timeout: 60_000 });
  await expect.poll(layerNames).toEqual(['Lens blur 1', 'floor']);
  const after = await grayPicture();
  const farB = energy(before, 84, 120);
  const farA = energy(after, 84, 120);
  const nearB = energy(before, 215, 238);
  const nearA = energy(after, 215, 238);
  console.log('lens blur', { farB, farA, nearB, nearA });
  expect(farA).toBeLessThan(farB * 0.6);
  expect(nearA).toBeGreaterThan(nearB * 0.85);
  expect(v.errors).toEqual([]);
});
