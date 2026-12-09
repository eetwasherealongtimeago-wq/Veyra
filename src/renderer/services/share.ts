/** Portable project packages (.veyrapack) and other ways to move a project between devices. */
import type { LanPeer } from '@shared/ipc';
import { serializeProject } from '@core/serialize';
import { store } from '../state/project';
import { editor, toast, upsertJob, removeJob } from '../state/editor';
import { baseName, dirName } from './media';
import { openProject, thisDevice } from './session';

export function fmtBytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(n < 100 * 1024 ** 2 ? 1 : 0)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

/** Mirror main-process progress for `jobId` into the jobs indicator. */
function trackProgress(jobId: string): () => void {
  return window.veyra.media.onJobProgress((p) => {
    if (p.jobId === jobId && !p.done) upsertJob({ id: jobId, progress: p.progress });
  });
}

const safe = (s: string) => s.replace(/[\\/:*?"<>|]/g, '_').trim() || 'Project';

function packOptions(includeMedia: boolean, output: string, jobId: string) {
  const p = store.state;
  return { projectJson: serializeProject(p, 'Veyra', thisDevice()), projectName: p.name, output, media: Object.values(p.media).map((m) => ({ id: m.id, path: m.path })), includeMedia, jobId };
}

export async function exportPackage(includeMedia: boolean): Promise<string | null> {
  const p = store.state;
  const picked = await window.veyra.dialog.saveFile({ title: 'Export project package', defaultPath: `${safe(p.name)}.veyrapack`, filters: [{ name: 'Veyra package', extensions: ['veyrapack'] }] });
  if (!picked) return null;
  const output = picked.endsWith('.veyrapack') ? picked : `${picked}.veyrapack`;
  const job = `pack-${Date.now()}`;
  upsertJob({ id: job, label: `Packaging ${p.name}`, progress: includeMedia ? 0 : -1 });
  const off = trackProgress(job);
  try {
    const out = await window.veyra.share.pack(packOptions(includeMedia, output, job));
    const st = await window.veyra.fs.stat(out);
    toast(`Package saved: ${baseName(out)}${st ? ` (${fmtBytes(st.size)})` : ''}`, 'ok', { label: 'Show in folder', run: () => void window.veyra.app.showItemInFolder(out) });
    return out;
  } catch (e) {
    toast(`Packaging failed: ${(e as Error).message}`, 'error');
    return null;
  } finally {
    off();
    removeJob(job);
  }
}

export async function importPackage(packagePath: string) {
  const dest = await window.veyra.dialog.openFiles({ title: 'Choose a folder to unpack the project into', directory: true, defaultPath: dirName(editor().projectPath ?? packagePath) });
  if (!dest[0]) return;
  const job = `unpack-${Date.now()}`;
  upsertJob({ id: job, label: `Unpacking ${baseName(packagePath)}`, progress: 0 });
  const off = trackProgress(job);
  try {
    const { projectPath } = await window.veyra.share.unpack({ packagePath, destination: dest[0], jobId: job });
    off();
    removeJob(job);
    await openProject(projectPath);
  } catch (e) {
    off();
    removeJob(job);
    toast(`Couldn't unpack ${baseName(packagePath)}: ${(e as Error).message}`, 'error');
  }
}

let sending = false;
export const isSending = () => sending;

/** Package the open project and send it to Veyra on another computer on this network. */
export async function sendToPeer(peer: LanPeer, includeMedia: boolean): Promise<boolean> {
  if (sending) {
    toast('Another transfer is still in progress', 'warn');
    return false;
  }
  sending = true;
  const p = store.state;
  const dir = await window.veyra.fs.cacheDir('temp');
  const out = `${dir}/${safe(p.name)}.veyrapack`;
  const job = `send-${Date.now()}`;
  upsertJob({ id: job, label: `Packaging for ${peer.name}`, progress: includeMedia ? 0 : -1 });
  const offPack = trackProgress(job);
  const offLan = window.veyra.share.onLanEvent((e) => {
    if (e.type === 'progress' && !incoming.has(e.offerId)) upsertJob({ id: job, label: `Sending to ${peer.name}`, progress: e.progress });
  });
  try {
    await window.veyra.share.pack(packOptions(includeMedia, out, job));
    offPack();
    upsertJob({ id: job, label: `Waiting for ${peer.name} to accept`, progress: -1 });
    await window.veyra.share.lanSend(peer.id, out);
    toast(`Sent “${p.name}” to ${peer.name}`, 'ok');
    return true;
  } catch (e) {
    const msg = (e as Error).message;
    if (msg === 'Declined') toast(`${peer.name} declined “${p.name}”`, 'info');
    else toast(`Couldn't send to ${peer.name}: ${msg}`, 'error');
    return false;
  } finally {
    offPack();
    offLan();
    removeJob(job);
    sending = false;
    void window.veyra.fs.remove(out).catch(() => {});
  }
}

/** Offer ids this device is receiving (to tell incoming progress from outgoing). */
export const incoming = new Set<string>();
