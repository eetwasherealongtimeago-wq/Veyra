/**
 * Self-updater fed by this project's GitHub releases.
 *
 *  check     list releases, pick the newest one for this channel and platform
 *  download  fetch the asset, verify it against the release's SHA256SUMS.txt;
 *            on macOS also unpack it, ad-hoc sign it and check the bundle version
 *  install   a small detached helper waits for Veyra to quit, swaps in the new
 *            version (keeping the old one for rollback), starts it, and restores
 *            the old version if the new one does not report healthy in time
 *  rollback  the same swap in reverse
 *
 * User data (projects, settings, history, caches) lives outside the app and is
 * never touched by any of this.
 */
import { app, BrowserWindow, ipcMain, net } from 'electron';
import { spawn, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, promises as fsp } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { ReleaseInfo, UpdateState } from '@shared/ipc';
import { compareVersions, parseVersion } from '@shared/semver';
import { paths } from '../paths';
import { writeFileAtomic, readJson } from '../atomic';
import { log } from '../log';
import { getSettings } from './settings';
import { MAC_HELPER, WIN_HELPER } from './update-helpers';

const execFileP = promisify(execFile);
const REPO = process.env.VEYRA_UPDATE_REPO || 'eetwasherealongtimeago-wq/Veyra';
const API = process.env.VEYRA_UPDATE_API || 'https://api.github.com';
/** platform-arch the update is for; overridable so the download path can be tested anywhere */
const TARGET = process.env.VEYRA_UPDATE_TARGET || `${process.platform}-${process.arch}`;
const HEALTH_TIMEOUT_S = 90;

interface Persisted {
  /** set just before handing over to the helper */
  pending?: { kind: 'update' | 'rollback'; from: string; to: string; at: number };
  /** what rollback would restore */
  rollback?: { version: string; path: string };
}

let state: UpdateState = { phase: 'idle', current: app.getVersion(), canRollback: false };
let staged: { version: string; path: string } | null = null;
let busy = false;

const stateFile = () => join(paths.updates, 'state.json');
const healthMarker = () => join(paths.updates, 'healthy');
const failedMarker = () => join(paths.updates, 'failed');
const helperLog = () => join(paths.logs, 'updater-helper.log');

async function persisted(): Promise<Persisted> {
  return readJson<Persisted>(stateFile(), {});
}
async function persist(p: Persisted) {
  await writeFileAtomic(stateFile(), JSON.stringify(p, null, 1));
}

function emit(patch: Partial<UpdateState>) {
  state = { ...state, ...patch };
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('updater:state', state);
  return state;
}

async function refreshRollback() {
  const p = await persisted();
  const ok = !!p.rollback && p.rollback.version !== app.getVersion() && (await fsp.access(p.rollback.path).then(() => true, () => false));
  emit({ canRollback: ok, rollbackVersion: ok ? p.rollback!.version : undefined });
}

// ─── Releases ────────────────────────────────────────────────────────────────

/** File name electron-builder gives the asset for a platform (see electron-builder.yml). */
export function assetName(target: string, version: string): string | null {
  const [platform, arch] = target.split('-');
  if (platform === 'darwin' && (arch === 'arm64' || arch === 'x64')) return `Veyra-${version}-mac-${arch}.zip`;
  if (platform === 'win32') return `Veyra-${version}-win-x64-setup.exe`; // also runs on Windows on Arm
  return null;
}

function unsupportedReason(): string | null {
  if (!assetName(TARGET, '0.0.0')) return 'Releases are built for Windows and macOS. On this system, update from source.';
  if (!app.isPackaged && !process.env.VEYRA_UPDATE_TARGET) return 'This copy runs from source. Update it with git instead.';
  return null;
}

interface GhRelease {
  tag_name: string;
  name: string | null;
  body: string | null;
  draft: boolean;
  prerelease: boolean;
  published_at: string;
  html_url: string;
  assets: { name: string; browser_download_url: string; size: number }[];
}

