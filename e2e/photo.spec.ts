import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { launch, stubSave, stubOpen, menu, tempDir, toastWith, FFMPEG, type Veyra } from './helpers';

/** Decoded RGBA pixels of an image file. */
function pixels(file: string, w: number, h: number) {
  const raw = execFileSync(FFMPEG, ['-v', 'error', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-']);
  expect(raw.length).toBe(w * h * 4);
  return (x: number, y: number) => [...raw.subarray((y * w + x) * 4, (y * w + x) * 4 + 4)];
}

const near = (a: number[], b: number[], tol = 6) => a.every((v, i) => Math.abs(v - b[i]) <= tol);

/** Layer names, top to bottom, as the Layers panel lists them. */
const layerNames = (v: Veyra) => v.win.locator('.layers-list .layer-row:not(.canvas-row) .layer-name').allTextContents();

async function setNumber(v: Veyra, scope: string, title: string, value: number) {
  await v.win.locator(`${scope} [title="${title}"]`).click();
  const input = v.win.locator(`${scope} input.num.editing`);
  await input.fill(String(value));
  await input.press('Enter');
}

test('photo mode: canvas, layers, blend and opacity, export with transparency, save and reopen', async () => {
  const dir = tempDir('photo');
  // A 200×100 half-transparent red PNG to use as an image layer.
  const red = join(dir, 'red.png');
  execFileSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red@0.5:s=200x100,format=rgba', '-frames:v', '1', '-y', red]);
  const v = await launch({ home: true });
  try {
    // Start screen: choose Photo, a custom size and a transparent background.
    const home = v.win.locator('.home');
    await home.locator('.home-mode button', { hasText: 'Photo' }).click();
    await v.win.locator('#home-project-name').fill('Poster');
    await setNumber(v, '.home-photo', 'Width', 640);
    await setNumber(v, '.home-photo', 'Height', 360);
    await home.locator('.home-photo .segmented button', { hasText: 'Transparent' }).click();
    await v.win.screenshot({ path: join(dir, 'photo-home.png') });
    await home.locator('.btn-primary', { hasText: 'Create' }).click();

    // The photo workspace: tools, canvas, properties and layers; no timeline, and its own workspaces.
    await expect(v.win.locator('.layers')).toBeVisible();
    await expect(v.win.locator('.ptools')).toBeVisible();
    await expect(v.win.locator('.timeline')).toHaveCount(0);
    await expect(v.win.locator('.tb-layouts button')).toHaveText(['Edit', 'Develop']);
    await expect(v.win.locator('.layers .canvas-row')).toContainText('640 × 360');
    await expect(v.win.locator('.statusbar')).toContainText('640×360 px');
    const state = () => v.win.evaluate(() => (window as any).__veyra.store.state);
    expect((await state()).mode).toBe('photo');

    // Add the image (fits as is, centred), then text with the text tool, then a fill from the panel.
    await stubOpen(v.app, [red]);
    await v.win.keyboard.press('Control+i');
    await expect(v.win.locator('.layers-list .layer-row:not(.canvas-row)')).toHaveCount(1);
    await v.win.keyboard.press('t');
    await v.win.locator('.pc-stage').click();
    await expect(v.win.locator('.inspector .insp-textarea')).toBeFocused();
    await v.win.locator('.layers-foot [aria-label="Add color fill"]').click();
    await expect.poll(() => layerNames(v)).toEqual(['Color fill', 'Text', 'red']);

    // Move the white fill to the bottom with the shortcut, hide the text.
    await v.win.keyboard.press('Control+[');
    await v.win.keyboard.press('Control+[');
    await expect.poll(() => layerNames(v)).toEqual(['Text', 'red', 'Color fill']);
    await v.win.locator('.layer-row', { hasText: 'Text' }).locator('.layer-eye').click();
    await expect(v.win.locator('.layer-row', { hasText: 'Text' })).toHaveClass(/hidden-layer/);

    // Blend mode and opacity apply to the selected layer and show as tags.
    await v.win.locator('.layer-row', { hasText: 'red' }).click();
    await setNumber(v, '.layers-props', 'Opacity', 50);
    await expect(v.win.locator('.layer-row', { hasText: 'red' }).locator('.layer-tag')).toHaveText('50%');
    await v.win.screenshot({ path: join(dir, 'photo-layers.png') });

    // Export as PNG: red at 50% image alpha × 50% opacity over white = (255, 191, 191); outside it, white.
    const png = join(dir, 'poster.png');
    await stubSave(v.app, png);
    await v.win.keyboard.press('Control+Shift+e');
    await expect(v.win.locator('.modal')).toContainText('Export image');
    await v.win.locator('.modal .btn-primary', { hasText: 'Export' }).click();
    await toastWith(v, 'Exported poster.png, 640 × 360');
    let px = pixels(png, 640, 360);
    expect(near(px(320, 180), [255, 191, 191, 255])).toBe(true);
    expect(near(px(10, 10), [255, 255, 255, 255])).toBe(true);

    // Hide the fill: the transparent canvas shows through, and the PNG keeps the alpha.
    await v.win.locator('.layer-row', { hasText: 'Color fill' }).locator('.layer-eye').click();
    await v.win.locator('.layer-row', { hasText: 'red' }).click();
    await v.win.keyboard.press('Control+Shift+e');
    await v.win.locator('.modal .btn-primary', { hasText: 'Export' }).click();
    await toastWith(v, 'Exported poster.png, 640 × 360');
    await v.win.waitForTimeout(300);
    px = pixels(png, 640, 360);
    expect(px(10, 10)[3]).toBe(0);
    const c = px(320, 180);
    expect(c[0]).toBeGreaterThan(240);
    expect(c[1]).toBeLessThan(10);
    expect(Math.abs(c[3] - 64)).toBeLessThanOrEqual(6);

    // Half-size JPEG: no alpha, so transparent areas turn white.
    const jpg = join(dir, 'poster.jpg');
    await stubSave(v.app, jpg);
    await v.win.keyboard.press('Control+Shift+e');
    await v.win.locator('.modal .segmented button', { hasText: 'JPEG' }).click();
    await v.win.locator('.modal [title="Size"] select').selectOption({ label: '50%' });
    await expect(v.win.locator('.modal')).toContainText('320 × 180 px');
    await v.win.locator('.modal .btn-primary', { hasText: 'Export' }).click();
    await toastWith(v, 'Exported poster.jpg, 320 × 180');
    px = pixels(jpg, 320, 180);
    expect(near(px(5, 5), [255, 255, 255, 255], 8)).toBe(true);

    // Canvas dialog changes size; undo restores it.
    await menu(v, 'Image', 'Canvas size and background…');
    await setNumber(v, '.modal', 'Width', 800);
    await v.win.locator('.modal .btn-primary').click();
    await expect(v.win.locator('.layers .canvas-row')).toContainText('800 × 360');
    await v.win.keyboard.press('Control+z');
    await expect(v.win.locator('.layers .canvas-row')).toContainText('640 × 360');

    // Duplicate and delete with shortcuts.
    await v.win.locator('.layer-row', { hasText: 'red' }).click();
    await v.win.keyboard.press('Control+j');
    await expect.poll(() => layerNames(v)).toEqual(['Text', 'red copy', 'red', 'Color fill']);
    await v.win.keyboard.press('Delete');
    await expect.poll(() => layerNames(v)).toEqual(['Text', 'red', 'Color fill']);

    // Save, close, reopen from Recent: same layers, still a photo.
    // Asked for a .veyra name, it saves a .veyraphoto: the picture first, then the document.
    await stubSave(v.app, join(dir, 'Poster.veyra'));
    await v.win.keyboard.press('Control+s');
    await expect(v.win.locator('.tb-save')).toHaveText(/Saved/);
    const file = join(dir, 'Poster.veyraphoto');
    expect(existsSync(join(dir, 'Poster.veyra'))).toBe(false);
    expect(execFileSync('tar', ['tf', file], { encoding: 'utf8' }).trim().split('\n').slice(0, 3)).toEqual(['composite.png', 'document.json', 'thumbnail.jpg']);
    await menu(v, 'File', 'Close project');
    await expect(home).toBeVisible();
    await home.locator('.dlg-list-row', { hasText: 'Poster' }).click();
    await expect(v.win.locator('.layers')).toBeVisible();
    await expect.poll(() => layerNames(v)).toEqual(['Text', 'red', 'Color fill']);
    await expect(v.win.locator('.layer-row', { hasText: 'Text' })).toHaveClass(/hidden-layer/);

    // Open an image: a new photo the size of the image, with it as the only layer.
    await menu(v, 'File', 'Close project');
    await home.locator('.home-mode button', { hasText: 'Photo' }).click();
    await stubOpen(v.app, [red]);
    await home.locator('.btn', { hasText: 'Open an image' }).click();
    await expect(v.win.locator('.layers .canvas-row')).toContainText('200 × 100');
    await expect.poll(() => layerNames(v)).toEqual(['red']);
    expect((await state()).name).toBe('red');
    expect(v.errors).toEqual([]);
  } finally {
    await v.close();
  }
});
