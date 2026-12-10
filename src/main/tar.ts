/**
 * POSIX tar (ustar + PAX for long or non-ASCII names), uncompressed so entries can be read in
 * place by offset. Used by project packages (.veyrapack) and photo documents (.veyraphoto).
 * No Electron imports, so it is unit-tested directly.
 */
import { createHash } from 'node:crypto';
import { createReadStream, promises as fsp } from 'node:fs';
import { basename } from 'node:path';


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

export class TarWriter {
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

export interface TarEntry {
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
export async function readTarIndex(fh: fsp.FileHandle, fileSize: number, what = 'package'): Promise<TarEntry[]> {
  const out: TarEntry[] = [];
  const hdr = Buffer.alloc(BLOCK);
  let pos = 0;
  let pax: Record<string, string> = {};
  while (pos + BLOCK <= fileSize) {
    await fh.read(hdr, 0, BLOCK, pos);
    if (hdr.every((x) => x === 0)) break;
    let sum = 0;
    for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : hdr[i];
    if (sum !== parseOctal(hdr.subarray(148, 156))) throw new Error(`The ${what} is damaged (bad header checksum)`);
    const type = String.fromCharCode(hdr[156] || 48);
    let size = parseOctal(hdr.subarray(124, 136));
    let name = hdr.subarray(0, 100).toString('utf8').replace(/\0.*$/s, '');
    const prefix = hdr.subarray(345, 500).toString('utf8').replace(/\0.*$/s, '');
    if (prefix) name = `${prefix}/${name}`;
    const offset = pos + BLOCK;
    if (type === 'x') {
      if (size > 1 << 20) throw new Error(`The ${what} is damaged (oversized header)`);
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
    if (offset + size > fileSize) throw new Error(`The ${what} is incomplete (it may still be copying)`);
    out.push({ name, size, type, offset });
    pos = offset + size + pad(size);
  }
  return out;
}
