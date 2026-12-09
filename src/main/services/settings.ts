import { ipcMain } from 'electron';
import { readFileSync } from 'node:fs';
import { paths } from '../paths';
import { writeFileAtomic } from '../atomic';

export type Settings = Record<string, unknown>;

let cache: Settings | null = null;
let writeChain: Promise<unknown> = Promise.resolve();

export function getSettings(): Settings {
  if (!cache) {
    try {
      cache = JSON.parse(readFileSync(paths.settingsFile, 'utf8')) as Settings;
    } catch {
      cache = {};
    }
  }
  return cache;
}

export function setSettings(patch: Settings): Settings {
  const next = { ...getSettings(), ...patch };
  for (const [k, v] of Object.entries(patch)) if (v === undefined || v === null) delete next[k];
  cache = next;
  const snapshot = JSON.stringify(next, null, 2);
  writeChain = writeChain.then(() => writeFileAtomic(paths.settingsFile, snapshot)).catch(() => undefined);
  return next;
}

export function registerSettingsIpc(): void {
  ipcMain.handle('settings:get', () => getSettings());
  ipcMain.handle('settings:set', (_e, patch: Settings) => setSettings(patch));
}
