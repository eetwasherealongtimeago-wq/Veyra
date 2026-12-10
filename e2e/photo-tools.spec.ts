import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { launch, menu, tempDir, type Veyra } from './helpers';

const W = 400;
const H = 300;

/** RGBA of a canvas pixel as rendered (every visible layer over the background). */
const px = (v: Veyra, x: number, y: number) =>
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

const near = (a: number[], b: number[], tol = 10) => b.every((v, i) => Math.abs(a[i] - v) <= tol);

/** Screen position of a canvas pixel (the canvas is fitted with a 20 px margin). */
async function at(v: Veyra, x: number, y: number) {
  const st = (await v.win.locator('.pc-stage').boundingBox())!;
  const dims = await v.win.evaluate(() => {
    const s = (window as any).__veyra.store.state;
    return s.sequences[s.activeSequenceId].settings;
  });
  const m = Math.min(20, st.width / 8, st.height / 8);
  const z = Math.min((st.width - 2 * m) / dims.width, (st.height - 2 * m) / dims.height);
  return { x: st.x + (st.width - dims.width * z) / 2 + (x + 0.5) * z, y: st.y + (st.height - dims.height * z) / 2 + (y + 0.5) * z };
}

async function drag(v: Veyra, a: [number, number], b: [number, number], steps = 12) {
  const p = await at(v, ...a);
  const q = await at(v, ...b);
  await v.win.mouse.move(p.x, p.y);
  await v.win.mouse.down();
  for (let i = 1; i <= steps; i++) await v.win.mouse.move(p.x + ((q.x - p.x) * i) / steps, p.y + ((q.y - p.y) * i) / steps);
  await v.win.mouse.up();
}

async function click(v: Veyra, x: number, y: number, modifiers: ('Alt' | 'Shift' | 'Control')[] = []) {
  const p = await at(v, x, y);
  for (const k of modifiers) await v.win.keyboard.down(k);
  await v.win.mouse.click(p.x, p.y);
  for (const k of modifiers) await v.win.keyboard.up(k);
}

const layerCount = (v: Veyra) => v.win.locator('.layers-list .layer-row:not(.canvas-row)').count();
const history = (v: Veyra) => v.win.evaluate(() => (window as any).__veyra.store.entries().map((e: any) => e.label));

