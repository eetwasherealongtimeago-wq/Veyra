import { promises as fsp } from 'node:fs';
import { dirname, basename, join } from 'node:path';

/**
 * Crash-safe file write: write to a temp file in the same directory, fsync,
 * then rename over the destination. A power loss leaves either the old or the
 * new file intact, never a truncated one.
 */
export async function writeFileAtomic(path: string, data: string | Uint8Array): Promise<number> {
  const dir = dirname(path);
  await fsp.mkdir(dir, { recursive: true });
  const tmp = tempPathFor(path);
  const fh = await fsp.open(tmp, 'w');
  let bytes = 0;
  try {
    const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
    bytes = buf.byteLength;
    await fh.writeFile(buf);
    await fh.sync();
  } finally {
    await fh.close();
  }
  await renameOver(tmp, path);
  return bytes;
}

/** Rename a finished temp file over its destination, retrying briefly (Windows can hold files). */
export async function renameOver(tmp: string, path: string): Promise<void> {
  let lastErr: unknown = null;
  for (let i = 0; i < 6; i++) {
    try {
      await fsp.rename(tmp, path);
      return;
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 50 * (i + 1)));
    }
  }
  await fsp.rm(tmp, { force: true });
  throw lastErr;
}

/** A temp file next to `path` for an atomic write. */
export function tempPathFor(path: string): string {
  return join(dirname(path), `.${basename(path)}.${process.pid}.${Date.now()}.tmp`);
}

export async function readJson<T>(path: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await fsp.readFile(path, 'utf8')) as T;
  } catch {
    return fallback;
  }
}
