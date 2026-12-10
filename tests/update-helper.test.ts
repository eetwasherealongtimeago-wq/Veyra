import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAC_HELPER, WIN_HELPER } from '../src/main/services/update-helpers';
import { compareVersions } from '../src/shared/semver';

const hasSh = process.platform !== 'win32' && spawnSync('sh', ['-c', 'true']).status === 0;

/** A fake app bundle whose "version" file says which build it is. */
function bundle(path: string, version: string) {
  mkdirSync(join(path, 'Contents', 'MacOS'), { recursive: true });
  writeFileSync(join(path, 'version'), version);
}

function setup(healthy: boolean) {
  const d = mkdtempSync(join(tmpdir(), 'veyra-upd-'));
  const bin = join(d, 'bin');
  mkdirSync(bin);
  // `open` stands in for launching the app: a healthy build writes the health marker.
  writeFileSync(join(bin, 'open'), `#!/bin/sh\necho "$1" >> "${d}/opened"\n${healthy ? `[ "$(cat "$1/version")" = "2" ] && touch "${d}/healthy"` : ''}\nexit 0\n`);
  chmodSync(join(bin, 'open'), 0o755);
  writeFileSync(join(d, 'helper.sh'), MAC_HELPER);
  bundle(join(d, 'Applications', 'Veyra.app'), '1');
  bundle(join(d, 'staged', 'Veyra.app'), '2');
  return { d, bin };
}

function run(d: string, bin: string, incoming: string, timeout = 3): Promise<number> {
  const app = spawn('sleep', ['0.4']); // the "running Veyra" the helper waits for
  return new Promise((resolve) => {
    const p = spawn('sh', [join(d, 'helper.sh'), String(app.pid), join(d, 'Applications', 'Veyra.app'), incoming, join(d, 'previous', 'Veyra.app'), join(d, 'healthy'), join(d, 'failed'), String(timeout)], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, stdio: 'ignore' });
    p.on('exit', (code) => resolve(code ?? -1));
  });
}

const version = (p: string) => readFileSync(join(p, 'version'), 'utf8');

describe.skipIf(!hasSh)('macOS update helper', () => {
  it('swaps in the new version and keeps the old one', async () => {
    const { d, bin } = setup(true);
    expect(await run(d, bin, join(d, 'staged', 'Veyra.app'))).toBe(0);
    expect(version(join(d, 'Applications', 'Veyra.app'))).toBe('2');
    expect(version(join(d, 'previous', 'Veyra.app'))).toBe('1');
    expect(existsSync(join(d, 'staged', 'Veyra.app'))).toBe(false);
    expect(existsSync(join(d, 'failed'))).toBe(false);
  }, 15000);

  it('restores the old version when the new one does not start', async () => {
    const { d, bin } = setup(false);
    expect(await run(d, bin, join(d, 'staged', 'Veyra.app'), 2)).toBe(1);
    expect(version(join(d, 'Applications', 'Veyra.app'))).toBe('1');
    expect(readFileSync(join(d, 'failed'), 'utf8')).toContain('restored');
    expect(readFileSync(join(d, 'opened'), 'utf8').trim().split('\n')).toHaveLength(2); // new, then restored old
  }, 15000);

  it('switches back to the kept version (rollback)', async () => {
    const { d, bin } = setup(true);
    await run(d, bin, join(d, 'staged', 'Veyra.app'));
    // Now running 2 with 1 kept. Rolling back opens 1, which (in this fake) never writes the marker,
    // so pre-create it as the real app would on start.
    writeFileSync(join(bin, 'open'), `#!/bin/sh\ntouch "${d}/healthy"\nexit 0\n`);
    expect(await run(d, bin, join(d, 'previous', 'Veyra.app'))).toBe(0);
    expect(version(join(d, 'Applications', 'Veyra.app'))).toBe('1');
    expect(version(join(d, 'previous', 'Veyra.app'))).toBe('2');
  }, 20000);
});