function toInfo(r: GhRelease): ReleaseInfo | null {
  const version = r.tag_name.replace(/^v/, '');
  if (!parseVersion(version) || r.draft) return null;
  const want = assetName(TARGET, version);
  const a = want ? r.assets.find((x) => x.name === want) : undefined;
  const sums = r.assets.find((x) => x.name === 'SHA256SUMS.txt');
  const reason = unsupportedReason() ?? (!a ? `This release has no download for ${TARGET.replace('darwin', 'macOS').replace('win32', 'Windows')}.` : !sums ? 'This release has no published checksums, so it cannot be verified.' : undefined);
  return {
    version,
    tag: r.tag_name,
    name: r.name || `Veyra ${version}`,
    notes: (r.body ?? '').trim(),
    publishedAt: r.published_at,
    prerelease: r.prerelease,
    htmlUrl: r.html_url,
    asset: a ? { name: a.name, url: a.browser_download_url, size: a.size } : null,
    checksumUrl: sums?.browser_download_url ?? null,
    compatible: !reason,
    incompatibleReason: reason,
  };
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await net.fetch(url, { headers: { accept: 'application/vnd.github+json', 'user-agent': `Veyra/${app.getVersion()}`, 'x-github-api-version': '2022-11-28' } });
  if (res.status === 403 || res.status === 429) throw new Error('GitHub is rate-limiting update checks from this network. Try again in an hour.');
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  return (await res.json()) as T;
}

export async function check(opts: { includePrerelease?: boolean } = {}): Promise<UpdateState> {
  if (busy) return state;
  const includePre = opts.includePrerelease ?? getSettings().updateChannel === 'beta';
  emit({ phase: 'checking', error: undefined });
  try {
    const list = await fetchJson<GhRelease[]>(`${API}/repos/${REPO}/releases?per_page=30`);
    const releases = list
      .map(toInfo)
      .filter((r): r is ReleaseInfo => !!r && (includePre || !r.prerelease))
      .sort((a, b) => compareVersions(b.version, a.version));
    const newest = releases[0];
    const newer = newest && compareVersions(newest.version, app.getVersion()) > 0;
    return emit({ phase: newer ? 'available' : 'up-to-date', latest: newest, releases, checkedAt: Date.now() });
  } catch (e) {
    return emit({ phase: 'error', error: `Couldn't check for updates: ${(e as Error).message}` });
  }
}

// ─── Download and verification ───────────────────────────────────────────────

async function downloadTo(url: string, file: string, onProgress?: (p: number) => void, expectSize?: number) {
  const res = await net.fetch(url, { headers: { 'user-agent': `Veyra/${app.getVersion()}` } });
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status})`);
  const total = Number(res.headers.get('content-length')) || expectSize || 0;
  await fsp.mkdir(dirname(file), { recursive: true });
  const fh = await fsp.open(file, 'w');
  let n = 0;
  let last = 0;
  try {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      await fh.write(value);
      n += value.length;
      if (onProgress && total && Date.now() - last > 150) {
        last = Date.now();
        onProgress(n / total);
      }
    }
  } finally {
    await fh.close();
  }
  if (expectSize && n !== expectSize) throw new Error('The download was incomplete');
}

async function sha256(file: string): Promise<string> {
  const h = createHash('sha256');
  const fh = await fsp.open(file, 'r');
  try {
    for await (const chunk of fh.createReadStream({ highWaterMark: 1 << 20 })) h.update(chunk as Buffer);
  } finally {
    await fh.close().catch(() => {});
  }
  return h.digest('hex');
}

async function expectedHash(checksumUrl: string, name: string): Promise<string> {
  const res = await net.fetch(checksumUrl, { headers: { 'user-agent': `Veyra/${app.getVersion()}` } });
  if (!res.ok) throw new Error(`Couldn't download the checksum list (${res.status})`);
  const text = await res.text();
  for (const line of text.split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line.trim());
    if (m && m[2] === name) return m[1].toLowerCase();
  }
  throw new Error(`The checksum list has no entry for ${name}`);
}

