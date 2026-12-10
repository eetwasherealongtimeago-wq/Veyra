/**
 * Removes this installed copy of Veyra (Settings, Uninstall, or `Veyra --uninstall [--purge]`).
 * On macOS a detached helper waits for Veyra to exit, then deletes the app; on Windows the
 * uninstaller electron-builder installed next to it runs silently and closes Veyra itself. With purge it also deletes
 * the user-data folder: settings, caches, crash journals and version history. Project files
 * and media live wherever the user saved them and are never touched.
 */
import { app } from 'electron';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

export type UninstallTarget = { ok: true; path: string } | { ok: false; reason: string };

export function uninstallTarget(): UninstallTarget {
  if (!app.isPackaged) return { ok: false, reason: "This copy of Veyra runs from its source code, so there's no installed app to remove. Delete the source folder instead." };
  if (process.platform === 'darwin') {
    const i = process.execPath.indexOf('.app/Contents/MacOS/');
    if (i < 0) return { ok: false, reason: `Veyra isn't running from an app bundle (${process.execPath}), so it can't remove itself. Delete Veyra.app instead.` };
    return { ok: true, path: process.execPath.slice(0, i + 4) };
  }
  if (process.platform === 'win32') {
    const dir = dirname(process.execPath);
    const uninstaller = join(dir, 'Uninstall Veyra.exe');
    if (!existsSync(uninstaller)) return { ok: false, reason: `The uninstaller isn't in ${dir}. Remove Veyra from Settings, Apps, Installed apps instead.` };
    return { ok: true, path: uninstaller };
  }
  return { ok: false, reason: 'Veyra can remove itself on macOS and Windows only.' };
}

/**
 * Start the removal. The caller must exit the app promptly: the helper waits for this process to end.
 * Returns a note for the user when part of the job is left to them.
 */
export function startUninstall(purge: boolean): string | null {
  const t = uninstallTarget();
  if (!t.ok) throw new Error(t.reason);
  const data = purge ? app.getPath('userData') : '';
  if (process.platform === 'darwin') {
    const script = 'while kill -0 "$1" 2>/dev/null; do sleep 0.2; done; rm -rf "$2"; if [ -n "$3" ]; then rm -rf "$3"; fi';
    spawn('/bin/sh', ['-c', script, 'veyra-uninstall', String(process.pid), t.path, data], { detached: true, stdio: 'ignore' }).unref();
  } else {
    // electron-builder's uninstaller closes any running Veyra itself, copies itself to TEMP and
    // removes the install folder; --delete-app-data also removes %APPDATA%\Veyra.
    spawn(t.path, purge ? ['/S', '--delete-app-data'] : ['/S'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    const standard = join(app.getPath('appData'), 'Veyra');
    if (data && data.toLowerCase() !== standard.toLowerCase()) return `The uninstaller removes ${standard} only. Delete ${data} yourself once Veyra has closed.`;
  }
  return null;
}
