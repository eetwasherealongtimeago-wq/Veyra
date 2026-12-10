/**
 * Portable project packages (.veyrapack): a POSIX tar archive (ustar + PAX for long
 * or non-ASCII names) holding project.veyra, optional media/, and manifest.json written
 * last with a sha256 for every file. Unpacking verifies every byte before the project
 * is placed, so a damaged or half-copied package never opens as if it were complete.
 * No Electron imports, so it is unit-tested directly.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, promises as fsp } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { writeFileAtomic } from '../atomic';
import type { JobProgress } from '../../shared/ipc';
import { TarWriter, readTarIndex } from '../tar';

/** File-system-safe name: keeps letters from any script, strips separators and reserved characters. */
export function safeName(name: string, fallback = 'Project'): string {
  const s = name
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 80);
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s) || !s ? fallback : s;
}

/** Like safeName, but keeps the extension when a long name is shortened. */
export function safeFileName(name: string, fallback = 'file'): string {
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 && name.length - dot <= 12 ? name.slice(dot).replace(/[^\w.]/g, '') : '';
  const stem = safeName(ext ? name.slice(0, dot) : name, fallback).slice(0, 120 - ext.length);
  return `${stem}${ext}`;
}

export async function exists(p: string) {
  return fsp.access(p).then(
    () => true,
    () => false,
  );
}

/** "Name", "Name 2", "Name 3"… for the first path that doesn't exist. */
export async function uniquePath(dir: string, name: string, ext = ''): Promise<string> {
  for (let i = 1; ; i++) {
    const p = join(dir, `${name}${i > 1 ? ` ${i}` : ''}${ext}`);
    if (!(await exists(p))) return p;
  }
}

export async function sha256File(path: string): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path, { highWaterMark: 1 << 20 })) h.update(chunk as Buffer);
  return h.digest('hex');
}

// ─── Packages ────────────────────────────────────────────────────────────────

export interface PackageManifest {
  format: 'veyra-package';
  version: 1;
  app: string;
  createdAt: number;
  projectName: string;
  files: { path: string; bytes: number; sha256: string }[];
  media: { id: string; path: string; originalPath: string }[];
}

const MEDIA_RE = /^media\/[^/\\]+$/;

export interface PackOptions {
  projectJson: string;
  projectName: string;
  output: string;
  media: { id: string; path: string }[];
  includeMedia: boolean;
  jobId?: string;
}

export async function pack(o: PackOptions, env: { appVersion: string; progress?: (p: JobProgress) => void }, signal = { cancelled: false }): Promise<string> {
  const files: PackageManifest['files'] = [];
  const media: PackageManifest['media'] = [];
  const entries: { name: string; path: string; size: number }[] = [];
  if (o.includeMedia) {
    const byPath = new Map<string, string>();
    for (const m of o.media) {
      if (!m.path) continue;
      const known = byPath.get(m.path);
      if (known) {
        media.push({ id: m.id, path: known, originalPath: m.path });
        continue;
      }
      const st = await fsp.stat(m.path).catch(() => null);
      if (!st?.isFile()) continue; // offline media: the other device relinks it
      const name = `media/${m.id.replace(/[^\w-]/g, '').slice(0, 8)}-${safeFileName(basename(m.path), 'media')}`;
      byPath.set(m.path, name);
      entries.push({ name, path: m.path, size: st.size });
      media.push({ id: m.id, path: name, originalPath: m.path });
    }
  }
  const total = entries.reduce((a, e) => a + e.size, 0) + o.projectJson.length;
  let done = 0;
  let last = 0;
  const tick = (n: number) => {
    done += n;
    const now = Date.now();
    if (o.jobId && now - last > 200) {
      last = now;
      env.progress?.({ jobId: o.jobId, progress: total ? done / total : -1 });
    }
  };
  const partial = `${o.output}.partial`;
  await fsp.mkdir(dirname(o.output), { recursive: true });
  const fh = await fsp.open(partial, 'w');
  try {
    const tar = new TarWriter(fh);
    const pj = Buffer.from(o.projectJson, 'utf8');
    files.push({ path: 'project.veyra', bytes: pj.length, sha256: await tar.addBuffer('project.veyra', pj) });
    tick(pj.length);
    for (const e of entries) files.push({ path: e.name, bytes: e.size, sha256: await tar.addFile(e.name, e.path, e.size, tick, signal) });
    const manifest: PackageManifest = { format: 'veyra-package', version: 1, app: `Veyra ${env.appVersion}`, createdAt: Date.now(), projectName: o.projectName, files, media };
    await tar.addBuffer('manifest.json', Buffer.from(JSON.stringify(manifest, null, 1), 'utf8'));
    await tar.end();
    await fh.sync();
    await fh.close();
    await fsp.rm(o.output, { force: true });
    await fsp.rename(partial, o.output);
    return o.output;
  } catch (e) {
    await fh.close().catch(() => {});
    await fsp.rm(partial, { force: true });
    throw e;
  }
}