/** Download + verify one release's asset into dir. Returns the verified file. */
async function fetchVerified(r: ReleaseInfo, dir: string, onProgress?: (p: number) => void): Promise<string> {
  if (!r.asset || !r.checksumUrl) throw new Error(r.incompatibleReason ?? 'Nothing to download');
  const file = join(dir, r.asset.name);
  const partial = `${file}.partial`;
  await fsp.rm(dir, { recursive: true, force: true });
  await downloadTo(r.asset.url, partial, onProgress, r.asset.size || undefined);
  emit({ phase: 'verifying', progress: undefined });
  const [want, got] = await Promise.all([expectedHash(r.checksumUrl, r.asset.name), sha256(partial)]);
  if (want !== got) {
    await fsp.rm(dir, { recursive: true, force: true });
    throw new Error(`The download does not match its published checksum, so it was deleted and nothing was installed. (expected ${want.slice(0, 12)}…, got ${got.slice(0, 12)}…)`);
  }
  await fsp.rename(partial, file);
  return file;
}

/** macOS: unpack with ditto (keeps signatures and adds no quarantine), sign ad hoc, check it. */
async function prepareMacBundle(zip: string, version: string): Promise<string> {
  const out = join(dirname(zip), 'unpacked');
  await fsp.rm(out, { recursive: true, force: true });
  await execFileP('/usr/bin/ditto', ['-x', '-k', zip, out]);
  const appDir = (await fsp.readdir(out)).find((n) => n.endsWith('.app'));
  if (!appDir) throw new Error('The update archive does not contain an app');
  const bundle = join(out, appDir);
  await execFileP('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', bundle]);
  await execFileP('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle]);
  const { stdout } = await execFileP('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', join(bundle, 'Contents', 'Info.plist')]);
  if (stdout.trim() !== version) throw new Error(`The downloaded app reports version ${stdout.trim()}, not ${version}`);
  return bundle;
}

export async function download(tag?: string): Promise<UpdateState> {
  if (busy) return state;
  const r = (tag ? state.releases?.find((x) => x.tag === tag) : undefined) ?? state.latest;
  if (!r) return emit({ phase: 'error', error: 'Check for updates first' });
  if (!r.compatible) return emit({ phase: 'error', error: r.incompatibleReason });
  busy = true;
  emit({ phase: 'downloading', progress: 0, error: undefined, latest: r });
  try {
    const dir = join(paths.updates, 'staged');
    const file = await fetchVerified(r, dir, (p) => emit({ progress: p }));
    const path = TARGET.startsWith('darwin') && process.platform === 'darwin' ? await prepareMacBundle(file, r.version) : file;
    staged = { version: r.version, path };
    log('info', `update ${r.version} downloaded and verified: ${path}`);
    return emit({ phase: 'ready', progress: 1 });
  } catch (e) {
    log('warn', 'update download failed', e);
    return emit({ phase: 'error', error: (e as Error).message, progress: undefined });
  } finally {
    busy = false;
  }
}

// ─── Install, rollback, recovery ─────────────────────────────────────────────

function macBundlePath(): string {
  return resolve(app.getPath('exe'), '..', '..', '..');
}

async function writable(dir: string) {
  return fsp.access(dir, constants.W_OK).then(
    () => true,
    () => false,
  );
}

