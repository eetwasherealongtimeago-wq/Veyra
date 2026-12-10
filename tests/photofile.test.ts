import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, readdirSync, statSync, truncateSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compositeRange, isPng, pngSize, readPhotoDocument, readPhotoFile, readPhotoIndex, sha256, writePhotoFile } from '../src/main/photofile';

// A 1×1 PNG and a 2×3 PNG header (enough for pngSize).
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);

let dir: string;
let rasterSrc: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'veyra-photo-'));
  rasterSrc = join(dir, 'src');
  execFileSync('mkdir', ['-p', rasterSrc]);
});

function raster(name: string, data: Buffer = PNG) {
  const path = join(rasterSrc, name);
  writeFileSync(path, data);
  return { name, path };
}

const doc = (extra = '') => JSON.stringify({ id: 'p1', mode: 'photo', name: 'Test' + extra });

describe('photo files', () => {
  it('writes composite first, then document, thumbnail and rasters, and reads them back', async () => {
    const path = join(dir, 'a.veyraphoto');
    const json = doc();
    const r = await writePhotoFile(path, { json, composite: PNG, thumbnail: JPG, rasters: [raster('px_a.r_1.png'), raster('px_b.r_2.png')] });
    expect(r.jsonSha256).toBe(sha256(json));
    expect(r.bytes).toBe(statSync(path).size);
    const index = await readPhotoIndex(path);
    expect(index.map((e) => e.name)).toEqual(['composite.png', 'document.json', 'thumbnail.jpg', 'rasters/px_a.r_1.png', 'rasters/px_b.r_2.png']);
    // Standard tar tools read it too.
    expect(execFileSync('tar', ['tf', path], { encoding: 'utf8' }).trim().split('\n')).toEqual(index.map((e) => e.name));
    expect(await readPhotoDocument(path)).toBe(json);

    const { offset, size } = await compositeRange(path);
    const bytes = readFileSync(path).subarray(offset, offset + size);
    expect(bytes.equals(PNG)).toBe(true);

    const out = join(dir, 'rasters');
    let seen = '';
    const read = await readPhotoFile(path, async (j) => {
      seen = j;
      execFileSync('mkdir', ['-p', out]);
      return out;
    });
    expect(seen).toBe(json);
    expect(read.json).toBe(json);
    expect(read.rasters).toEqual(['px_a.r_1.png', 'px_b.r_2.png']);
    expect(readdirSync(out).sort()).toEqual(['px_a.r_1.png', 'px_b.r_2.png']);
    expect(readFileSync(join(out, 'px_a.r_1.png')).equals(PNG)).toBe(true);
  });

  it('leaves rasters already in place alone when reopening', async () => {
    const path = join(dir, 'a.veyraphoto');
    await writePhotoFile(path, { json: doc(), composite: PNG, thumbnail: JPG, rasters: [raster('px_a.r_1.png')] });
    const out = join(dir, 'rasters');
    execFileSync('mkdir', ['-p', out]);
    await readPhotoFile(path, async () => out);
    const before = statSync(join(out, 'px_a.r_1.png')).mtimeMs;
    await new Promise((r) => setTimeout(r, 20));
    await readPhotoFile(path, async () => out);
    expect(statSync(join(out, 'px_a.r_1.png')).mtimeMs).toBe(before);
  });

  it('replaces an existing file and leaves no temp files', async () => {
    const path = join(dir, 'a.veyraphoto');
    await writePhotoFile(path, { json: doc('1'), composite: PNG, thumbnail: JPG, rasters: [] });
    await writePhotoFile(path, { json: doc('2'), composite: PNG, thumbnail: JPG, rasters: [raster('px_a.r_1.png')] });
    expect(JSON.parse(await readPhotoDocument(path)).name).toBe('Test2');
    expect(readdirSync(dir).filter((f) => f !== 'src')).toEqual(['a.veyraphoto']);
  });

  it('refuses to write bad input and keeps the previous file', async () => {
    const path = join(dir, 'a.veyraphoto');
    await writePhotoFile(path, { json: doc('1'), composite: PNG, thumbnail: JPG, rasters: [] });
    await expect(writePhotoFile(path, { json: doc('2'), composite: JPG, thumbnail: JPG, rasters: [] })).rejects.toThrow(/not a PNG/);
    await expect(writePhotoFile(path, { json: doc('2'), composite: PNG, thumbnail: JPG, rasters: [{ name: '../evil.png', path: PNG.toString() }] })).rejects.toThrow(/Invalid raster name/);
    await expect(writePhotoFile(path, { json: doc('2'), composite: PNG, thumbnail: JPG, rasters: [{ name: 'px_a.r_1.png', path: join(dir, 'nope.png') }] })).rejects.toThrow(/missing/);
    expect(JSON.parse(await readPhotoDocument(path)).name).toBe('Test1');
    expect(readdirSync(dir).filter((f) => f !== 'src')).toEqual(['a.veyraphoto']);
  });

  it('rejects damaged and foreign files', async () => {
    const path = join(dir, 'a.veyraphoto');
    await writePhotoFile(path, { json: doc(), composite: PNG, thumbnail: JPG, rasters: [raster('px_a.r_1.png', Buffer.from('not a png at all'))] });
    const out = join(dir, 'rasters');
    execFileSync('mkdir', ['-p', out]);
    await expect(readPhotoFile(path, async () => out)).rejects.toThrow(/damaged/);
    expect(existsSync(join(out, 'px_a.r_1.png'))).toBe(false);

    const cut = join(dir, 'cut.veyraphoto');
    writeFileSync(cut, readFileSync(path));
    truncateSync(cut, 700);
    await expect(readPhotoDocument(cut)).rejects.toThrow(/photo/);

    const other = join(dir, 'other.veyraphoto');
    writeFileSync(other, 'hello');
    await expect(readPhotoDocument(other)).rejects.toThrow(/not a Veyra photo/);
    await expect(compositeRange(other)).rejects.toThrow(/no picture/);
  });

  it('reads PNG headers', () => {
    expect(isPng(PNG)).toBe(true);
    expect(isPng(JPG)).toBe(false);
    expect(pngSize(PNG)).toEqual({ width: 1, height: 1 });
    expect(pngSize(JPG)).toBeNull();
  });
});