/** Reads and checks the manifest without extracting anything. */
export async function inspectPackage(packagePath: string): Promise<PackageManifest> {
  const fh = await fsp.open(packagePath, 'r');
  try {
    const st = await fh.stat();
    const entries = await readTarIndex(fh, st.size);
    const m = entries.find((e) => e.name === 'manifest.json');
    if (!m) throw new Error('The package is incomplete (no manifest). It may still be copying, or it was not made by Veyra.');
    if (m.size > 16 << 20) throw new Error('The package manifest is too large');
    const buf = Buffer.alloc(m.size);
    await fh.read(buf, 0, m.size, m.offset);
    const manifest = JSON.parse(buf.toString('utf8')) as PackageManifest;
    if (manifest.format !== 'veyra-package' || manifest.version !== 1 || !Array.isArray(manifest.files)) throw new Error('This file is not a Veyra package');
    return manifest;
  } finally {
    await fh.close();
  }
}

export async function unpack(o: { packagePath: string; destination: string; jobId?: string }, env: { progress?: (p: JobProgress) => void } = {}): Promise<{ projectPath: string }> {
  const fh = await fsp.open(o.packagePath, 'r');
  const staging = join(o.destination, `.veyra-unpack-${randomBytes(4).toString('hex')}`);
  try {
    const st = await fh.stat();
    const entries = await readTarIndex(fh, st.size);
    const mEntry = entries.find((e) => e.name === 'manifest.json');
    if (!mEntry) throw new Error('The package is incomplete (no manifest). It may still be copying, or it was not made by Veyra.');
    const mbuf = Buffer.alloc(mEntry.size);
    await fh.read(mbuf, 0, mEntry.size, mEntry.offset);
    const manifest = JSON.parse(mbuf.toString('utf8')) as PackageManifest;
    if (manifest.format !== 'veyra-package' || manifest.version !== 1) throw new Error('This file is not a Veyra package, or was made by a newer version');

    const expected = new Map(manifest.files.map((f) => [f.path, f]));
    for (const e of entries) {
      if (e.name === 'manifest.json') continue;
      if (e.type !== '0' && e.type !== '5') throw new Error('The package contains links or special files and was not opened');
      if (e.type === '5') continue;
      if (e.name !== 'project.veyra' && !MEDIA_RE.test(e.name)) throw new Error(`Unexpected file in package: ${e.name}`);
      if (e.name.split('/').some((s) => s === '..' || s === '.' || s.startsWith('.'))) throw new Error(`Unsafe file name in package: ${e.name}`);
      if (!expected.has(e.name)) throw new Error(`${e.name} is not listed in the package manifest`);
    }
    for (const f of manifest.files) if (!entries.some((e) => e.name === f.path)) throw new Error(`The package is missing ${f.path}`);

    await fsp.mkdir(join(staging, 'media'), { recursive: true });
    const total = manifest.files.reduce((a, f) => a + f.bytes, 0);
    let done = 0;
    let last = 0;
    const buf = Buffer.alloc(1 << 20);
    for (const e of entries) {
      const f = expected.get(e.name);
      if (!f) continue;
      if (f.bytes !== e.size) throw new Error(`${e.name} has the wrong size`);
      const out = await fsp.open(join(staging, ...e.name.split('/')), 'w');
      const h = createHash('sha256');
      try {
        let pos = 0;
        while (pos < e.size) {
          const n = Math.min(buf.length, e.size - pos);
          const { bytesRead } = await fh.read(buf, 0, n, e.offset + pos);
          if (!bytesRead) throw new Error('The package ended early');
          const chunk = buf.subarray(0, bytesRead);
          h.update(chunk);
          await out.write(chunk);
          pos += bytesRead;
          done += bytesRead;
          if (o.jobId && Date.now() - last > 200) {
            last = Date.now();
            env.progress?.({ jobId: o.jobId, progress: total ? done / total : -1 });
          }
        }
      } finally {
        await out.close();
      }
      if (h.digest('hex') !== f.sha256) throw new Error(`${e.name} is damaged (checksum mismatch)`);
    }

    // Place the project folder, then point included media at their new location.
    const folder = await uniquePath(o.destination, safeName(manifest.projectName));
    await fsp.rename(staging, folder);
    const text = await fsp.readFile(join(folder, 'project.veyra'), 'utf8');
    const file = JSON.parse(text) as { project?: { name?: string; media?: Record<string, { path: string; relPath?: string }> } };
    for (const m of manifest.media ?? []) {
      const item = file.project?.media?.[m.id];
      if (!item || !MEDIA_RE.test(m.path)) continue;
      item.path = join(folder, ...m.path.split('/'));
      item.relPath = m.path;
    }
    const projectPath = join(folder, `${safeName(manifest.projectName)}.veyra`);
    await writeFileAtomic(projectPath, JSON.stringify(file));
    await fsp.rm(join(folder, 'project.veyra'), { force: true });
    if (!manifest.media?.length) await fsp.rmdir(join(folder, 'media')).catch(() => {});
    return { projectPath };
  } catch (e) {
    await fsp.rm(staging, { recursive: true, force: true }).catch(() => {});
    throw e;
  } finally {
    await fh.close();
  }
}