/** Hands over to the helper and quits. The renderer has already saved or confirmed. */
async function runHelper(kind: 'update' | 'rollback', incoming: string, version: string) {
  const p = await persisted();
  if (process.platform === 'darwin') {
    const bundle = macBundlePath();
    if (!bundle.endsWith('.app')) throw new Error('Veyra is not running from an app bundle');
    if (bundle.includes('/AppTranslocation/')) throw new Error('macOS is running Veyra from a temporary location. Move Veyra to your Applications folder (or reinstall with the install command), then try again.');
    if (!(await writable(dirname(bundle)))) throw new Error(`Veyra can't replace itself in ${dirname(bundle)}. Reinstall with the install command, which puts it in your own Applications folder.`);
    const keep = join(paths.updates, 'previous', basename(bundle));
    const script = join(paths.updates, 'veyra-update.sh');
    await fsp.writeFile(script, MAC_HELPER, { mode: 0o755 });
    p.pending = { kind, from: app.getVersion(), to: version, at: Date.now() };
    p.rollback = { version: app.getVersion(), path: keep };
    await persist(p);
    const out = await fsp.open(helperLog(), 'a');
    spawn('/bin/sh', [script, String(process.pid), bundle, incoming, keep, healthMarker(), failedMarker(), String(HEALTH_TIMEOUT_S)], { detached: true, stdio: ['ignore', out.fd, out.fd] }).unref();
    await out.close();
  } else if (process.platform === 'win32') {
    const script = join(paths.updates, 'veyra-update.ps1');
    await fsp.writeFile(script, WIN_HELPER, 'utf8');
    // Keep the installer of the version being replaced, so a failed update can be undone.
    let previous = '';
    if (kind === 'update') {
      const cur = state.releases?.find((r) => r.version === app.getVersion());
      if (cur?.compatible) {
        try {
          previous = await fetchVerified(cur, join(paths.updates, 'previous'));
        } catch (e) {
          log('warn', 'could not keep the current version for rollback', e);
        }
      }
    }
    p.pending = { kind, from: app.getVersion(), to: version, at: Date.now() };
    p.rollback = previous ? { version: app.getVersion(), path: previous } : kind === 'rollback' ? undefined : p.rollback;
    await persist(p);
    const out = await fsp.open(helperLog(), 'a');
    spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', script, '-AppPid', String(process.pid), '-Installer', incoming, '-Previous', previous, '-Exe', app.getPath('exe'), '-Marker', healthMarker(), '-Failed', failedMarker(), '-Timeout', String(HEALTH_TIMEOUT_S)], { detached: true, stdio: ['ignore', out.fd, out.fd], windowsHide: true }).unref();
    await out.close();
  } else {
    throw new Error('Installing updates is supported on Windows and macOS');
  }
  emit({ phase: 'installing' });
  log('info', `${kind}: handing over to the helper for ${version}`);
  setTimeout(() => app.exit(0), 300);
}

export async function install(): Promise<void> {
  if (!staged || state.phase !== 'ready') throw new Error('Download an update first');
  try {
    await runHelper('update', staged.path, staged.version);
  } catch (e) {
    emit({ phase: 'error', error: (e as Error).message });
    throw e;
  }
}

export async function rollback(): Promise<void> {
  const p = await persisted();
  if (!p.rollback) throw new Error('No earlier version is kept');
  await runHelper('rollback', p.rollback.path, p.rollback.version);
}

/** On launch: report how the last update went, and mark this version healthy once the window is up. */
export async function startupCheck(): Promise<void> {
  const p = await persisted();
  const failed = await fsp.readFile(failedMarker(), 'utf8').catch(() => null);
  if (p.pending) {
    const { from, to, kind } = p.pending;
    if (app.getVersion() === to && !failed) {
      emit({ notice: { kind: kind === 'rollback' ? 'rolledBack' : 'updated', version: to, from } });
    } else if (failed || app.getVersion() === from) {
      emit({ notice: { kind: 'failed', version: to, from }, phase: 'error', error: `The update to ${to} didn't start correctly, so Veyra ${app.getVersion()} was restored. Details are in the updater log.` });
    }
    delete p.pending;
    await persist(p);
  }
  await fsp.rm(failedMarker(), { force: true });
  await fsp.rm(join(paths.updates, 'staged'), { recursive: true, force: true }).catch(() => {});
  await refreshRollback();
}

/** Called when the renderer reports ready: the helper waits for this file. */
export async function markHealthy() {
  await fsp.writeFile(healthMarker(), `${app.getVersion()} ${new Date().toISOString()}\n`).catch(() => {});
}

export function registerUpdaterIpc(): void {
  ipcMain.handle('updater:state', () => state);
  ipcMain.handle('updater:check', (_e, o?: { includePrerelease?: boolean }) => check(o));
  ipcMain.handle('updater:download', (_e, tag?: string) => download(tag));
  ipcMain.handle('updater:install', () => install());
  ipcMain.handle('updater:rollback', () => rollback());
  void startupCheck().catch((e) => log('warn', 'updater startup', e));
  // Automatic check shortly after launch, if enabled and this build can update itself.
  setTimeout(() => {
    if (getSettings().checkUpdates !== false && !unsupportedReason() && !process.argv.includes('--self-test')) void check();
  }, 8000);
}