test('photo tools paint, select, fill, mask, crop and develop real pixels', async () => {
  const dir = tempDir('photo-tools');
  const v = await launch({ home: true });
  try {
    await v.win.evaluate(([w, h]) => (window as any).__veyra.session.newPhotoProject('Tools', w, h, '#ffffff'), [W, H]);
    await expect(v.win.locator('.ptools')).toBeVisible();
    await expect(v.win.locator('.tb-layouts button')).toHaveText(['Edit', 'Develop']);
    await v.win.locator('.layers-foot [aria-label="New empty layer"]').click();
    await expect.poll(() => layerCount(v)).toBe(1);

    // Rectangle select, then fill with the foreground color (black).
    await v.win.keyboard.press('m');
    await expect(v.win.locator('.popts-tool')).toHaveText('Rectangle select');
    await drag(v, [50, 50], [150, 120]);
    await v.win.keyboard.press('Alt+Backspace');
    await expect.poll(() => px(v, 100, 80)).toEqual([0, 0, 0, 255]);
    expect(near(await px(v, 200, 200), [255, 255, 255, 255])).toBe(true);
    expect(near(await px(v, 40, 80), [255, 255, 255, 255])).toBe(true);

    // The eraser removes pixels along its stroke (back to the white background).
    await v.win.keyboard.press('Control+d');
    await v.win.keyboard.press('e');
    await drag(v, [60, 85], [140, 85]);
    await expect.poll(async () => near(await px(v, 100, 85), [255, 255, 255, 255])).toBe(true);
    expect(await px(v, 100, 60)).toEqual([0, 0, 0, 255]);

    // The magic wand selects the black area above the stroke; Delete clears it.
    await v.win.keyboard.press('w');
    await click(v, 100, 60);
    // the wand reads the picture first; Delete without a selection would delete the layer
    await expect.poll(() => v.win.evaluate(() => (window as any).__veyra.selection.has())).toBe(true);
    await v.win.keyboard.press('Delete');
    expect(await layerCount(v)).toBe(1);
    await expect.poll(async () => near(await px(v, 100, 60), [255, 255, 255, 255])).toBe(true);
    await v.win.keyboard.press('Control+d');

    // A red brush dab, then the eyedropper picks red back up as the foreground color.
    await v.win.locator('.pswatch-fg input').fill('#ff0000');
    await v.win.keyboard.press('b');
    await click(v, 300, 200);
    await expect.poll(async () => near(await px(v, 300, 200), [255, 0, 0, 255])).toBe(true);
    await v.win.locator('.pswatch-fg input').fill('#0000ff');
    await v.win.keyboard.press('i');
    await click(v, 300, 200);
    await expect(v.win.locator('.pswatch-fg input')).toHaveValue('#ff0000');

    // A gradient on a new layer runs from the foreground (red) to the background (white).
    await v.win.keyboard.press('Control+Shift+n');
    await expect.poll(() => layerCount(v)).toBe(2);
    await v.win.keyboard.press('g');
    await drag(v, [0, 250], [W - 1, 250]);
    await expect.poll(async () => (await px(v, 5, 250))[1]).toBeLessThan(40);
    const right = await px(v, W - 5, 250);
    expect(near(right, [255, 255, 255, 255], 16)).toBe(true);

    // A mask: black painted on it hides the gradient layer there.
    await v.win.locator('.layers-foot [aria-label^="Add layer mask"]').click();
    await expect(v.win.locator('.layer-thumb.mask')).toHaveCount(1);
    await expect(v.win.locator('.popts .segmented button', { hasText: 'Mask' })).toHaveClass(/on/);
    await v.win.locator('.pswatch-fg input').fill('#000000');
    await v.win.keyboard.press('b');
    await click(v, 20, 250);
    await expect.poll(async () => near(await px(v, 20, 250), [255, 255, 255, 255], 30)).toBe(true);
    // the layer's own pixels are untouched
    await v.win.locator('.popts .segmented button', { hasText: 'Layer' }).click();

    // History: going back before the mask brings the gradient back at that spot.
    const steps = await history(v);
    expect(steps).toContain('Gradient');
    await v.win.locator('.panel-tabs button', { hasText: 'History' }).click();
    await v.win.locator('.phistory-row', { hasText: 'Gradient' }).click();
    await expect.poll(async () => (await px(v, 20, 250))[1]).toBeLessThan(80);
    await v.win.locator('.phistory-row').last().click();
    await expect.poll(async () => near(await px(v, 20, 250), [255, 255, 255, 255], 30)).toBe(true);

    // Crop to a box: the canvas becomes that size.
    // (the box starts as the whole canvas: drag two corners in)
    await v.win.keyboard.press('c');
    await drag(v, [0, 0], [100, 50]);
    await drag(v, [W - 1, H - 1], [299, 249]);
    await v.win.locator('.popts .btn', { hasText: 'Crop' }).click();
    await expect.poll(() => v.win.evaluate(() => {
      const s = (window as any).__veyra.store.state;
      const st = s.sequences[s.activeSequenceId].settings;
      return [st.width, st.height];
    })).toEqual([200, 200]);

    // The text tool adds a text layer where it's clicked.
    await v.win.keyboard.press('t');
    const before = await layerCount(v);
    await click(v, 100, 100);
    await expect.poll(() => layerCount(v)).toBe(before + 1);
    await expect(v.win.locator('.inspector .insp-textarea')).toBeFocused();
    await v.win.keyboard.type('Sale');
    await expect.poll(() => v.win.evaluate(() => {
      const s = (window as any).__veyra.store.state;
      const seq = s.sequences[s.activeSequenceId];
      return Object.values(seq.clips as Record<string, any>).find((c) => c.type === 'text')?.text.text;
    })).toBe('Sale');
    await v.win.locator('.pc-stage').click({ position: { x: 5, y: 5 } });

    // Develop: raising exposure on the gradient layer brightens its pixels.
    await v.win.locator('.layers-list .layer-row', { hasText: 'Layer 2' }).click();
    await v.win.locator('.tb-layouts button', { hasText: 'Develop' }).click();
    await expect(v.win.locator('.develop .panel-sub')).toHaveText('Layer 2');
    const before2 = await px(v, 100, 20);
    const exposure = v.win.locator('.dev-row', { hasText: 'Exposure' }).locator('.field.num');
    await exposure.click();
    await v.win.locator('.dev-row input.num.editing').fill('1');
    await v.win.locator('.dev-row input.num.editing').press('Enter');
    await expect.poll(async () => (await px(v, 100, 20))[1]).toBeGreaterThan(before2[1] + 20);
    await expect(v.win.locator('.dev-row.changed', { hasText: 'Exposure' })).toHaveCount(1);
    await v.win.screenshot({ path: join(dir, 'develop.png') });
    expect(v.errors).toEqual([]);
  } finally {
    await v.close();
  }
});

