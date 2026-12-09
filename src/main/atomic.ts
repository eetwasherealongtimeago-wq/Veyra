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
  const tmp = join(dir, `.${basename(path)}.${process.pid}.${Date.now()}.tmp`);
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
  try {
    await fsp.rename(tmp, path);
  } catch (err) {
    // Windows can transiently fail rename when a sync client / AV holds the file. Retry briefly.
    let lastErr = err;
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setTimeout(r, 50 * (i + 1)));
      try {
        await fsp.rename(tmp, path);
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
      }
    }
    if (lastErr) {
      await fsp.rm(tmp, { force: true });
      throw lastErr;
    }
  }
  return bytes;
}

export async function readJson<T>(path: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await fsp.readFile(path, 'utf8')) as T;
  } catch {
    return fallback;
  }
}
