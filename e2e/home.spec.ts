import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { launch, makeMedia, stubSave, stubOpen, stubMessage, menu, tempDir } from './helpers';

test('start screen: create, close, reopen from recent, import from it, start-up choice', async () => {
  const dir = tempDir('home');
  const media = makeMedia();
  const v = await launch({ home: true });
  let again: Awaited<ReturnType<typeof launch>> | null = null;
  try {
    const home = v.win.locator('.home');
    await expect(home).toBeVisible();
    await expect(v.win.locator('.statusbar')).toHaveCount(0);
    await expect(v.win.locator('.tb-layouts')).toHaveCount(0);
    await expect(home.locator('.home-lists')).toContainText('Projects you open or save appear here.');
    await v.win.screenshot({ path: join(dir, 'home-empty.png') });

    // Create a named project; the editor replaces the start screen.
    await v.win.locator('#home-project-name').fill('Trip to the coast');
    await v.win.locator('#home-project-name').press('Enter');
    await expect(v.win.locator('.timeline')).toBeVisible();
    await expect(home).toHaveCount(0);
    await expect(v.win.locator('.tb-center')).toContainText('Trip to the coast');
    expect(await v.win.evaluate(() => (window as any).__veyra.store.state.name)).toBe('Trip to the coast');

    const file = join(dir, 'Trip to the coast.veyra');
    await stubSave(v.app, file);
    await v.win.keyboard.press('Control+s');
    await expect(v.win.locator('.tb-save')).toHaveText(/Saved/);

    // Close project returns to the start screen, which lists it under Recent projects.
    await menu(v, 'File', 'Close project');
    await expect(home).toBeVisible();
    const row = home.locator('.dlg-list-row', { hasText: 'Trip to the coast' });
    await expect(row).toBeVisible();
    await v.win.screenshot({ path: join(dir, 'home-recent.png') });
    await row.click();
    await expect(v.win.locator('.timeline')).toBeVisible();
    await expect(v.win.locator('.tb-center')).toContainText('Trip to the coast');
    expect(await v.win.evaluate(() => (window as any).__veyra.useEditor.getState().projectPath)).toBe(file);

    // Importing from the start screen shows the editor with the new media.
    await menu(v, 'File', 'Close project');
    await expect(home).toBeVisible();
    await stubOpen(v.app, [media.tone]);
    await v.win.keyboard.press('Control+i');
    await expect(v.win.locator('.timeline')).toBeVisible();
    await expect(v.win.locator('.pool-item', { hasText: 'tone' })).toBeVisible();

    // Start-up choice: the default shows the start screen; "Last project" reopens it.
    await stubMessage(v.app, 1); // "Don't save" for the unsaved import
    await menu(v, 'File', 'Close project');
    await expect(home).toBeVisible();
    await home.locator('.btn', { hasText: 'Settings' }).click();
    await v.win.locator('.modal .segmented button', { hasText: 'Last project' }).click();
    await v.win.locator('.modal .modal-x').click();
    await v.win.waitForTimeout(800); // settings are written after a short delay
    expect(v.errors).toEqual([]);
    await v.close();

    again = await launch({ userData: v.userData, home: true });
    await expect(again.win.locator('.timeline')).toBeVisible();
    await expect(again.win.locator('.tb-center')).toContainText('Trip to the coast');
    expect(again.errors).toEqual([]);
  } finally {
    await v.close();
    await again?.close();
  }
});

test('uninstall: Settings opens the confirmation, which explains why a source copy cannot remove itself', async () => {
  const v = await launch({ home: true });
  try {
    await v.win.locator('.home .btn', { hasText: 'Settings' }).click();
    await v.win.locator('.modal .btn', { hasText: 'Uninstall Veyra…' }).click();
    const dlg = v.win.locator('.modal', { hasText: 'Uninstall Veyra' });
    await expect(dlg).toContainText("runs from its source code, so there's no installed app to remove");
    await expect(dlg.locator('.btn', { hasText: 'Quit and uninstall' })).toBeDisabled();
    await v.win.screenshot({ path: join(tempDir('uninstall'), 'dialog.png') });
    await dlg.locator('.btn', { hasText: 'Cancel' }).click();
    await expect(v.win.locator('.modal')).toHaveCount(0);
    expect(v.errors).toEqual([]);
  } finally {
    await v.close();
  }
});
