/**
 * Document lifecycle: new / open / save / save as, automatic saving, the crash journal
 * and recovery, plus quit handling. Nothing here ever discards user work silently.
 */
import { applyPatches, type Patch } from 'immer';
import { createProject } from '@core/factory';
import type { Project } from '@core/model';
import { parseProject, serializeProject, ProjectFormatError } from '@core/serialize';
import type { RecoveryCandidate } from '@shared/ipc';
import { store } from '../state/project';
import { editor, toast, useEditor } from '../state/editor';
import { settings, setSettings, flushSettings } from '../state/settings';
import { baseName, dirName } from './media';
import { checkMedia } from './relink';

export const PROJECT_EXT = 'veyra';
const FILTERS = [{ name: 'Veyra project', extensions: [PROJECT_EXT] }];

let journalOpen = false;
let journalQueue: string[] = [];
let journalTimer: ReturnType<typeof setTimeout> | null = null;
let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
let saving: Promise<boolean> | null = null;

function updateTitle() {
  const p = store.state;
  const dirty = store.isDirty();
  window.veyra.app.setTitle(`${p.name}${dirty ? ' (edited)' : ''} – Veyra`);
  window.veyra.app.setDocumentEdited(dirty);
  const s = editor().saveState;
  if (s !== 'saving' && s !== 'error') useEditor.setState({ saveState: dirty ? 'unsaved' : 'saved' });
}

async function beginJournal() {
  journalOpen = false;
  journalQueue = [];
  const p = store.state;
  await window.veyra.project.journalBegin({ projectId: p.id, projectPath: editor().projectPath, projectName: p.name, baseJson: serializeProject(p) });
  journalOpen = true;
}

function flushJournal() {
  journalTimer = null;
  if (!journalOpen || !journalQueue.length) return;
  const lines = journalQueue;
  journalQueue = [];
  void window.veyra.project.journalAppend(store.state.id, lines).catch((e) => console.warn('journal', e));
}

function scheduleAutosave() {
  if (autosaveTimer) clearTimeout(autosaveTimer);
  const s = settings();
  if (!s.autosave || !editor().projectPath) return;
  autosaveTimer = setTimeout(() => {
    autosaveTimer = null;
    // Don't save in the middle of a drag; try again shortly.
    if (document.querySelector('[data-dragging="true"]')) return scheduleAutosave();
    if (store.isDirty()) void save({ auto: true });
  }, Math.max(5, s.autosaveDelaySec) * 1000);
}

export function initSession() {
  store.onPatches = (patches: Patch[], ev) => {
    if (ev.kind === 'replace') return;
    journalQueue.push(JSON.stringify({ k: ev.kind, l: ev.label, p: patches }));
    journalTimer ??= setTimeout(flushJournal, 200);
  };
  store.subscribe(() => {
    updateTitle();
    scheduleAutosave();
  });
  window.veyra.app.onBeforeQuit(() => void requestQuit());
  window.veyra.app.onOpenFile((path) => void openProject(path));
  window.addEventListener('beforeunload', () => flushJournal());
  updateTitle();
}

/** Ask to save unsaved changes. Returns false if the user cancelled. */
export async function confirmDiscard(action = 'closing'): Promise<boolean> {
  if (!store.isDirty()) return true;
  const choice = await window.veyra.dialog.message({
    type: 'question',
    message: `Save changes to “${store.state.name}” before ${action}?`,
    detail: "If you don't save, your changes since the last save are kept only in version history snapshots and may be lost.",
    buttons: ['Save', "Don't save", 'Cancel'],
    defaultId: 0,
    cancelId: 2,
  });
  if (choice === 2) return false;
  if (choice === 0) return save();
  // Keep a snapshot anyway: "don't save" shouldn't mean "destroy".
  await window.veyra.project.snapshot({ projectId: store.state.id, json: serializeProject(store.state), kind: 'autosave', label: 'Unsaved changes (discarded)' }).catch(() => {});
  return true;
}

async function closeJournal() {
  flushJournal();
  journalOpen = false;
  await window.veyra.project.journalClear(store.state.id).catch(() => {});
}

export async function requestQuit() {
  const exp = await import('./export');
  if (exp.isExporting()) {
    const r = await window.veyra.dialog.message({ type: 'warning', message: 'An export is still running.', detail: 'Quitting cancels it and deletes the unfinished file.', buttons: ['Keep exporting', 'Cancel export and quit'], defaultId: 0, cancelId: 0 });
    if (r !== 1) return;
    exp.cancelAllExports();
  }
  if (!(await confirmDiscard('quitting'))) return;
  await closeJournal();
  await flushSettings();
  window.veyra.app.confirmQuit();
}

function adopt(project: Project, path: string | null, opts: { dirty?: boolean } = {}) {
  store.replace(project, 'Open');
  useEditor.setState({ projectPath: path, selection: [], mediaSelection: [], selectedTransition: null, playhead: 0, saveState: opts.dirty ? 'unsaved' : 'saved', lastSavedAt: null, inspectorMediaId: null });
  if (!opts.dirty) store.markSaved();
  else
    store.apply('Recovered', (p) => {
      p.view.recoveredAt = Date.now() as never;
    });
  updateTitle();
  void beginJournal();
  if (path) {
    setSettings({ lastProjectPath: path });
    void window.veyra.project.addRecent(path, project.name);
  }
  void checkMedia(path);
}

export async function newProject(name = 'Untitled Project') {
  if (!(await confirmDiscard('creating a new project'))) return;
  await closeJournal();
  const p = createProject(name);
  adopt(p, null);
}

