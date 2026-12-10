import { test, expect } from '@playwright/test';
import { launch, makeMedia, importMedia, clipCount } from './helpers';

test('organizes media into bins and drags media to the timeline', async () => {
  const media = makeMedia();
  const v = await launch();
  try {
    await importMedia(v, [media.clipA, media.tone]);
    const pool = v.win.locator('.media-pool');
    const binOf = (name: string) =>
      v.win.evaluate((name) => {
        const p = (window as any).__veyra.store.state;
        const item: any = [...Object.values(p.media), ...Object.values(p.bins)].find((x: any) => x.name === name);
        return p.bins[item.binId ?? item.parentId]?.parentId ? p.bins[item.binId ?? item.parentId].name : 'Project';
      }, name);
    for (const name of ['Footage', 'Sound']) {
      await pool.locator('.panel-head [data-tip="New bin"]').click();
      await pool.locator('.pool-rename').fill(name);
      await v.win.keyboard.press('Enter');
    }
    // Drag a clip onto a bin.
    await pool.locator('.pool-item', { hasText: 'bars' }).dragTo(pool.locator('.pool-item.bin', { hasText: 'Footage' }));
    expect(await binOf('bars')).toBe('Footage');
    // Move with the context menu.
    await pool.locator('.pool-item', { hasText: 'tone' }).click({ button: 'right' });
    await v.win.locator('.menu-item', { hasText: 'Move to' }).hover();
    await v.win.locator('.menu-item', { hasText: 'Project / Sound' }).click();
    expect(await binOf('tone')).toBe('Sound');
    // A bin can go into another bin, but not into itself or its own child.
    await pool.locator('.pool-item.bin', { hasText: 'Sound' }).dragTo(pool.locator('.pool-item.bin', { hasText: 'Footage' }));
    expect(await binOf('Sound')).toBe('Footage');
    await pool.locator('.pool-item.bin', { hasText: 'Footage' }).click({ button: 'right' });
    await expect(v.win.locator('.menu-item', { hasText: 'Move to' })).toHaveClass(/disabled/);
    await v.win.keyboard.press('Escape');
    // Back up to the project from inside a bin, via the breadcrumb.
    await pool.locator('.pool-item.bin', { hasText: 'Footage' }).dblclick();
    await pool.locator('.pool-item', { hasText: 'bars' }).dragTo(pool.locator('.crumbs button', { hasText: 'Project' }));
    expect(await binOf('bars')).toBe('Project');
    // Media still drags onto the timeline.
    await pool.locator('.crumbs button', { hasText: 'Project' }).click();
    await pool.locator('.pool-item', { hasText: 'bars' }).dragTo(v.win.locator('.timeline .tl-canvas'), { targetPosition: { x: 120, y: 150 } });
    await expect.poll(() => clipCount(v)).toBeGreaterThan(0);
    // Each move is one undo step.
    const undo = () => v.win.keyboard.press('Control+z');
    await undo();
    await expect.poll(() => clipCount(v)).toBe(0);
    await undo();
    expect(await binOf('bars')).toBe('Footage');
    await undo();
    expect(await binOf('Sound')).toBe('Project');
    await undo();
    expect(await binOf('tone')).toBe('Project');
    await undo();
    expect(await binOf('bars')).toBe('Project');
    expect(v.errors).toEqual([]);
  } finally {
    await v.close();
  }
});
