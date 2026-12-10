/**
 * AI model files: download on request, verify, report and delete.
 *
 * Models live in <userData>/models (or VEYRA_MODELS_DIR), laid out as <repo>/<file> so the
 * renderer's AI worker reads them straight from disk through veyra-media://. Every file is
 * pinned in ai-models.json; a download resumes from its .part file, is checked against its
 * SHA-256 and only then renamed into place, so a model is either complete and verified or absent.
 */
import { app, BrowserWindow, ipcMain, net } from 'electron';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, promises as fsp } from 'node:fs';
import { dirname, join } from 'node:path';
import { AI_MODELS, AI_RUNTIME, type AiModelId, type AiModelState, type AiStatus } from '../../shared/ai';
import { ensure, paths } from '../paths';
import { log } from '../log';
import { extractFromTgz } from '../tgz';

export const modelsDir = () => ensure(process.env.VEYRA_MODELS_DIR || join(paths.userData, 'models'));
export const aiCacheDir = () => paths.cache('ai');
const runtimePath = () => join(modelsDir(), 'runtime', AI_RUNTIME.version, AI_RUNTIME.file);
const modelPath = (repo: string, file: string) => join(modelsDir(), repo, file);

type Key = AiModelId | 'runtime';
const active = new Map<Key, { ctl: AbortController; received: number; total: number }>();
const errors = new Map<Key, string>();

async function size(p: string): Promise<number> {
  try {
    return (await fsp.stat(p)).size;
  } catch {
    return 0;
  }
}

async function dirSize(dir: string): Promise<number> {
  let n = 0;
  try {
    for (const e of await fsp.readdir(dir, { withFileTypes: true })) n += e.isDirectory() ? await dirSize(join(dir, e.name)) : await size(join(dir, e.name));
  } catch {
    /* missing */
  }
  return n;
}

async function modelState(id: AiModelId): Promise<AiModelState> {
  const m = AI_MODELS.find((x) => x.id === id)!;
  let bytes = 0;
  let installed = true;
  for (const f of m.files) {
    const p = modelPath(m.repo, f.path);
    const s = await size(p);
    bytes += s || (await size(`${p}.part`));
    if (s !== f.size) installed = false;
  }
  const a = active.get(id);
  return { id, installed, bytes, downloading: a ? { received: a.received, total: a.total } : undefined, error: errors.get(id) };
}

async function runtimeState(): Promise<AiModelState> {
  const s = await size(runtimePath());
  const partial = s ? 0 : await size(join(dirname(runtimePath()), 'onnxruntime-web.tgz.part'));
  const a = active.get('runtime');
  return { id: 'runtime', installed: s === AI_RUNTIME.size, bytes: s + partial, downloading: a ? { received: a.received, total: a.total } : undefined, error: errors.get('runtime') };
}

export async function status(): Promise<AiStatus> {
  return { dir: modelsDir(), runtime: await runtimeState(), models: await Promise.all(AI_MODELS.map((m) => modelState(m.id))), cacheBytes: await dirSize(aiCacheDir()) };
}

let pending: ReturnType<typeof setTimeout> | null = null;
function broadcast(now = false) {
  const send = async () => {
    pending = null;
    const s = await status();
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('ai:status', s);
  };
  if (now) {
    if (pending) clearTimeout(pending);
    void send();
  } else if (!pending) pending = setTimeout(() => void send(), 250);
}

async function sha256Of(file: string): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(file, { highWaterMark: 1 << 20 })) h.update(chunk as Buffer);
  return h.digest('hex');
}

const UA = () => ({ 'user-agent': `Veyra/${app.getVersion()}` });

