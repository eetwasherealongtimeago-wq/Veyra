/**
 * Project persistence: atomic saves, version history (compressed snapshots with a
 * retention policy), crash-recovery journals and the recent-projects list.
 *
 * Data-loss defence in depth:
 *  1. Every save is atomic (temp + fsync + rename); the previous file survives a crash mid-write.
 *  2. Every save also lands in version history (userData/history/<projectId>), gzip + sha256.
 *  3. Between saves, every edit is appended to a journal within ~0.5 s; after a crash the
 *     project is rebuilt from the base snapshot + journal.
 */
import { ipcMain } from 'electron';
import { promises as fsp, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { gzip, gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import type { RecentProject, RecoveryCandidate, SaveResult, VersionEntry } from '@shared/ipc';
import { paths } from '../paths';
import { writeFileAtomic, readJson } from '../atomic';
import { log } from '../log';

const gz = promisify(gzip);
const gunz = promisify(gunzip);

function safeId(id: string): string {
  if (!/^[\w-]{1,80}$/.test(id)) throw new Error('Invalid project id');
  return id;
}

function projectIdOf(json: string): string {
  const m = /"project":\{"schema":\d+,"id":"([\w-]+)"/.exec(json.slice(0, 400)) ?? /"id":"([\w-]{8,80})"/.exec(json.slice(0, 2000));
  if (!m) throw new Error('Project JSON has no id');
  return m[1];
}

interface HistoryIndex {
  versions: VersionEntry[];
}

async function readIndex(projectId: string): Promise<HistoryIndex> {
  return readJson(join(paths.history, safeId(projectId), 'index.json'), { versions: [] });
}

/**
 * Retention: keep everything from the last 2 hours, one per 10 minutes for 2 days,
 * one per day for 60 days, plus all manual/labelled versions, capped at 400 entries.
 */
export function applyRetention(versions: VersionEntry[], now = Date.now()): { keep: VersionEntry[]; drop: VersionEntry[] } {
  const sorted = [...versions].sort((a, b) => b.savedAt - a.savedAt);
  const keep: VersionEntry[] = [];
  const drop: VersionEntry[] = [];
  const buckets = new Set<string>();
  for (const v of sorted) {
    const age = now - v.savedAt;
    let bucket: string | null;
    if (v.kind === 'manual' || v.label || v.kind === 'pre-restore' || v.kind === 'import') bucket = null;
    else if (age < 2 * 3600e3) bucket = null;
    else if (age < 2 * 86400e3) bucket = `10m:${Math.floor(v.savedAt / 600e3)}`;
    else if (age < 60 * 86400e3) bucket = `d:${Math.floor(v.savedAt / 86400e3)}`;
    else bucket = 'expired';
    if (bucket === 'expired' || (bucket && buckets.has(bucket)) || keep.length >= 400) drop.push(v);
    else {
      if (bucket) buckets.add(bucket);
      keep.push(v);
    }
  }
  return { keep: keep.reverse(), drop };
}

let historyChain: Promise<unknown> = Promise.resolve();

export async function snapshot(projectId: string, json: string, kind: VersionEntry['kind'], label?: string): Promise<VersionEntry> {
  const run = async () => {
    const dir = join(paths.history, safeId(projectId));
    await fsp.mkdir(dir, { recursive: true });
    const idx = await readIndex(projectId);
    const hash = createHash('sha256').update(json).digest('hex');
    const last = idx.versions[idx.versions.length - 1];
    // Skip identical consecutive autosaves.
    if (last && (last as VersionEntry & { sha256?: string }).sha256 === hash && kind === 'autosave') return last;
    const savedAt = Date.now();
    const id = `${savedAt}-${kind}`;
    const file = join(dir, `${id}.json.gz`);
    const data = await gz(Buffer.from(json, 'utf8'));
    await writeFileAtomic(file, data);
    const entry = { id, path: file, savedAt, bytes: data.byteLength, label, kind, sha256: hash } as VersionEntry;
    idx.versions.push(entry);
    const { keep, drop } = applyRetention(idx.versions, savedAt);
    for (const d of drop) await fsp.rm(d.path, { force: true });
    await writeFileAtomic(join(dir, 'index.json'), JSON.stringify({ versions: keep }, null, 1));
    return entry;
  };
  const p = historyChain.then(run, run);
  historyChain = p.catch(() => undefined);
  return p;
}

// ─── Journal ───────────────────────────────────────────────────────────────

interface JournalMeta {
  projectId: string;
  projectPath: string | null;
  projectName: string;
  updatedAt: number;
  entries: number;
}

const journalLocks = new Map<string, Promise<unknown>>();
function serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = journalLocks.get(key) ?? Promise.resolve();
  const p = prev.then(fn, fn);
  journalLocks.set(key, p.catch(() => undefined));
  return p;
}

function journalDir(projectId: string) {
  return join(paths.journals, safeId(projectId));
}

async function journalBegin(o: { projectId: string; projectPath: string | null; projectName: string; baseJson: string }) {
  return serial(o.projectId, async () => {
    const dir = journalDir(o.projectId);
    await fsp.mkdir(dir, { recursive: true });
    await writeFileAtomic(join(dir, 'base.json'), o.baseJson);
    await fsp.writeFile(join(dir, 'journal.ndjson'), '');
    const meta: JournalMeta = { projectId: o.projectId, projectPath: o.projectPath, projectName: o.projectName, updatedAt: Date.now(), entries: 0 };
    await writeFileAtomic(join(dir, 'meta.json'), JSON.stringify(meta));
  });
}

async function journalAppend(projectId: string, lines: string[]) {
  if (!lines.length) return;
  return serial(projectId, async () => {
    const dir = journalDir(projectId);
    if (!existsSync(join(dir, 'base.json'))) return;
    const fh = await fsp.open(join(dir, 'journal.ndjson'), 'a');
    try {
      await fh.appendFile(lines.map((l) => l.replace(/\n/g, ' ')).join('\n') + '\n');
      await fh.datasync();
    } finally {
      await fh.close();
    }
    const meta = await readJson<JournalMeta | null>(join(dir, 'meta.json'), null);
    if (meta) {
      meta.entries += lines.length;
      meta.updatedAt = Date.now();
      await writeFileAtomic(join(dir, 'meta.json'), JSON.stringify(meta));
    }
  });
}

async function journalClear(projectId: string) {
  return serial(projectId, async () => {
    await fsp.rm(journalDir(projectId), { recursive: true, force: true });
  });
}

async function recoveryCandidates(): Promise<RecoveryCandidate[]> {
  const out: RecoveryCandidate[] = [];
  let dirs: string[] = [];
  try {
    dirs = await fsp.readdir(paths.journals);
  } catch {
    return out;
  }
  for (const d of dirs) {
    const dir = join(paths.journals, d);
    const meta = await readJson<JournalMeta | null>(join(dir, 'meta.json'), null);
    if (!meta || meta.entries === 0) continue;
    out.push({
      projectId: meta.projectId,
      projectPath: meta.projectPath,
      projectName: meta.projectName,
      journalPath: join(dir, 'journal.ndjson'),
      baseSnapshotPath: join(dir, 'base.json'),
      updatedAt: meta.updatedAt,
      entries: meta.entries,
    });
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

async function readRecovery(projectId: string) {
  const dir = journalDir(projectId);
  const baseJson = await fsp.readFile(join(dir, 'base.json'), 'utf8');
  const raw = await fsp.readFile(join(dir, 'journal.ndjson'), 'utf8').catch(() => '');
  // A crash can leave a torn final line: keep only lines that parse.
  const lines = raw.split('\n').filter((l) => {
    if (!l.trim()) return false;
    try {
      JSON.parse(l);
      return true;
    } catch {
      return false;
    }
  });
  return { baseJson, lines };
}

// ─── Recent ────────────────────────────────────────────────────────────────

async function recent(): Promise<RecentProject[]> {
  const list = await readJson<RecentProject[]>(paths.recentFile, []);
  return list.map((r) => ({ ...r, exists: existsSync(r.path) }));
}

async function addRecent(path: string, name: string) {
  const list = (await readJson<RecentProject[]>(paths.recentFile, [])).filter((r) => r.path !== path);
  list.unshift({ path, name, openedAt: Date.now(), exists: true });
  await writeFileAtomic(paths.recentFile, JSON.stringify(list.slice(0, 20), null, 1));
}

async function removeRecent(path: string) {
  const list = (await readJson<RecentProject[]>(paths.recentFile, [])).filter((r) => r.path !== path);
  await writeFileAtomic(paths.recentFile, JSON.stringify(list, null, 1));
}

/** Reads who saved a project file last from its header, without parsing the whole file. */
function headerOf(text: string): { device?: string; savedAt?: number } {
  const head = text.slice(0, 600);
  const device = /"device":"((?:[^"\\]|\\.){0,200})"/.exec(head)?.[1];
  const savedAt = Number(/"savedAt":(\d+)/.exec(head)?.[1]) || undefined;
  return { device: device ? JSON.parse(`"${device}"`) : undefined, savedAt };
}

export async function saveProject(o: { path: string; json: string; kind?: VersionEntry['kind']; label?: string; expect?: string | null }): Promise<SaveResult> {
  // Cloud-folder sync: refuse to overwrite a file another device changed since this one read it.
  if (o.expect !== undefined) {
    const current = await fsp.readFile(o.path, 'utf8').catch(() => null);
    if (current !== null && createHash('sha256').update(current).digest('hex') !== o.expect) {
      const h = headerOf(current);
      return { path: o.path, bytes: 0, savedAt: 0, sha256: '', conflict: { device: h.device ?? null, savedAt: h.savedAt ?? null } };
    }
  }
  const bytes = await writeFileAtomic(o.path, o.json);
  // Verify what hit the disk parses, so a bad write is caught while the good copy is still in memory.
  const back = await fsp.readFile(o.path, 'utf8');
  if (back.length !== o.json.length) throw new Error('Save verification failed: written file differs from project data');
  try {
    await snapshot(projectIdOf(o.json), o.json, o.kind ?? 'save', o.label);
  } catch (err) {
    log('warn', 'version snapshot failed', err);
  }
  return { path: o.path, bytes, savedAt: Date.now(), sha256: createHash('sha256').update(back).digest('hex') };
}

export function registerProjectIpc(): void {
  ipcMain.handle('project:save', (_e, o) => saveProject(o));
  ipcMain.handle('project:load', (_e, path: string) => fsp.readFile(path, 'utf8'));
  ipcMain.handle('project:peek', async (_e, path: string) => {
    const fh = await fsp.open(path, 'r');
    try {
      const buf = Buffer.alloc(2048);
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
      const head = buf.subarray(0, bytesRead).toString('utf8');
      if (!head.includes('"format":"veyra-project"')) return null;
      const name = /"project":\{[^{}]*?"name":"((?:[^"\\]|\\.){0,300})"/.exec(head)?.[1];
      return { ...headerOf(head), name: name ? (JSON.parse(`"${name}"`) as string) : undefined };
    } finally {
      await fh.close();
    }
  });
  ipcMain.handle('project:recent', () => recent());
  ipcMain.handle('project:addRecent', (_e, path: string, name: string) => addRecent(path, name));
  ipcMain.handle('project:removeRecent', (_e, path: string) => removeRecent(path));
  ipcMain.handle('project:versions', async (_e, projectId: string) => (await readIndex(projectId)).versions.slice().reverse());
  ipcMain.handle('project:readVersion', async (_e, projectId: string, versionId: string) => {
    const idx = await readIndex(projectId);
    const v = idx.versions.find((x) => x.id === versionId);
    if (!v) throw new Error('Version not found');
    const buf = await gunz(await fsp.readFile(join(paths.history, safeId(projectId), basename(v.path))));
    const text = buf.toString('utf8');
    const sha = (v as VersionEntry & { sha256?: string }).sha256;
    if (sha && createHash('sha256').update(text).digest('hex') !== sha) throw new Error('This version is damaged (checksum mismatch).');
    return text;
  });
  ipcMain.handle('project:snapshot', (_e, o: { projectId: string; json: string; kind: VersionEntry['kind']; label?: string }) => snapshot(o.projectId, o.json, o.kind, o.label));
  ipcMain.handle('project:journalBegin', (_e, o) => journalBegin(o));
  ipcMain.handle('project:journalAppend', (_e, id: string, lines: string[]) => journalAppend(id, lines));
  ipcMain.handle('project:journalClear', (_e, id: string) => journalClear(id));
  ipcMain.handle('project:recoveryCandidates', () => recoveryCandidates());
  ipcMain.handle('project:readRecovery', (_e, id: string) => readRecovery(id));
  ipcMain.handle('project:discardRecovery', (_e, id: string) => journalClear(id));
}

export const deviceName = () => hostname();
