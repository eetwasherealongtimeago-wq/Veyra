import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { AI_MODELS, AI_RUNTIME, FEATURE_LABEL, aiModel } from '../src/shared/ai';
import { modelsFor } from '../src/engine/ai/protocol';
import { extractFromTgz } from '../src/main/tgz';

describe('model catalog', () => {
  it('pins every file to a revision, size and checksum', () => {
    expect(AI_MODELS.length).toBeGreaterThanOrEqual(10);
    for (const m of AI_MODELS) {
      expect(m.revision, m.id).toMatch(/^[0-9a-f]{40}$/);
      expect(m.repo, m.id).toMatch(/^[\w.-]+\/[\w.-]+$/);
      expect(m.files.length, m.id).toBeGreaterThan(0);
      for (const f of m.files) {
        expect(f.sha256, `${m.id} ${f.path}`).toMatch(/^[0-9a-f]{64}$/);
        expect(f.size, `${m.id} ${f.path}`).toBeGreaterThan(0);
        expect(f.path, `${m.id} ${f.path}`).not.toMatch(/\.\.|^\//);
      }
      expect(m.size).toBe(m.files.reduce((a, f) => a + f.size, 0));
      expect(m.name && m.summary && m.license, m.id).toBeTruthy();
      for (const feat of m.features) expect(FEATURE_LABEL[feat]).toBeTruthy();
    }
  });

  it('keeps the default downloads small', () => {
    // The models features use by default; heavier ones are opt-in.
    const light = AI_MODELS.filter((m) => m.tier === 'light');
    for (const m of light) expect(m.size, m.id).toBeLessThan(100e6);
    expect(AI_RUNTIME.downloadSize).toBeLessThan(40e6);
  });

  it('names the models each job needs', () => {
    expect(modelsFor({ task: 'upscale', image: { data: new Uint8ClampedArray(4), width: 1, height: 1 }, scale: 4 })).toEqual(['realesrgan-x4']);
    expect(modelsFor({ task: 'samMask', key: 'x', points: [] })).toEqual(['slimsam']);
    expect(modelsFor({ task: 'inpaint', model: 'lama', image: { data: new Uint8ClampedArray(4), width: 1, height: 1 }, mask: { data: new Uint8Array(1), width: 1, height: 1 } })).toEqual(['lama']);
    for (const id of ['slimsam', 'realesrgan-x4', 'lama'] as const) expect(aiModel(id)).toBeTruthy();
  });
});

/** A minimal ustar writer for the test. */
function tar(entries: { name: string; data: Buffer; dir?: boolean }[]): Buffer {
  const blocks: Buffer[] = [];
  for (const e of entries) {
    const h = Buffer.alloc(512);
    let name = e.name;
    let prefix = '';
    if (name.length > 100) {
      const cut = name.lastIndexOf('/', 154);
      prefix = name.slice(0, cut);
      name = name.slice(cut + 1);
    }
    h.write(name, 0, 'utf8');
    h.write('0000644\0', 100);
    h.write('0000000\0', 108);
    h.write('0000000\0', 116);
    h.write(`${e.data.length.toString(8).padStart(11, '0')}\0`, 124);
    h.write('00000000000\0', 136);
    h.write('        ', 148);
    h.write(e.dir ? '5' : '0', 156);
    h.write('ustar\0', 257);
    h.write('00', 263);
    h.write(prefix, 345, 'utf8');
    let sum = 0;
    for (const b of h) sum += b;
    h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
    blocks.push(h, e.data, Buffer.alloc((512 - (e.data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

describe('extractFromTgz', () => {
  const dir = mkdtempSync(join(tmpdir(), 'veyra-tgz-'));
  const big = Buffer.alloc(300_000);
  for (let i = 0; i < big.length; i++) big[i] = (i * 31) & 255;
  const long = `package/${'deep/'.repeat(22)}engine.wasm`;
  const tgz = join(dir, 'pkg.tgz');
  writeFileSync(
    tgz,
    gzipSync(
      tar([
        { name: 'package/', data: Buffer.alloc(0), dir: true },
        { name: 'package/README.md', data: Buffer.from('hello'.repeat(300)) },
        { name: 'package/dist/a.wasm', data: big },
        { name: long, data: Buffer.from('long name') },
        { name: 'package/empty.txt', data: Buffer.alloc(0) },
      ]),
    ),
  );

  it('copies the requested file byte for byte, past other entries', async () => {
    await extractFromTgz(tgz, 'package/dist/a.wasm', join(dir, 'a.wasm'));
    expect(readFileSync(join(dir, 'a.wasm')).equals(big)).toBe(true);
  });

  it('reads names stored with a ustar prefix, and empty files', async () => {
    expect(long.length).toBeGreaterThan(100);
    await extractFromTgz(tgz, long, join(dir, 'long'));
    expect(readFileSync(join(dir, 'long'), 'utf8')).toBe('long name');
    await extractFromTgz(tgz, 'package/empty.txt', join(dir, 'empty'));
    expect(readFileSync(join(dir, 'empty')).length).toBe(0);
  });

  it('fails clearly when the file is missing', async () => {
    await expect(extractFromTgz(tgz, 'package/nope', join(dir, 'x'))).rejects.toThrow('package/nope is missing from the package');
  });
});