/** Stream `url` into `dest`, resuming a .part file when the server supports ranges. */
async function fetchFile(url: string, dest: string, expect: { size: number; sha256: string }, signal: AbortSignal, onBytes: (n: number) => void): Promise<void> {
  const part = `${dest}.part`;
  await fsp.mkdir(dirname(dest), { recursive: true });
  let have = await size(part);
  if (have > expect.size) {
    await fsp.rm(part, { force: true });
    have = 0;
  }
  if (have < expect.size) {
    const res = await net.fetch(url, { headers: { ...UA(), ...(have ? { range: `bytes=${have}-` } : {}) }, signal });
    if (res.status === 200 && have) have = 0; // no range support: start over
    else if (!res.ok) throw new Error(`the server answered ${res.status} for ${url}`);
    if (!res.body) throw new Error(`no data from ${url}`);
    const fh = await fsp.open(part, have ? 'a' : 'w');
    onBytes(have);
    try {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        await fh.write(value);
        have += value.length;
        onBytes(have);
      }
    } finally {
      await fh.close();
    }
  }
  if ((await size(part)) !== expect.size) throw new Error(`the download of ${url} stopped early; try again to resume it`);
  const got = await sha256Of(part);
  if (got !== expect.sha256) {
    await fsp.rm(part, { force: true });
    throw new Error(`${url} didn't match its checksum, so it was deleted; try again`);
  }
  await fsp.rename(part, dest);
}

async function downloadModel(id: AiModelId, signal: AbortSignal, progress: (received: number, total: number) => void) {
  const m = AI_MODELS.find((x) => x.id === id);
  if (!m) throw new Error(`unknown model ${id}`);
  let done = 0;
  for (const f of m.files) {
    const dest = modelPath(m.repo, f.path);
    if ((await size(dest)) === f.size) {
      done += f.size;
      continue;
    }
    const url = `https://huggingface.co/${m.repo}/resolve/${m.revision}/${f.path}`;
    await fetchFile(url, dest, f, signal, (n) => progress(done + n, m.size));
    done += f.size;
  }
}

async function downloadRuntime(signal: AbortSignal, progress: (received: number, total: number) => void) {
  const dest = runtimePath();
  await fsp.mkdir(dirname(dest), { recursive: true });
  // Unpackaged builds (development, tests) already have the file in node_modules.
  // VEYRA_AI_RUNTIME_FROM_NET=1 takes the packaged app's path instead, for testing it.
  const local = join(app.getAppPath(), 'node_modules/onnxruntime-web/dist', AI_RUNTIME.file);
  if (!app.isPackaged && !process.env.VEYRA_AI_RUNTIME_FROM_NET && existsSync(local) && (await sha256Of(local)) === AI_RUNTIME.sha256) {
    await fsp.copyFile(local, dest);
    return;
  }
  const tgz = join(dirname(dest), 'onnxruntime-web.tgz');
  const part = `${tgz}.part`;
  let have = await size(part);
  const res = await net.fetch(AI_RUNTIME.tarball, { headers: { ...UA(), ...(have ? { range: `bytes=${have}-` } : {}) }, signal });
  if (res.status === 200) have = 0;
  else if (!res.ok || !res.body) throw new Error(`the npm registry answered ${res.status}`);
  const fh = await fsp.open(part, have ? 'a' : 'w');
  try {
    const reader = res.body!.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      await fh.write(value);
      have += value.length;
      progress(have, AI_RUNTIME.downloadSize);
    }
  } finally {
    await fh.close();
  }
  const h = createHash('sha512');
  for await (const chunk of createReadStream(part)) h.update(chunk as Buffer);
  if (h.digest('base64') !== AI_RUNTIME.tarballSha512) {
    await fsp.rm(part, { force: true });
    throw new Error("the AI engine package didn't match its checksum, so it was deleted; try again");
  }
  const tmp = `${dest}.part`;
  await extractFromTgz(part, AI_RUNTIME.entry, tmp);
  if ((await sha256Of(tmp)) !== AI_RUNTIME.sha256) {
    await fsp.rm(tmp, { force: true });
    throw new Error("the AI engine file didn't match its checksum");
  }
  await fsp.rename(tmp, dest);
  await fsp.rm(part, { force: true });
}

