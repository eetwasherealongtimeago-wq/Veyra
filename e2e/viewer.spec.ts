import { test, expect } from '@playwright/test';
import { launch, makeMedia, importMedia, appendToTimeline, clipCount, menu } from './helpers';

test('drags the selected clip in the program viewer to move, scale and rotate it', async () => {
  const media = makeMedia();
  const v = await launch();
  try {
    await importMedia(v, [media.clipB]);
    await appendToTimeline(v, 'pattern');
    await expect.poll(() => clipCount(v)).toBe(1);
    await v.win.locator('.timeline .tl-canvas').click({ position: { x: 40, y: 8 } });
    const transform = () =>
      v.win.evaluate(() => {
        const s = (window as any).__veyra.store.state;
        const c: any = Object.values(s.sequences[s.activeSequenceId].clips)[0];
        const t = c.video.transform;
        return { x: t.x.value, y: t.y.value, scale: t.scale.value, rotation: t.rotation.value };
      });
    const drag = async (selector: string, nth: number, dx: number, dy: number, shift = false) => {
      const b = (await v.win.locator(selector).nth(nth).boundingBox())!;
      const x = b.x + b.width / 2;
      const y = b.y + b.height / 2;
      await v.win.mouse.move(x, y);
      if (shift) await v.win.keyboard.down('Shift');
      await v.win.mouse.down();
      await v.win.mouse.move(x + dx / 2, y + dy / 2, { steps: 3 });
      await v.win.mouse.move(x + dx, y + dy, { steps: 3 });
      await v.win.mouse.up();
      if (shift) await v.win.keyboard.up('Shift');
    };
    await expect(v.win.locator('.xform-overlay')).toHaveCount(1);

    await drag('.xform-body', 0, 50, 8, true); // Shift keeps it on one axis
    const moved = await transform();
    expect(moved.x).toBeGreaterThan(50);
    expect(moved.y).toBe(0);

    await drag('.xform-corner', 0, 30, 17); // top-left corner towards the centre
    expect((await transform()).scale).toBeLessThan(100);

    await drag('.xform-rotate', 0, 60, 0, true);
    const rotated = (await transform()).rotation;
    expect(rotated).toBeGreaterThan(0); // clockwise
    expect(rotated % 15).toBe(0);

    // Each drag is one undo step.
    for (let i = 0; i < 3; i++) await v.win.keyboard.press('Control+z');
    expect(await transform()).toEqual({ x: 0, y: 0, scale: 100, rotation: 0 });
    expect(v.errors).toEqual([]);
  } finally {
    await v.close();
  }
});

test('outlines and moves a title in the program viewer, measured with its own font', async () => {
  const v = await launch();
  try {
    await menu(v, 'Clip', 'Add title');
    await expect.poll(() => clipCount(v)).toBe(1);
    await v.win.locator('.inspector select').first().selectOption('IBM Plex Serif');
    await v.win.evaluate(() => (window as any).__veyra.transports.program.seek(705600000));
    await expect(v.win.locator('.xform-overlay')).toHaveCount(1);
    // The page measures titles, so the bundled faces must be loaded there as in the render worker.
    await expect
      .poll(() => v.win.evaluate(() => [...(document.fonts as any)].some((f: FontFace) => f.family.replace(/"/g, '') === 'IBM Plex Serif' && f.status === 'loaded')))
      .toBe(true);
    const b = (await v.win.locator('.xform-body').boundingBox())!;
    await v.win.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await v.win.mouse.down();
    await v.win.mouse.move(b.x + b.width / 2 + 40, b.y + b.height / 2, { steps: 5 });
    await v.win.mouse.up();
    const x = await v.win.evaluate(() => {
      const s = (window as any).__veyra.store.state;
      const c: any = Object.values(s.sequences[s.activeSequenceId].clips)[0];
      return c.video.transform.x.value;
    });
    expect(x).toBeGreaterThan(50);
    expect(v.errors).toEqual([]);
  } finally {
    await v.close();
  }
});
