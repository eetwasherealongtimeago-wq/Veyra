/** Update notices outside the Settings dialog: an available update, and how the last install went. */
import type { UpdateState } from '@shared/ipc';
import { toast, useEditor } from '../state/editor';

let announced: string | null = null;
let noticeShown = false;

const openUpdates = () => useEditor.setState({ dialog: { kind: 'settings', tab: 'updates' } });

function onState(s: UpdateState) {
  if (s.notice && !noticeShown) {
    noticeShown = true;
    const n = s.notice;
    if (n.kind === 'updated') toast(`Veyra was updated to ${n.version}`, 'ok', { label: 'What’s new', run: openUpdates });
    else if (n.kind === 'rolledBack') toast(`Veyra ${n.version} is installed again`, 'ok');
    else toast(`The update to ${n.version} didn't start correctly, so Veyra ${n.from} was restored`, 'warn', { label: 'Details', run: openUpdates });
  }
  if (s.phase === 'available' && s.latest?.compatible && announced !== s.latest.version && useEditor.getState().dialog?.kind !== 'settings') {
    announced = s.latest.version;
    toast(`Veyra ${s.latest.version} is available`, 'info', { label: 'View', run: openUpdates });
  }
}

export function initUpdates() {
  window.veyra.updater.onState(onState);
  void window.veyra.updater.state().then(onState);
}
