/**
 * Camera raw: a synthetic DNG whose true colours are known is developed through the raw dialog,
 * and the picture that comes out has those colours, at the camera's white balance or another.
 */
import { test, expect } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, tempDir } from './helpers';
import { makeDng, toSrgb8 } from './dng';

type Linear = [number, number, number];
const PATCHES: Linear[] = [
  [0.18, 0.18, 0.18],
  [0.6, 0.08, 0.05],
  [0.1, 0.45, 0.08],
  [0.05, 0.1, 0.55],
  [0.45, 0.25, 0.18],
  [0.7, 0.7, 0.7],
];
const P = 64;
const W = P * 3;
const H = P * 2;

test('a raw file develops with real demosaicing and white balance', async () => {
  test.setTimeout(180_000);
  const dir = tempDir('raw');
  const path = join(dir, 'Test shot.dng');
  // The camera sees white as (0.55, 1, 0.75): without white balance the picture would be green.
  writeFileSync(path, makeDng({ width: W, height: H, neutral: [0.55, 1, 0.75], pixel: (x, y) => PATCHES[Math.floor(y / P) * 3 + Math.floor(x / P)] }));
  const v = await launch({ home: true });
  try {
    await v.win.evaluate((p) => (window as any).__veyra.session.openImageAsPhoto(p), path);
    const dlg = v.win.locator('.modal', { hasText: 'Camera raw: Test shot.dng' });
    await expect(dlg).toBeVisible();
    await expect(dlg.locator('.raw-camera')).toContainText('Veyra Test camera', { timeout: 60_000 });
    await expect(dlg.locator('.raw-camera')).toContainText(`${W} × ${H} px`);
    await dlg.locator('.check', { hasText: 'Auto brightness' }).click();
    await expect(dlg.locator('.raw-busy')).toHaveCount(0, { timeout: 60_000 });
    await v.win.screenshot({ path: join(dir, 'raw-dialog.png') });
    await dlg.locator('.btn', { hasText: 'Open' }).click();
    await expect(dlg).toHaveCount(0, { timeout: 60_000 });
    await expect(v.win.locator('.layers-list .layer-row:not(.canvas-row) .layer-name')).toHaveText(['Test shot']);

    const sample = () =>
      v.win.evaluate(
        async ([P]) => {
          const vy = (window as any).__veyra;
          const s = vy.store.state;
          const seq = s.sequences[s.activeSequenceId];
          const bmp = await vy.viewerEngine('program').grab(0, seq.settings.width, seq.id);
          const c = new OffscreenCanvas(bmp.width, bmp.height);
          const g = c.getContext('2d')!;
          g.drawImage(bmp, 0, 0);
          bmp.close();
          const out: number[][] = [];
          for (let i = 0; i < 6; i++) {
            const d = g.getImageData((i % 3) * P + P / 2 - 8, Math.floor(i / 3) * P + P / 2 - 8, 16, 16).data;
            const m = [0, 0, 0];
            for (let k = 0; k < d.length; k += 4) for (let ch = 0; ch < 3; ch++) m[ch] += d[k + ch] / (d.length / 4);
            out.push(m.map(Math.round));
          }
          return { size: [seq.settings.width, seq.settings.height], out };
        },
        [P],
      );
    const r = await sample();
    console.log('raw patches', r.out, 'want', PATCHES.map((p) => p.map(toSrgb8)));
    expect(r.size).toEqual([W, H]);
    r.out.forEach((got, i) => got.forEach((c, ch) => expect(Math.abs(c - toSrgb8(PATCHES[i][ch])), `patch ${i} channel ${ch}: ${got}`).toBeLessThanOrEqual(3)));

    // Developed again as a layer at a tungsten temperature, the gray patch turns blue.
    await v.win.evaluate((p) => (window as any).__veyra.photo.addImageLayers([p]), path);
    const dlg2 = v.win.locator('.modal', { hasText: 'Camera raw: Test shot.dng' });
    await expect(dlg2.locator('.raw-camera')).toContainText('Veyra Test camera', { timeout: 60_000 });
    await dlg2.locator('select').selectOption('custom');
    await dlg2.locator('.btn', { hasText: 'Add layer' }).click();
    await expect(dlg2).toHaveCount(0, { timeout: 60_000 });
    await expect(v.win.locator('.layers-list .layer-row:not(.canvas-row)')).toHaveCount(2);
    // 5500 K on a D65 scene: slightly warm correction, so gray leans blue over red.
    await dlg2.waitFor({ state: 'detached' });
    const warm = await sample();
    console.log('raw 5500K gray', warm.out[0]);
    expect(warm.out[0][2]).toBeGreaterThan(warm.out[0][0]);
    expect(v.errors).toEqual([]);
  } finally {
    await v.close();
  }
});