test('a layer mask moves with its layer', async () => {
  const v = await launch({ home: true });
  try {
    await v.win.evaluate(() => (window as any).__veyra.session.newPhotoProject('Mask', 200, 100, '#ffffff'));
    await v.win.locator('.layers-foot [aria-label="New empty layer"]').click();
    await v.win.locator('.pswatch-fg input').fill('#ff0000');
    await v.win.keyboard.press('Control+a');
    await v.win.keyboard.press('Alt+Backspace');
    await expect.poll(() => px(v, 100, 90)).toEqual([255, 0, 0, 255]);

    // a mask from a selection of the top 30 rows: only that band shows
    await v.win.keyboard.press('m');
    await drag(v, [0, 0], [199, 29]);
    await v.win.locator('.layers-foot [aria-label^="Add layer mask"]').click();
    await v.win.keyboard.press('Control+d');
    await expect.poll(async () => near(await px(v, 100, 50), [255, 255, 255, 255])).toBe(true);
    expect(await px(v, 100, 10)).toEqual([255, 0, 0, 255]);

    // 20 px down with the move tool: the band follows (rows 20 to 49)
    await v.win.keyboard.press('v');
    await v.win.keyboard.press('Shift+ArrowDown');
    await v.win.keyboard.press('Shift+ArrowDown');
    await expect.poll(async () => near(await px(v, 100, 10), [255, 255, 255, 255])).toBe(true);
    expect(await px(v, 100, 40)).toEqual([255, 0, 0, 255]);
    expect(near(await px(v, 100, 60), [255, 255, 255, 255])).toBe(true);
    const mask = await v.win.evaluate(() => {
      const s = (window as any).__veyra.store.state;
      const seq = s.sequences[s.activeSequenceId];
      const c = Object.values(seq.clips as Record<string, any>).find((x) => x.video?.mask);
      return [c.video.transform.y.value, c.video.mask.y];
    });
    expect(mask).toEqual([20, 20]);
    expect(v.errors).toEqual([]);
  } finally {
    await v.close();
  }
});

