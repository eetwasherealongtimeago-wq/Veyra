/**
 * Missing-media detection and relinking. Candidates are verified by content
 * fingerprint, so a renamed copy is found and a different file with the same name
 * is never silently substituted.
 */
import type { MediaItem } from '@core/model';
import { act, store } from '../state/project';
import { toast, useEditor } from '../state/editor';
import { baseName, dirName } from './media';

const join = (a: string, b: string) => `${a.replace(/[\\/]+$/, '')}/${b}`;

/** Check every media file; fix moved projects via relative paths; report the rest. */
export async function checkMedia(projectPath: string | null): Promise<string[]> {
  const media = Object.values(store.state.media);
  const missing: MediaItem[] = [];
  const moved: { id: string; path: string }[] = [];
  await Promise.all(
    media.map(async (m) => {
      const st = await window.veyra.fs.stat(m.path);
      if (st && !st.isDirectory) return;
      if (projectPath && m.relPath) {
        const cand = join(dirName(projectPath), m.relPath);
        const st2 = await window.veyra.fs.stat(cand);
        if (st2 && (await window.veyra.fs.fingerprint(cand).catch(() => '')) === m.fingerprint) {
          moved.push({ id: m.id, path: cand });
          return;
        }
      }
      missing.push(m);
    }),
  );
  if (moved.length)
    act(
      'Relink moved media',
      (p) => {
        for (const { id, path } of moved) if (p.media[id]) p.media[id].path = path;
      },
      { history: false },
    );
  let offline = missing.map((m) => m.id);
  if (offline.length) {
    const roots = store.state.settings.mediaSearchPaths;
    if (roots.length) {
      const found = await autoRelink(offline, roots);
      offline = offline.filter((id) => !found.includes(id));
    }
  }
  useEditor.setState({ offline });
  if (offline.length)
    toast(`${offline.length} media file${offline.length === 1 ? ' is' : 's are'} missing`, 'warn', { label: 'Relink…', run: () => useEditor.setState({ dialog: { kind: 'relink' } }) });
  return offline;
}

/** Search folders for missing items; returns the ids that were relinked. */
export async function autoRelink(ids: string[], roots: string[], onProgress?: (done: number, total: number) => void): Promise<string[]> {
  const relinked: { id: string; path: string }[] = [];
  let done = 0;
  for (const id of ids) {
    const m = store.state.media[id];
    if (!m) continue;
    const name = baseName(m.path);
    let hits = await window.veyra.fs.findFile(name, roots, { size: m.size }).catch(() => [] as string[]);
    if (!hits.length) hits = await window.veyra.fs.findFile(name, roots).catch(() => [] as string[]);
    // renamed: same extension and exact size, then the fingerprint decides
    if (!hits.length) hits = await window.veyra.fs.findFile(name, roots, { size: m.size, sameExtension: true }).catch(() => [] as string[]);
    for (const h of hits.slice(0, 12)) {
      if ((await window.veyra.fs.fingerprint(h).catch(() => '')) === m.fingerprint) {
        relinked.push({ id, path: h });
        break;
      }
    }
    onProgress?.(++done, ids.length);
  }
  if (relinked.length) applyRelink(relinked);
  return relinked.map((r) => r.id);
}

export function applyRelink(list: { id: string; path: string }[]) {
  act(list.length === 1 ? 'Relink media' : `Relink ${list.length} media files`, (p) => {
    for (const { id, path } of list) {
      const m = p.media[id];
      if (m) m.path = path;
    }
  });
  const ids = new Set(list.map((l) => l.id));
  useEditor.setState((s) => ({ offline: s.offline.filter((x) => !ids.has(x)) }));
  // the engines cache decoders per path; the new path simply opens fresh
}

/** Relink one item to a file the user picked. Warns when the content differs. */
export async function relinkManually(id: string, path: string): Promise<boolean> {
  const m = store.state.media[id];
  if (!m) return false;
  const fp = await window.veyra.fs.fingerprint(path).catch(() => '');
  if (fp !== m.fingerprint) {
    const choice = await window.veyra.dialog.message({
      type: 'warning',
      message: `“${baseName(path)}” isn't the same file as the original “${baseName(m.path)}”.`,
      detail: 'Its contents differ. Edits may no longer line up if the duration or frame rate changed.',
      buttons: ['Use it anyway', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
    });
    if (choice !== 0) return false;
    act('Relink media', (p) => {
      const d = p.media[id];
      if (d) {
        d.path = path;
        d.fingerprint = fp;
      }
    });
    useEditor.setState((s) => ({ offline: s.offline.filter((x) => x !== id) }));
    return true;
  }
  applyRelink([{ id, path }]);
  // Others from the same folder probably moved together.
  const rest = useEditor.getState().offline;
  if (rest.length) {
    const found = await autoRelink(rest, [dirName(path)]);
    if (found.length) toast(`Also relinked ${found.length} other file${found.length === 1 ? '' : 's'} from the same folder`, 'ok');
  }
  return true;
}
