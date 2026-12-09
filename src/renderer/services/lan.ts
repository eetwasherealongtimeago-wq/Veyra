/**
 * Local network sharing: follows the "Local network" setting, and asks before
 * accepting any project another computer offers.
 */
import type { LanOffer } from '@shared/ipc';
import { useSettings } from '../state/settings';
import { toast, upsertJob, removeJob } from '../state/editor';
import { fmtBytes, importPackage, incoming } from './share';

let running = false;
let startedName = '';
let chain: Promise<void> = Promise.resolve();

async function sync() {
  const s = useSettings.getState();
  if (!s.loaded) return;
  const name = s.deviceName.trim();
  if (s.lanEnabled && (!running || name !== startedName)) {
    try {
      await window.veyra.share.lanStart(name);
      running = true;
      startedName = name;
    } catch (e) {
      running = false;
      toast(`Couldn't turn on local network sharing: ${(e as Error).message}`, 'error');
    }
  } else if (!s.lanEnabled && running) {
    running = false;
    await window.veyra.share.lanStop().catch(() => {});
  }
}

async function onOffer(offer: LanOffer) {
  const choice = await window.veyra.dialog.message({
    type: 'question',
    message: `${offer.from} wants to send you “${offer.fileName.replace(/\.veyrapack$/i, '')}”.`,
    detail: `${fmtBytes(offer.bytes)}. It is saved to Downloads, in “Veyra transfers”, and checked for damage before you open it.`,
    buttons: ['Accept', 'Decline'],
    defaultId: 0,
    cancelId: 1,
  });
  if (choice !== 0) {
    await window.veyra.share.lanAccept(offer.offerId, false).catch(() => {});
    return;
  }
  const job = `recv-${offer.offerId}`;
  incoming.add(offer.offerId);
  upsertJob({ id: job, label: `Receiving from ${offer.from}`, progress: 0 });
  try {
    const path = await window.veyra.share.lanAccept(offer.offerId, true);
    if (path) toast(`Received “${offer.fileName.replace(/\.veyrapack$/i, '')}” from ${offer.from}`, 'ok', { label: 'Open', run: () => void importPackage(path) });
  } catch (e) {
    toast(`Transfer from ${offer.from} failed: ${(e as Error).message}`, 'error');
  } finally {
    removeJob(job);
    incoming.delete(offer.offerId);
  }
}

export function initLan() {
  const kick = () => (chain = chain.then(sync));
  useSettings.subscribe((s, prev) => {
    if (s.lanEnabled !== prev.lanEnabled || s.deviceName !== prev.deviceName || s.loaded !== prev.loaded) kick();
  });
  kick();
  window.veyra.share.onLanEvent((e) => {
    if (e.type === 'offer') void onOffer(e.offer);
    else if (e.type === 'progress' && incoming.has(e.offerId)) upsertJob({ id: `recv-${e.offerId}`, progress: e.progress });
  });
}
