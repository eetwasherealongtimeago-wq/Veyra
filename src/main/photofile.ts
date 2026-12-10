/**
 * Photo documents (.veyraphoto): an uncompressed tar holding, in this order,
 *
 *   composite.png    the flattened picture, first so video projects and thumbnails read it in place
 *   document.json    the document (a Veyra project in photo mode)
 *   thumbnail.jpg    a small preview for the start screen
 *   rasters/<id>.<rev>.png   painted pixels and masks, one file per raster at its current revision
 *
 * PNG and JPEG are already compressed, so the tar stays uncompressed and any entry can be read by
 * offset. Writes go to a temp file that is fsynced and renamed over the old one, so a crash leaves
 * the previous version intact. No Electron imports, so it is unit-tested directly.
 */
import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import { join } from 'node:path';
import { readTarIndex, TarWriter, type TarEntry } from './tar';
import { renameOver, tempPathFor } from './atomic';

export const PHOTO_EXT = 'veyraphoto';
export const COMPOSITE = 'composite.png';
export const DOCUMENT = 'document.json';
export const THUMBNAIL = 'thumbnail.jpg';
export const RASTER_PREFIX = 'rasters/';
/** <raster id>.<revision>.png, ids and revisions as made by core/ids.ts */
export const RASTER_FILE = /^[\w-]{1,80}\.[\w-]{1,80}\.png$/;

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export interface PhotoFileParts {
  json: string;
  composite: Uint8Array;
  thumbnail: Uint8Array;
  /** Raster file names and where their bytes are now. */
  rasters: { name: string; path: string }[];
}

export async function writePhotoFile(path: string, parts: PhotoFileParts): Promise<{ bytes: number; jsonSha256: string }> {
  if (!isPng(parts.composite)) throw new Error('The flattened picture is not a PNG');
  const sizes: number[] = [];
  for (const r of parts.rasters) {
    if (!RASTER_FILE.test(r.name)) throw new Error(`Invalid raster name ${r.name}`);
    const st = await fsp.stat(r.path).catch(() => null);
    if (!st) throw new Error(`The pixels of a layer are missing (${r.name}). Undo the last change and save again`);
    sizes.push(st.size);
  }
  const tmp = tempPathFor(path);
  const fh = await fsp.open(tmp, 'w');
  let bytes = 0;
  try {
    const tar = new TarWriter(fh);
    await tar.addBuffer(COMPOSITE, Buffer.from(parts.composite));
    await tar.addBuffer(DOCUMENT, Buffer.from(parts.json, 'utf8'));
    await tar.addBuffer(THUMBNAIL, Buffer.from(parts.thumbnail));
    const signal = { cancelled: false };
    for (let i = 0; i < parts.rasters.length; i++) await tar.addFile(RASTER_PREFIX + parts.rasters[i].name, parts.rasters[i].path, sizes[i], () => {}, signal);
    await tar.end();
    await fh.sync();
    bytes = (await fh.stat()).size;
  } catch (e) {
    await fh.close();
    await fsp.rm(tmp, { force: true });
    throw e;
  }
  await fh.close();
  // Read back what is about to replace the old file before replacing it.
  const back = await readPhotoIndex(tmp).catch(() => null);
  const doc = back?.find((e) => e.name === DOCUMENT);
  if (!back || !doc || doc.size !== Buffer.byteLength(parts.json) || back.length !== 3 + parts.rasters.length) {
    await fsp.rm(tmp, { force: true });
    throw new Error('Save verification failed: the written file is incomplete');
  }
  await renameOver(tmp, path);
  return { bytes, jsonSha256: sha256(parts.json) };
}

export async function readPhotoIndex(path: string): Promise<TarEntry[]> {
  const fh = await fsp.open(path, 'r');
  try {
    return await readTarIndex(fh, (await fh.stat()).size, 'photo');
  } finally {
    await fh.close();
  }
}

async function readEntry(fh: fsp.FileHandle, e: TarEntry): Promise<Buffer> {
  const b = Buffer.alloc(e.size);
  let off = 0;
  while (off < e.size) {
    const { bytesRead } = await fh.read(b, off, e.size - off, e.offset + off);
    if (!bytesRead) throw new Error('The photo is incomplete (it may still be copying)');
    off += bytesRead;
  }
  return b;
}

/** The document JSON of a photo file. Throws if the file is not a Veyra photo or is damaged. */
export async function readPhotoDocument(path: string): Promise<string> {
  const fh = await fsp.open(path, 'r');
  try {
    const index = await readTarIndex(fh, (await fh.stat()).size, 'photo');
    const doc = index.find((e) => e.name === DOCUMENT);
    if (!doc) throw new Error('This file is not a Veyra photo');
    return (await readEntry(fh, doc)).toString('utf8');
  } finally {
    await fh.close();
  }
}

/**
 * Open a photo: its document, plus its rasters copied into `rasterDir` (where undo, recovery
 * and version history keep them) unless they're already there. Each raster must be a PNG.
 */
export async function readPhotoFile(path: string, rasterDir: (json: string) => Promise<string>): Promise<{ json: string; rasters: string[] }> {
  const fh = await fsp.open(path, 'r');
  try {
    const index = await readTarIndex(fh, (await fh.stat()).size, 'photo');
    const doc = index.find((e) => e.name === DOCUMENT);
    if (!doc) throw new Error('This file is not a Veyra photo');
    const json = (await readEntry(fh, doc)).toString('utf8');
    const dir = await rasterDir(json);
    const rasters: string[] = [];
    for (const e of index) {
      if (!e.name.startsWith(RASTER_PREFIX)) continue;
      const name = e.name.slice(RASTER_PREFIX.length);
      if (!RASTER_FILE.test(name)) continue;
      const dest = join(dir, name);
      const st = await fsp.stat(dest).catch(() => null);
      if (!st || st.size !== e.size) {
        const data = await readEntry(fh, e);
        if (!isPng(data)) throw new Error(`The photo is damaged (${name} is not a PNG)`);
        const tmp = tempPathFor(dest);
        await fsp.writeFile(tmp, data);
        await renameOver(tmp, dest);
      }
      rasters.push(name);
    }
    return { json, rasters };
  } finally {
    await fh.close();
  }
}

/** Where the flattened picture sits in the file, for serving it as an image by range. */
export async function compositeRange(path: string): Promise<{ offset: number; size: number }> {
  const fh = await fsp.open(path, 'r');
  try {
    const st = await fh.stat();
    // composite.png is written first; read only the headers up to it.
    const index = await readTarIndex(fh, st.size, 'photo');
    const e = index.find((x) => x.name === COMPOSITE);
    if (!e) throw new Error('This photo has no picture');
    return { offset: e.offset, size: e.size };
  } finally {
    await fh.close();
  }
}

/** Width and height from a PNG's header. */
export function pngSize(b: Uint8Array): { width: number; height: number } | null {
  if (!isPng(b) || b.length < 24) return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return { width: v.getUint32(16), height: v.getUint32(20) };
}

export function isPng(b: Uint8Array): boolean {
  return b.length >= 8 && PNG_SIG.equals(Buffer.from(b.buffer, b.byteOffset, 8));
}

export const sha256 = (s: string | Uint8Array) => createHash('sha256').update(s).digest('hex');
