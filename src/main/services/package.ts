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

// ─── Tar (ustar + PAX) ───────────────────────────────────────────────────────

const BLOCK = 512;
const MAX_OCTAL_SIZE = 8 ** 11 - 1;

function octal(n: number, width: number) {
  return `${n.toString(8).padStart(width - 1, '0')}\0`;
}

function tarHeader(name: string, size: number, type: '0' | 'x', mtime: number): Buffer {
  const b = Buffer.alloc(BLOCK);
  b.write(name, 0, 100, 'utf8');
  b.write(octal(0o644, 8), 100);
  b.write(octal(0, 8), 108);
  b.write(octal(0, 8), 116);
  b.write(octal(Math.min(size, MAX_OCTAL_SIZE), 12), 124);
  b.write(octal(Math.floor(mtime), 12), 136);
  b.fill(' ', 148, 156);
  b.write(type, 156);
  b.write('ustar\0', 257);
  b.write('00', 263);
  let sum = 0;
  for (const x of b) sum += x;
  b.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  return b;
}

function paxRecord(key: string, value: string): string {
  const body = ` ${key}=${value}\n`;
  const bl = Buffer.byteLength(body);
  let digits = String(bl).length;
  while (String(bl + digits).length !== digits) digits++;
  return `${bl + digits}${body}`;
}

const pad = (n: number) => (BLOCK - (n % BLOCK)) % BLOCK;

class TarWriter {
  private pos = 0;
  constructor(private fh: fsp.FileHandle) {}
  private async write(buf: Buffer) {
    let off = 0;
    while (off < buf.length) {
      const { bytesWritten } = await this.fh.write(buf, off, buf.length - off, this.pos);
      off += bytesWritten;
      this.pos += bytesWritten;
    }
  }
  private async header(name: string, size: number) {
    const now = Date.now() / 1000;
    const ascii = /^[\x20-\x7e]*$/.test(name) && Buffer.byteLength(name) <= 100;
    if (!ascii || size > MAX_OCTAL_SIZE) {
      let pax = paxRecord('path', name);
      if (size > MAX_OCTAL_SIZE) pax += paxRecord('size', String(size));
      const data = Buffer.from(pax, 'utf8');
      await this.write(tarHeader('PaxHeader', data.length, 'x', now));
      await this.write(Buffer.concat([data, Buffer.alloc(pad(data.length))]));
    }
    await this.write(tarHeader(ascii ? name : name.replace(/[^\x20-\x7e]/g, '_').slice(0, 100), size, '0', now));
  }
  async addBuffer(name: string, data: Buffer): Promise<string> {
    await this.header(name, data.length);
    await this.write(Buffer.concat([data, Buffer.alloc(pad(data.length))]));
    return createHash('sha256').update(data).digest('hex');
  }
  async addFile(name: string, path: string, size: number, onBytes: (n: number) => void, signal: { cancelled: boolean }): Promise<string> {
    await this.header(name, size);
    const h = createHash('sha256');
    let n = 0;
    for await (const chunk of createReadStream(path, { highWaterMark: 1 << 20 })) {
      if (signal.cancelled) throw new Error('Cancelled');
      const c = chunk as Buffer;
      n += c.length;
      if (n > size) throw new Error(`${basename(path)} changed while packaging`);
      h.update(c);
      await this.write(c);
      onBytes(c.length);
    }
    if (n !== size) throw new Error(`${basename(path)} changed while packaging`);
    await this.write(Buffer.alloc(pad(size)));
    return h.digest('hex');
  }
  async end() {
    await this.write(Buffer.alloc(BLOCK * 2));
  }
}

interface TarEntry {
  name: string;
  size: number;
  type: string;
  /** byte offset of the entry's data */
  offset: number;
}

function parseOctal(b: Buffer): number {
  if (b[0] & 0x80) {
    // GNU base-256
    let n = 0;
    for (let i = 1; i < b.length; i++) n = n * 256 + b[i];
    return n;
  }
  const s = b.toString('ascii').replace(/\0.*$/s, '').trim();
  return s ? parseInt(s, 8) : 0;
}

/** Lists a tar archive's entries without reading their data. */
async function readTarIndex(fh: fsp.FileHandle, fileSize: number): Promise<TarEntry[]> {
  const out: TarEntry[] = [];
  const hdr = Buffer.alloc(BLOCK);
  let pos = 0;
  let pax: Record<string, string> = {};
  while (pos + BLOCK <= fileSize) {
    await fh.read(hdr, 0, BLOCK, pos);
    if (hdr.every((x) => x === 0)) break;
    let sum = 0;
    for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : hdr[i];
    if (sum !== parseOctal(hdr.subarray(148, 156))) throw new Error('The package is damaged (bad header checksum)');
    const type = String.fromCharCode(hdr[156] || 48);
    let size = parseOctal(hdr.subarray(124, 136));
    let name = hdr.subarray(0, 100).toString('utf8').replace(/\0.*$/s, '');
    const prefix = hdr.subarray(345, 500).toString('utf8').replace(/\0.*$/s, '');
    if (prefix) name = `${prefix}/${name}`;
    const offset = pos + BLOCK;
    if (type === 'x') {
      if (size > 1 << 20) throw new Error('The package is damaged (oversized header)');
      const data = Buffer.alloc(size);
      await fh.read(data, 0, size, offset);
      pax = {};
      let i = 0;
      while (i < data.length) {
        const sp = data.indexOf(0x20, i);
        if (sp < 0) break;
        const len = parseInt(data.subarray(i, sp).toString('ascii'), 10);
        if (!len || i + len > data.length) break;
        const kv = data.subarray(sp + 1, i + len - 1).toString('utf8');
        const eq = kv.indexOf('=');
        if (eq > 0) pax[kv.slice(0, eq)] = kv.slice(eq + 1);
        i += len;
      }
      pos = offset + size + pad(size);
      continue;
    }
    if (type === 'g') {
      pos = offset + size + pad(size);
      continue;
    }
    if (pax.path) name = pax.path;
    if (pax.size) size = Number(pax.size);
    pax = {};
    if (offset + size > fileSize) throw new Error('The package is incomplete (it may still be copying)');
    out.push({ name, size, type, offset });
    pos = offset + size + pad(size);
  }
  return out;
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
