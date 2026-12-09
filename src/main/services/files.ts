import { ipcMain, dialog, BrowserWindow } from 'electron';
import { promises as fsp, createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, basename, dirname } from 'node:path';
import type { DirEntry, FileStat } from '@shared/ipc';
import { writeFileAtomic } from '../atomic';
import { paths } from '../paths';

const writers = new Map<number, fsp.FileHandle>();
let nextHandle = 1;

/**
 * Fast content fingerprint used to identify media across machines and renames:
 * sha256 over size + three 1 MiB samples (head, middle, tail).
 * Reads at most 3 MiB regardless of file size.
 */
export async function fingerprint(path: string): Promise<string> {
  const stat = await fsp.stat(path);
  const size = stat.size;
  const CHUNK = 1 << 20;
  const hash = createHash('sha256');
  hash.update(`veyra-fp1:${size}:`);
  const fh = await fsp.open(path, 'r');
  try {
    const offsets = size <= CHUNK * 3 ? [0] : [0, Math.floor(size / 2 - CHUNK / 2), size - CHUNK];
    for (const off of offsets) {
      const len = size <= CHUNK * 3 ? size : CHUNK;
      const buf = Buffer.alloc(len);
      await fh.read(buf, 0, len, off);
      hash.update(buf);
    }
  } finally {
    await fh.close();
  }
  return hash.digest('hex').slice(0, 32);
}

export async function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(path)
      .on('data', (d) => h.update(d))
      .on('end', () => resolve(h.digest('hex')))
      .on('error', reject);
  });
}

/** Breadth-first search for a file by name (used by media relinking). */
/**
 * Find files under `roots` (breadth-first, bounded). Matches the file name, or with
 * `sameExtension` any file with the same extension and exact size (for renamed files;
 * callers confirm candidates by fingerprint).
 */
export async function findFile(name: string, roots: string[], opts: { size?: number; maxDepth?: number; sameExtension?: boolean } = {}): Promise<string[]> {
  const maxDepth = opts.maxDepth ?? 6;
  const found: string[] = [];
  const lower = name.toLowerCase();
  const ext = /\.[^.]+$/.exec(lower)?.[0] ?? '';
  const byExt = !!opts.sameExtension && opts.size !== undefined && !!ext;
  const seen = new Set<string>();
  let queue: { dir: string; depth: number }[] = roots.map((dir) => ({ dir, depth: 0 }));
  let visited = 0;
  while (queue.length && visited < 20000 && found.length < 20) {
    const next: typeof queue = [];
    for (const { dir, depth } of queue) {
      if (seen.has(dir)) continue;
      seen.add(dir);
      visited++;
      let entries: import('node:fs').Dirent[];
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        if (e.name.startsWith('.') || e.name === 'node_modules') continue;
        const full = join(dir, e.name);
        if (e.isDirectory()) {
          if (depth < maxDepth) next.push({ dir: full, depth: depth + 1 });
        } else if (byExt ? e.name.toLowerCase().endsWith(ext) : e.name.toLowerCase() === lower) {
          if (opts.size !== undefined) {
            try {
              const s = await fsp.stat(full);
              if (s.size !== opts.size) continue;
            } catch {
              continue;
            }
          }
          found.push(full);
        }
      }
    }
    queue = next;
  }
  return found;
}

export function registerFileIpc(): void {
  ipcMain.handle('fs:stat', async (_e, path: string): Promise<FileStat | null> => {
    try {
      const s = await fsp.stat(path);
      return { path, size: s.size, mtimeMs: s.mtimeMs, isFile: s.isFile(), isDirectory: s.isDirectory() };
    } catch {
      return null;
    }
  });
  ipcMain.handle('fs:readText', (_e, path: string) => fsp.readFile(path, 'utf8'));
  ipcMain.handle('fs:writeText', async (_e, path: string, text: string) => {
    await writeFileAtomic(path, text);
  });
  ipcMain.handle('fs:readBinary', async (_e, path: string) => new Uint8Array(await fsp.readFile(path)));
  ipcMain.handle('fs:writeBinary', async (_e, path: string, data: Uint8Array) => {
    await writeFileAtomic(path, data);
  });
  ipcMain.handle('fs:list', async (_e, dir: string): Promise<DirEntry[]> => {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    const out: DirEntry[] = [];
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const full = join(dir, e.name);
      try {
        const s = await fsp.stat(full);
        out.push({ name: e.name, path: full, isDirectory: s.isDirectory(), size: s.size, mtimeMs: s.mtimeMs });
      } catch {
        /* skip unreadable */
      }
    }
    return out;
  });
  ipcMain.handle('fs:mkdir', async (_e, path: string) => {
    await fsp.mkdir(path, { recursive: true });
  });
  ipcMain.handle('fs:remove', async (_e, path: string) => {
    await fsp.rm(path, { recursive: true, force: true });
  });
  ipcMain.handle('fs:fingerprint', (_e, path: string) => fingerprint(path));
  ipcMain.handle('fs:openWrite', async (_e, path: string) => {
    await fsp.mkdir(dirname(path), { recursive: true });
    const fh = await fsp.open(path, 'w');
    const id = nextHandle++;
    writers.set(id, fh);
    return id;
  });
  ipcMain.handle('fs:write', async (_e, handle: number, data: Uint8Array, position: number) => {
    const fh = writers.get(handle);
    if (!fh) throw new Error('Invalid write handle');
    await fh.write(data, 0, data.byteLength, position);
  });
  ipcMain.handle('fs:closeWrite', async (_e, handle: number) => {
    const fh = writers.get(handle);
    writers.delete(handle);
    if (fh) {
      await fh.sync().catch(() => undefined);
      await fh.close();
    }
  });
  ipcMain.handle('fs:rename', async (_e, from: string, to: string) => {
    await fsp.rm(to, { force: true });
    await fsp.rename(from, to);
  });
  ipcMain.handle('fs:cacheDir', (_e, kind: string) => {
    if (!/^[a-z]+$/.test(kind)) throw new Error('bad cache kind');
    return paths.cache(kind);
  });
  ipcMain.handle('fs:findFile', (_e, name: string, roots: string[], opts) => findFile(basename(name), roots, opts));

  ipcMain.handle('dialog:openFiles', async (e, opts) => {
    const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
    const props: Electron.OpenDialogOptions['properties'] = [opts.directory ? 'openDirectory' : 'openFile', 'createDirectory'];
    if (opts.multi) props.push('multiSelections');
    const res = await dialog.showOpenDialog(win!, { title: opts.title, filters: opts.filters, properties: props, defaultPath: opts.defaultPath });
    return res.canceled ? [] : res.filePaths;
  });
  ipcMain.handle('dialog:saveFile', async (e, opts) => {
    const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
    const res = await dialog.showSaveDialog(win!, { title: opts.title, defaultPath: opts.defaultPath, filters: opts.filters });
    return res.canceled ? null : (res.filePath ?? null);
  });
  ipcMain.handle('dialog:message', async (e, opts) => {
    const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
    const res = await dialog.showMessageBox(win!, {
      type: opts.type ?? 'info',
      message: opts.message,
      detail: opts.detail,
      buttons: opts.buttons ?? ['OK'],
      defaultId: opts.defaultId ?? 0,
      cancelId: opts.cancelId,
      noLink: true,
    });
    return res.response;
  });
}
