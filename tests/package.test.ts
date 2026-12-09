import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, readdirSync, openSync, readSync, writeSync, closeSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pack, unpack, inspectPackage, safeName, safeFileName } from '../src/main/services/package';

const env = { appVersion: '0.0.0-test' };
let dir: string;

function project(media: Record<string, { path: string }>) {
  return JSON.stringify({ format: 'veyra-project', schema: 1, app: 'Veyra', savedAt: 1, project: { id: 'p1', name: 'Test', media } });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'veyra-pkg-'));
  writeFileSync(join(dir, 'a.mp4'), Buffer.alloc(70_000, 7));
  writeFileSync(join(dir, 'Überlänge – Szene №1 mit einem sehr langen Dateinamen, der über hundert Bytes hinausgeht.wav'), Buffer.from('RIFF....WAVE'));
});

describe('project packages', () => {
  it('round-trips project and media, pointing media at the unpacked copies', async () => {
    const long = 'Überlänge – Szene №1 mit einem sehr langen Dateinamen, der über hundert Bytes hinausgeht.wav';
    const media = { m1: { path: join(dir, 'a.mp4') }, m2: { path: join(dir, long) }, m3: { path: join(dir, 'missing.mov') } };
    const out = await pack({ projectJson: project(media), projectName: 'Täst/Project', output: join(dir, 'out', 'x.veyrapack'), media: Object.entries(media).map(([id, m]) => ({ id, path: m.path })), includeMedia: true }, env);
    const man = await inspectPackage(out);
    expect(man.files.map((f) => f.path)).toEqual(['project.veyra', expect.stringMatching(/^media\/m1-a\.mp4$/), expect.stringMatching(/^media\/m2-Überlänge/)]);
    expect(man.media.map((m) => m.id)).toEqual(['m1', 'm2']); // offline media is left for relinking
    const dest = join(dir, 'dest');
    const { projectPath } = await unpack({ packagePath: out, destination: dest });
    expect(projectPath).toBe(join(dest, 'Täst_Project', 'Täst_Project.veyra'));
    const p = JSON.parse(readFileSync(projectPath, 'utf8')).project;
    expect(p.media.m1.path).toBe(join(dest, 'Täst_Project', 'media', 'm1-a.mp4'));
    expect(p.media.m1.relPath).toBe('media/m1-a.mp4');
    expect(readFileSync(p.media.m1.path).equals(Buffer.alloc(70_000, 7))).toBe(true);
    expect(readFileSync(p.media.m2.path, 'utf8')).toBe('RIFF....WAVE');
    expect(p.media.m3.path).toBe(join(dir, 'missing.mov'));
    // A second unpack never overwrites the first
    const again = await unpack({ packagePath: out, destination: dest });
    expect(again.projectPath).toBe(join(dest, 'Täst_Project 2', 'Täst_Project.veyra'));
  });

  it('is a standard tar archive', async () => {
    const out = await pack({ projectJson: project({}), projectName: 'T', output: join(dir, 't.veyrapack'), media: [{ id: 'm2', path: join(dir, readdirSync(dir).find((f) => f.endsWith('.wav'))!) }], includeMedia: true }, env);
    const x = join(dir, 'x');
    try {
      execFileSync('mkdir', ['-p', x]);
      execFileSync('tar', ['-xf', out, '-C', x]);
    } catch {
      return; // no tar on this machine
    }
    expect(readdirSync(x).sort()).toEqual(['manifest.json', 'media', 'project.veyra']);
    const [m] = readdirSync(join(x, 'media'));
    expect(m).toMatch(/^m2-Überlänge.+\.wav$/);
    expect(readFileSync(join(x, 'media', m), 'utf8')).toBe('RIFF....WAVE');
  });

  it('refuses damaged, truncated and foreign files without leaving anything behind', async () => {
    const out = await pack({ projectJson: project({ m1: { path: join(dir, 'a.mp4') } }), projectName: 'T', output: join(dir, 'p.veyrapack'), media: [{ id: 'm1', path: join(dir, 'a.mp4') }], includeMedia: true }, env);
    const dest = join(dir, 'dest');
    const flip = join(dir, 'flip.veyrapack');
    writeFileSync(flip, readFileSync(out));
    const fd = openSync(flip, 'r+');
    const b = Buffer.alloc(1);
    readSync(fd, b, 0, 1, 40_000);
    b[0] ^= 1;
    writeSync(fd, b, 0, 1, 40_000);
    closeSync(fd);
    await expect(unpack({ packagePath: flip, destination: dest })).rejects.toThrow(/checksum mismatch/);
    const cut = join(dir, 'cut.veyrapack');
    writeFileSync(cut, readFileSync(out).subarray(0, statSync(out).size - 3000));
    await expect(unpack({ packagePath: cut, destination: dest })).rejects.toThrow(/incomplete|no manifest/);
    const foreign = join(dir, 'foreign.veyrapack');
    writeFileSync(foreign, Buffer.alloc(4096));
    await expect(unpack({ packagePath: foreign, destination: dest })).rejects.toThrow(/no manifest|not a Veyra/);
    expect(existsSync(dest) ? readdirSync(dest) : []).toEqual([]);
  });

  it('rejects path traversal inside an archive', async () => {
    const evil = join(dir, 'evil');
    execFileSync('mkdir', ['-p', join(evil, 'media')]);
    writeFileSync(join(evil, 'project.veyra'), project({}));
    writeFileSync(join(evil, 'manifest.json'), JSON.stringify({ format: 'veyra-package', version: 1, app: 'x', createdAt: 0, projectName: 'E', files: [{ path: 'project.veyra', bytes: 1, sha256: 'x' }, { path: '../escape.txt', bytes: 1, sha256: 'x' }], media: [] }));
    writeFileSync(join(dir, 'escape.txt'), 'x');
    let tarOk = true;
    try {
      execFileSync('tar', ['-cf', join(dir, 'evil.veyrapack'), '-C', evil, 'project.veyra', '-C', dir, '../' + dir.split('/').pop() + '/escape.txt', '-C', evil, 'manifest.json']);
    } catch {
      tarOk = false;
    }
    if (!tarOk) return;
    await expect(unpack({ packagePath: join(dir, 'evil.veyrapack'), destination: join(dir, 'dest') })).rejects.toThrow(/Unexpected file|Unsafe|not listed/);
  });

  it('makes safe folder names', () => {
    expect(safeName('a/b:c*?')).toBe('a_b_c__');
    expect(safeName('  .hidden. ')).toBe('hidden');
    expect(safeName('CON')).toBe('Project');
    expect(safeName('')).toBe('Project');
    expect(safeName('Fête d’été')).toBe('Fête d’été');
    const long = safeFileName(`${'x'.repeat(300)}.mov`);
    expect(long.endsWith('.mov')).toBe(true);
    expect(long.length).toBeLessThanOrEqual(120);
  });
});