export async function openProject(path?: string) {
  if (!path) {
    const [picked] = await window.veyra.dialog.openFiles({ title: 'Open project', filters: FILTERS });
    if (!picked) return;
    path = picked;
  }
  if (path.endsWith('.veyrapack')) {
    const { importPackage } = await import('./share');
    return importPackage(path);
  }
  if (path === editor().projectPath) return;
  if (!(await confirmDiscard('opening another project'))) return;
  let text: string;
  try {
    text = await window.veyra.project.load(path);
  } catch (e) {
    toast(`Couldn't open ${baseName(path)}: ${(e as Error).message}`, 'error');
    void window.veyra.project.removeRecent(path);
    return;
  }
  try {
    const { project, repairs: warnings } = parseProject(text);
    await closeJournal();
    adopt(project, path);
    if (warnings.length) toast(`Opened with repairs: ${warnings[0]}${warnings.length > 1 ? ` (+${warnings.length - 1} more)` : ''}`, 'warn');
  } catch (e) {
    const msg = e instanceof ProjectFormatError ? e.message : `The file couldn't be read (${(e as Error).message})`;
    const choice = await window.veyra.dialog.message({ type: 'error', message: `Couldn't open ${baseName(path)}`, detail: `${msg}\n\nEarlier versions of this project may be available in version history.`, buttons: ['Open version history', 'Close'], defaultId: 0, cancelId: 1 });
    if (choice === 0) {
      const id = /"id"\s*:\s*"([^"]+)"/.exec(text)?.[1];
      if (id) useEditor.setState({ dialog: { kind: 'history', projectId: id, projectPath: path } });
    }
  }
}

export async function save(opts: { auto?: boolean; as?: boolean } = {}): Promise<boolean> {
  if (saving) await saving;
  let path = editor().projectPath;
  if (!path || opts.as) {
    if (opts.auto) return false;
    const def = path ?? `${store.state.name.replace(/[\\/:*?"<>|]/g, '_')}.${PROJECT_EXT}`;
    const picked = await window.veyra.dialog.saveFile({ title: opts.as ? 'Save project as' : 'Save project', defaultPath: def, filters: FILTERS });
    if (!picked) return false;
    path = picked.endsWith(`.${PROJECT_EXT}`) ? picked : `${picked}.${PROJECT_EXT}`;
    const name = baseName(path).replace(/\.veyra$/, '');
    if (opts.as || store.state.name === 'Untitled Project')
      store.apply('Rename project', (p) => {
        p.name = name;
      });
  }
  const target = path;
  saving = (async () => {
    useEditor.setState({ saveState: 'saving' });
    const snapshot = store.state;
    try {
      // Store media paths relative to the project too, so moved folders relink themselves.
      const proj = withRelativePaths(snapshot, dirName(target));
      const json = serializeProject(proj);
      await window.veyra.project.save({ path: target, json, kind: opts.auto ? 'autosave' : 'save' });
      if (store.state === snapshot) store.markSaved();
      const wasNew = editor().projectPath !== target;
      useEditor.setState({ projectPath: target, saveState: store.isDirty() ? 'unsaved' : opts.auto ? 'autosaved' : 'saved', lastSavedAt: Date.now() });
      if (wasNew) {
        setSettings({ lastProjectPath: target });
        void window.veyra.project.addRecent(target, store.state.name);
      }
      await beginJournal();
      updateTitle();
      return true;
    } catch (e) {
      useEditor.setState({ saveState: 'error' });
      toast(`Save failed: ${(e as Error).message}. Your work is still safe in the recovery journal.`, 'error', { label: 'Save as…', run: () => void save({ as: true }) });
      return false;
    }
  })();
  try {
    return await saving;
  } finally {
    saving = null;
  }
}

function withRelativePaths(p: Project, dir: string): Project {
  const media: Project['media'] = {};
  const norm = (s: string) => s.replace(/\\/g, '/');
  const d = norm(dir);
  for (const [id, m] of Object.entries(p.media)) {
    const mp = norm(m.path);
    media[id] = mp.startsWith(`${d}/`) ? { ...m, relPath: mp.slice(d.length + 1) } : m.relPath ? { ...m, relPath: undefined } : m;
  }
  return { ...p, media, modifiedAt: Date.now() };
}

/** Recovery after a crash: rebuild the project from its base snapshot + journal. */
export async function recover(c: RecoveryCandidate): Promise<boolean> {
  try {
    const { baseJson, lines } = await window.veyra.project.readRecovery(c.projectId);
    let { project } = parseProject(baseJson);
    let applied = 0;
    for (const line of lines) {
      try {
        const e = JSON.parse(line) as { p: Patch[] };
        project = applyPatches(project, e.p);
        applied++;
      } catch {
        break; // a torn final write; everything before it is intact
      }
    }
    // Keep the journal until the recovered project is saved again.
    adopt(project, c.projectPath, { dirty: true });
    toast(`Recovered “${project.name}” with ${applied} change${applied === 1 ? '' : 's'} since the last save. Save to keep them.`, 'ok');
    return true;
  } catch (e) {
    toast(`Recovery failed: ${(e as Error).message}`, 'error');
    return false;
  }
}

/** On launch: offer recovery, otherwise reopen the last project. */
export async function startup() {
  const candidates = await window.veyra.project.recoveryCandidates().catch(() => []);
  const real = candidates.filter((c) => c.entries > 0);
  for (const c of candidates) if (c.entries === 0) void window.veyra.project.discardRecovery(c.projectId);
  if (real.length) {
    useEditor.setState({ dialog: { kind: 'recovery', candidates: real } });
    return;
  }
  const last = settings().lastProjectPath;
  if (settings().reopenLastProject && last && (await window.veyra.fs.stat(last))) await openProject(last);
  else adopt(store.state, null);
}

export function revealProject() {
  const p = editor().projectPath;
  if (p) void window.veyra.app.showItemInFolder(p);
}