/**
 * Windows helper, run for real by PowerShell (CI runs this file on Windows). Fake
 * installers "install" a version by writing it to installed.txt; the fake app writes
 * the health marker only when version 2 is installed and the build is healthy.
 */
function winSetup(healthy: boolean) {
  const d = mkdtempSync(join(tmpdir(), 'veyra-upd-'));
  const state = join(d, 'installed.txt');
  writeFileSync(state, '1');
  writeFileSync(join(d, 'new.cmd'), `@echo off\r\n> "${state}" echo 2\r\nexit /b 0\r\n`);
  writeFileSync(join(d, 'old.cmd'), `@echo off\r\n> "${state}" echo 1\r\nexit /b 0\r\n`);
  writeFileSync(join(d, 'broken.cmd'), `@echo off\r\nexit /b 3\r\n`);
  writeFileSync(join(d, 'app.cmd'), `@echo off\r\n>> "${join(d, 'opened')}" echo started\r\n${healthy ? `findstr /c:"2" "${state}" >nul && type nul > "${join(d, 'healthy')}"\r\n` : ''}exit /b 0\r\n`);
  writeFileSync(join(d, 'helper.ps1'), WIN_HELPER);
  return d;
}

function winRun(d: string, installer: string, timeout = 3): Promise<number> {
  const app = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 400)']);
  return new Promise((resolve) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(d, 'helper.ps1'), '-AppPid', String(app.pid), '-Installer', join(d, installer), '-Previous', join(d, 'old.cmd'), '-Exe', join(d, 'app.cmd'), '-Marker', join(d, 'healthy'), '-Failed', join(d, 'failed'), '-Timeout', String(timeout)], { stdio: 'ignore', windowsHide: true });
    p.on('exit', (code) => resolve(code ?? -1));
  });
}

const installed = (d: string) => readFileSync(join(d, 'installed.txt'), 'utf8').trim();
const opened = (d: string) => (existsSync(join(d, 'opened')) ? readFileSync(join(d, 'opened'), 'utf8').trim().split(/\r?\n/).length : 0);

describe.skipIf(process.platform !== 'win32')('Windows update helper', () => {
  it('installs the new version and starts it', async () => {
    const d = winSetup(true);
    expect(await winRun(d, 'new.cmd')).toBe(0);
    expect(installed(d)).toBe('2');
    expect(existsSync(join(d, 'failed'))).toBe(false);
    expect(opened(d)).toBe(1);
  }, 30000);

  it('reinstalls the previous version when the new one does not start', async () => {
    const d = winSetup(false);
    expect(await winRun(d, 'new.cmd', 2)).toBe(1);
    expect(installed(d)).toBe('1');
    expect(readFileSync(join(d, 'failed'), 'utf8')).toContain('restored');
    // The helper starts the restored version without waiting for it, so give it a moment.
    for (let i = 0; i < 50 && opened(d) < 2; i++) await new Promise((r) => setTimeout(r, 100));
    expect(opened(d)).toBe(2); // the new version, then the restored one
  }, 30000);

  it('reinstalls the previous version when the installer fails', async () => {
    const d = winSetup(true);
    expect(await winRun(d, 'broken.cmd')).toBe(1);
    expect(installed(d)).toBe('1');
    expect(readFileSync(join(d, 'failed'), 'utf8')).toContain('restored');
  }, 30000);
});

describe('version ordering', () => {
  it('orders releases and pre-releases', () => {
    const sorted = ['0.2.0', 'v1.0.0', '1.0.0-beta.2', '1.0.0-beta.10', '1.0.0-alpha', '0.10.1', 'junk'].sort(compareVersions);
    expect(sorted).toEqual(['junk', '0.2.0', '0.10.1', '1.0.0-alpha', '1.0.0-beta.2', '1.0.0-beta.10', 'v1.0.0']);
    expect(compareVersions('1.2.3', 'v1.2.3')).toBe(0);
  });
});