test('clone stamp copies from its source; healing keeps the tone of where it paints', async () => {
  const v = await launch({ home: true });
  try {
    await v.win.evaluate(() => (window as any).__veyra.session.newPhotoProject('Clone', 200, 100, '#ffffff'));
    await v.win.locator('.layers-foot [aria-label="New empty layer"]').click();
    await v.win.keyboard.press('m');
    await drag(v, [0, 0], [59, 99]);
    await v.win.keyboard.press('Alt+Backspace');
    await v.win.keyboard.press('Control+d');
    await expect.poll(() => px(v, 30, 50)).toEqual([0, 0, 0, 255]);

    await v.win.keyboard.press('s');
    await expect(v.win.locator('.popts-hint')).toHaveText('Alt-click to set the source');
    await click(v, 30, 50, ['Alt']);
    await expect(v.win.locator('.popts-hint')).toContainText('Source at 30, 50');
    await click(v, 150, 50);
    await expect.poll(async () => (await px(v, 150, 50))[0]).toBeLessThan(20);

    await v.win.keyboard.press('j');
    await click(v, 30, 20, ['Alt']);
    await click(v, 150, 15);
    await expect.poll(() => v.win.evaluate(() => (window as any).__veyra.store.entries().at(-1).label)).toBe('Healing brush');
    // black texture healed into white stays white
    expect((await px(v, 150, 15))[0]).toBeGreaterThan(200);
    expect(v.errors).toEqual([]);
  } finally {
    await v.close();
  }
});

test('image and layer commands: rotate, flip, image size, merge down, flatten', async () => {
  const v = await launch({ home: true });
  const size = () => v.win.evaluate(() => {
    const s = (window as any).__veyra.store.state;
    const st = s.sequences[s.activeSequenceId].settings;
    return [st.width, st.height];
  });
  try {
    await v.win.evaluate(() => (window as any).__veyra.session.newPhotoProject('Commands', 200, 100, '#ffffff'));
    await v.win.locator('.layers-foot [aria-label="New empty layer"]').click();
    await v.win.keyboard.press('m');
    await drag(v, [0, 0], [99, 99]);
    await v.win.keyboard.press('Alt+Backspace');
    await v.win.keyboard.press('Control+d');
    await expect.poll(() => px(v, 50, 50)).toEqual([0, 0, 0, 255]);

    // the left half turns into the top half
    await menu(v, 'Image', 'Rotate 90° clockwise');
    await expect.poll(size).toEqual([100, 200]);
    await expect.poll(() => px(v, 50, 50)).toEqual([0, 0, 0, 255]);
    expect(near(await px(v, 50, 150), [255, 255, 255, 255])).toBe(true);

    await menu(v, 'Image', 'Flip vertical');
    await expect.poll(async () => near(await px(v, 50, 50), [255, 255, 255, 255])).toBe(true);
    expect(await px(v, 50, 150)).toEqual([0, 0, 0, 255]);

    // Image size scales every layer with the canvas
    await menu(v, 'Image', 'Image size…');
    await expect(v.win.locator('.modal')).toContainText('Image size');
    const width = v.win.locator('.modal [title="Width"]');
    await width.click();
    await v.win.locator('.modal input.num.editing').fill('50');
    await v.win.locator('.modal input.num.editing').press('Enter');
    await v.win.locator('.modal .btn-primary').click();
    await expect.poll(size).toEqual([50, 100]);
    expect(await px(v, 25, 75)).toEqual([0, 0, 0, 255]);

    // a second layer merged down, then everything flattened into one layer
    await v.win.locator('.layers-foot [aria-label="New empty layer"]').click();
    await expect(v.win.locator('.layers-list .layer-row:not(.canvas-row)')).toHaveCount(2);
    await menu(v, 'Layer', 'Merge down');
    await expect(v.win.locator('.layers-list .layer-row:not(.canvas-row)')).toHaveCount(1);
    await v.win.keyboard.press('t');
    await v.win.locator('.pc-stage').click();
    await expect(v.win.locator('.layers-list .layer-row:not(.canvas-row)')).toHaveCount(2);
    await v.win.locator('.pc-stage').click({ position: { x: 4, y: 4 } });
    await menu(v, 'Layer', 'Flatten image');
    await expect(v.win.locator('.layers-list .layer-row:not(.canvas-row)')).toHaveCount(1);
    expect(await px(v, 25, 75)).toEqual([0, 0, 0, 255]);
    expect(v.errors).toEqual([]);
  } finally {
    await v.close();
  }
});
