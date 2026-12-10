/**
 * Removes this installed copy of Veyra (Settings, Uninstall, or `Veyra --uninstall [--purge]`).
 * A detached helper waits for Veyra to exit, then deletes the app (macOS) or runs the
 * uninstaller electron-builder installed next to it (Windows). With purge it also deletes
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

/** Start the helper. The caller must exit the app promptly: the helper waits for this process to end. */
export function startUninstall(purge: boolean): void {
  const t = uninstallTarget();
  if (!t.ok) throw new Error(t.reason);
  const data = purge ? app.getPath('userData') : '';
  if (process.platform === 'darwin') {
    const script = 'while kill -0 "$1" 2>/dev/null; do sleep 0.2; done; rm -rf "$2"; if [ -n "$3" ]; then rm -rf "$3"; fi';
    spawn('/bin/sh', ['-c', script, 'veyra-uninstall', String(process.pid), t.path, data], { detached: true, stdio: 'ignore' }).unref();
  } else {
    const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
    const script = [
      `Wait-Process -Id ${process.pid} -ErrorAction SilentlyContinue`,
      `Start-Process -FilePath ${q(t.path)} -ArgumentList '/S' -Wait`,
      data ? `Remove-Item -LiteralPath ${q(data)} -Recurse -Force -ErrorAction SilentlyContinue` : '',
    ].join('; ');
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  }
}
