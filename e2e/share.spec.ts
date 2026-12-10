import { test, expect } from '@playwright/test';
import { copyFileSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { launch, makeMedia, importMedia, appendToTimeline, stubOpen, stubSave, menu, tempDir, toastWith } from './helpers';

test('packages a project with media and opens it elsewhere; refuses a damaged package', async () => {
  const media = makeMedia();
  const dir = tempDir('share');
  const src = join(dir, 'src');
  const v = await launch();
  try {
    const { mkdirSync } = await import('node:fs');
    mkdirSync(src, { recursive: true });
    copyFileSync(media.clipA, join(src, 'bars.mp4'));
    await importMedia(v, [join(src, 'bars.mp4')]);
    await appendToTimeline(v, 'bars');
    await stubSave(v.app, join(src, 'Packaged.veyra'));
    await v.win.keyboard.press('Control+s');
    await expect(v.win.locator('.tb-save')).toHaveText(/Saved/);

    const pkg = join(dir, 'Packaged.veyrapack');
    await menu(v, 'File', 'Share and transfer');
    await stubSave(v.app, pkg);
    await v.win.locator('.modal .btn', { hasText: 'Project and media' }).click();
    await toastWith(v, 'Package saved');
    await v.win.keyboard.press('Escape');

    const dest = join(dir, 'other-computer');
    mkdirSync(dest);
    await stubOpen(v.app, [[pkg], [dest]]);
    await menu(v, 'File', 'Open project…');
    await expect.poll(() => v.win.evaluate(() => (window as any).__veyra.useEditor.getState().projectPath)).toBe(join(dest, 'Packaged', 'Packaged.veyra'));
    const paths = await v.win.evaluate(() => Object.values((window as any).__veyra.store.state.media as Record<string, { path: string }>).map((m) => m.path));
    expect(paths.every((p) => p.startsWith(join(dest, 'Packaged', 'media')))).toBe(true);
    expect(paths.every((p) => existsSync(p))).toBe(true);

    // One flipped byte in the media makes the whole package refuse to open
    const bad = join(dir, 'damaged.veyrapack');
    const bytes = readFileSync(pkg);
    bytes[Math.floor(bytes.length / 2)] ^= 0xff;
    writeFileSync(bad, bytes);
    await stubOpen(v.app, [[bad], [dest]]);
    await menu(v, 'File', 'Open project…');
    expect(await toastWith(v, "Couldn't unpack")).toMatch(/damaged|checksum/);
  } finally {
    await v.close();
  }
});