/** Download a model (or the runtime). Resolves when it is installed and verified. */
export async function download(id: Key): Promise<AiModelState> {
  const running = active.get(id);
  if (running) {
    while (active.has(id)) await new Promise((r) => setTimeout(r, 200));
    return id === 'runtime' ? runtimeState() : modelState(id);
  }
  const ctl = new AbortController();
  const entry = { ctl, received: 0, total: id === 'runtime' ? AI_RUNTIME.downloadSize : AI_MODELS.find((m) => m.id === id)!.size };
  active.set(id, entry);
  errors.delete(id);
  broadcast(true);
  const progress = (received: number, total: number) => {
    entry.received = received;
    entry.total = total;
    broadcast();
  };
  try {
    if (id === 'runtime') await downloadRuntime(ctl.signal, progress);
    else {
      // Every model needs the engine; fetch it first so the model is usable when it finishes.
      // Cancelling the model also cancels the engine download it started.
      if (!(await runtimeState()).installed) {
        const stop = () => cancel('runtime');
        ctl.signal.addEventListener('abort', stop);
        const rt = await download('runtime');
        ctl.signal.removeEventListener('abort', stop);
        if (!rt.installed) throw new Error(ctl.signal.aborted ? 'Download cancelled' : `The AI engine didn't download: ${rt.error ?? 'unknown error'}`);
      }
      await downloadModel(id, ctl.signal, progress);
    }
    log('info', `AI ${id} installed`);
  } catch (e) {
    const msg = ctl.signal.aborted ? 'Download cancelled' : (e as Error).message;
    errors.set(id, msg);
    log('warn', `AI ${id} download failed: ${msg}`);
  } finally {
    active.delete(id);
    broadcast(true);
  }
  return id === 'runtime' ? runtimeState() : modelState(id);
}

export function cancel(id: Key) {
  active.get(id)?.ctl.abort();
}

export async function remove(id: Key) {
  cancel(id);
  errors.delete(id);
  if (id === 'runtime') await fsp.rm(join(modelsDir(), 'runtime'), { recursive: true, force: true });
  else {
    const m = AI_MODELS.find((x) => x.id === id)!;
    // Remove just this model's files; another model may share the repo folder.
    for (const f of m.files) {
      const p = modelPath(m.repo, f.path);
      await fsp.rm(p, { force: true });
      await fsp.rm(`${p}.part`, { force: true });
    }
    await pruneEmpty(join(modelsDir(), m.repo.split('/')[0]));
  }
  broadcast(true);
}

async function pruneEmpty(dir: string): Promise<boolean> {
  try {
    let empty = true;
    for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
      if (!(e.isDirectory() && (await pruneEmpty(join(dir, e.name))))) empty = false;
    }
    if (empty) await fsp.rmdir(dir);
    return empty;
  } catch {
    return false;
  }
}

export async function removeAll() {
  for (const id of active.keys()) cancel(id);
  await fsp.rm(modelsDir(), { recursive: true, force: true });
  errors.clear();
  broadcast(true);
}

export async function clearCache() {
  await fsp.rm(aiCacheDir(), { recursive: true, force: true });
  broadcast(true);
}

export function registerAiIpc(): void {
  ipcMain.handle('ai:status', () => status());
  ipcMain.handle('ai:download', (_e, id: Key) => download(id));
  ipcMain.handle('ai:cancel', (_e, id: Key) => cancel(id));
  ipcMain.handle('ai:remove', (_e, id: Key) => remove(id));
  ipcMain.handle('ai:removeAll', () => removeAll());
  ipcMain.handle('ai:clearCache', () => clearCache());
  ipcMain.handle('ai:paths', () => ({ models: modelsDir(), runtime: runtimePath(), cache: aiCacheDir() }));
}
