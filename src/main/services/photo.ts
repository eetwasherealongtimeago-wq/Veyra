/**
 * Photo documents: save and open .veyraphoto files (see photofile.ts), and the raster store
 * behind them. Painted pixels and masks are written to userData/rasters/<document id> as PNGs
 * named by revision as soon as they change, so undo, crash recovery and version history can
 * bring back any recent state; saving copies the current ones into the document file.
 */
import { BrowserWindow, ipcMain } from 'electron';
import { promises as fsp } from 'node:fs';
import { join } from 'node:path';
import { gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import type { SaveResult, VersionEntry } from '@shared/ipc';
import { ensure, paths } from '../paths';
import { readJson } from '../atomic';
import { log } from '../log';
import { compositeRange, pngSize, readPhotoDocument, readPhotoFile, RASTER_FILE, sha256, writePhotoFile } from '../photofile';
import { snapshot } from './project';

const gunz = promisify(gunzip);

function safeId(id: string): string {
  if (!/^[\w-]{1,80}$/.test(id)) throw new Error('Invalid document id');
  return id;
}

const rastersRoot = () => ensure(join(paths.userData, 'rasters'));
export const rasterDir = (projectId: string) => ensure(join(rastersRoot(), safeId(projectId)));

function documentIdOf(json: string): string {
  const m = /"project":\{"schema":\d+,"id":"([\w-]+)"/.exec(json.slice(0, 400)) ?? /"id":"([\w-]{8,80})"/.exec(json.slice(0, 2000));
  if (!m) throw new Error('The document has no id');
  return m[1];
}

function headerOf(json: string): { device: string | null; savedAt: number | null } {
  const head = json.slice(0, 600);
  const device = /"device":"((?:[^"\\]|\\.){0,200})"/.exec(head)?.[1];
  const savedAt = Number(/"savedAt":(\d+)/.exec(head)?.[1]) || null;
  return { device: device ? (JSON.parse(`"${device}"`) as string) : null, savedAt };
}

export interface PhotoSaveOptions {
  path: string;
  json: string;
  /** Raster file names (<id>.<rev>.png) the document uses; they're in its raster folder. */
  rasters: string[];
  composite: Uint8Array;
  thumbnail: Uint8Array;
  kind?: VersionEntry['kind'];
  label?: string;
  /** sha256 of the document JSON this device last read or wrote; a mismatch means another device saved. */
  expect?: string | null;
}

export async function savePhoto(o: PhotoSaveOptions): Promise<SaveResult> {
  if (o.expect !== undefined) {
    const current = await readPhotoDocument(o.path).catch(() => null);
    if (current !== null && sha256(current) !== o.expect) return { path: o.path, bytes: 0, savedAt: 0, sha256: '', conflict: headerOf(current) };
  }
  const id = documentIdOf(o.json);
  const dir = rasterDir(id);
  const { bytes, jsonSha256 } = await writePhotoFile(o.path, { json: o.json, composite: o.composite, thumbnail: o.thumbnail, rasters: o.rasters.map((name) => ({ name, path: join(dir, name) })) });
  try {
    await snapshot(id, o.json, o.kind ?? 'save', o.label);
  } catch (err) {
    log('warn', 'version snapshot failed', err);
  }
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('media:changed', o.path);
  return { path: o.path, bytes, savedAt: Date.now(), sha256: jsonSha256 };
}

export async function openPhoto(path: string): Promise<{ json: string; sha256: string; rasterDir: string }> {
  let dir = '';
  const { json } = await readPhotoFile(path, async (j) => (dir = rasterDir(documentIdOf(j))));
  return { json, sha256: sha256(json), rasterDir: dir };
}

/** Size of the picture in a photo file (for using it as media). */
export async function photoInfo(path: string): Promise<{ width: number; height: number }> {
  const { offset } = await compositeRange(path);
  const fh = await fsp.open(path, 'r');
  try {
    const head = Buffer.alloc(32);
    await fh.read(head, 0, 32, offset);
    const s = pngSize(head);
    if (!s) throw new Error('The photo has no picture');
    return s;
  } finally {
    await fh.close();
  }
}

/** Revisions are made by uid('r') (core/ids.ts); they appear in documents and in journal patches. */
const REV = /"(r_[0-9A-Za-z]{12})"/g;
const revsIn = (text: string, into: Set<string>) => {
  for (const m of text.matchAll(REV)) into.add(m[1]);
};

/**
 * Delete stored rasters nothing refers to any more: not the crash journal, not the last ten
 * versions in version history, and not written in the last day (another window may be using it).
 */
export async function collectRasters(now = Date.now()): Promise<{ removed: number; bytes: number }> {
  let removed = 0;
  let bytes = 0;
  let docs: string[] = [];
  try {
    docs = await fsp.readdir(rastersRoot());
  } catch {
    return { removed, bytes };
  }
  for (const id of docs) {
    if (!/^[\w-]{1,80}$/.test(id)) continue;
    const dir = join(rastersRoot(), id);
    const keep = new Set<string>();
    const journal = join(paths.journals, id);
    for (const f of ['base.json', 'journal.ndjson']) revsIn(await fsp.readFile(join(journal, f), 'utf8').catch(() => ''), keep);
    const idx = await readJson<{ versions: VersionEntry[] }>(join(paths.history, id, 'index.json'), { versions: [] });
    for (const v of idx.versions.slice(-10)) {
      const gz = await fsp.readFile(v.path).catch(() => null);
      if (gz) revsIn((await gunz(gz).catch(() => Buffer.alloc(0))).toString('utf8'), keep);
    }
    let left = 0;
    for (const name of await fsp.readdir(dir).catch(() => [] as string[])) {
      const full = join(dir, name);
      const st = await fsp.stat(full).catch(() => null);
      if (!st) continue;
      const rev = RASTER_FILE.test(name) ? name.split('.')[1] : null;
      const tmp = name.startsWith('.') && name.endsWith('.tmp');
      if ((rev && keep.has(rev)) || now - st.mtimeMs < 86400e3) {
        left++;
        continue;
      }
      if (rev || tmp) {
        await fsp.rm(full, { force: true });
        removed++;
        bytes += st.size;
      } else left++;
    }
    if (!left) await fsp.rmdir(dir).catch(() => {});
  }
  return { removed, bytes };
}

export function registerPhotoIpc(): void {
  ipcMain.handle('photo:save', (_e, o: PhotoSaveOptions) => savePhoto(o));
  ipcMain.handle('photo:open', (_e, path: string) => openPhoto(path));
  ipcMain.handle('photo:document', (_e, path: string) => readPhotoDocument(path));
  ipcMain.handle('photo:info', (_e, path: string) => photoInfo(path));
  ipcMain.handle('photo:rasterDir', (_e, projectId: string) => rasterDir(projectId));
  setTimeout(() => void collectRasters().catch((e) => log('warn', 'raster cleanup failed', e)), 20_000);
}
