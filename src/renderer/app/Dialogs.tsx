/** Modal dialogs: recovery, sequence settings, relink, version history, settings, share, about. */
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import type { SequenceSettings } from '@core/model';
import { RATES, rateLabel, type Rational } from '@core/time';
import { defaultSequenceSettings } from '@core/factory';
import { parseProject, serializeProject } from '@core/serialize';
import type { AppInfo, GitHubAccount, LanPeer, RecoveryCandidate, UpdateState, VersionEntry, DeviceCodeInfo } from '@shared/ipc';
import { useEditor, toast } from '../state/editor';
import { act, store, useProject } from '../state/project';
import { useSettings, setSettings, type Settings } from '../state/settings';
import { recover, openProject, save, newProject, prepareForRestart } from '../services/session';
import { autoRelink, relinkManually } from '../services/relink';
import { exportPackage, sendToPeer } from '../services/share';
import { gpuInfo, SOFTWARE_TIP } from '../services/gpu';
import { baseName, MEDIA_FILTERS, dirName } from '../services/media';
import { COMMANDS, COMMAND_MAP, keysFor, keyLabel, setCustomKeys, eventKey, inMode } from '../services/commands';
import { Modal, Button, Select, NumberField, Checkbox, Switch, Segmented, TextField, cx, Kbd } from '../ui/controls';
import { Icon } from '../ui/Icon';
import { Markdown } from '../ui/Markdown';
import { ProjectList, useRecentProjects, useSyncedProjects, ago, type ProjectRow } from './ProjectList';
import { CanvasDialog, ExportImageDialog, ImageSizeDialog, SelectModifyDialog } from './PhotoDialogs';
import { AiTab } from './AiSettings';
import logo from '../assets/logo.svg';

const UpscaleDialog = lazy(() => import('../photo/AiDialogs').then((m) => ({ default: m.UpscaleDialog })));
const RawDialog = lazy(() => import('../photo/RawDialog').then((m) => ({ default: m.RawDialog })));
const ReframeDialog = lazy(() => import('./ReframeDialog').then((m) => ({ default: m.ReframeDialog })));
const DuckDialog = lazy(() => import('./DuckDialog').then((m) => ({ default: m.DuckDialog })));
const PauseDialog = lazy(() => import('./PauseDialog').then((m) => ({ default: m.PauseDialog })));
const SceneDialog = lazy(() => import('./SceneDialog').then((m) => ({ default: m.SceneDialog })));
const LensBlurDialog = lazy(() => import('../photo/AiDialogs').then((m) => ({ default: m.LensBlurDialog })));

export function Dialogs() {
  const d = useEditor((s) => s.dialog);
  const close = () => useEditor.setState({ dialog: null });
  if (!d) return null;
  switch (d.kind) {
    case 'recovery':
      return <RecoveryDialog candidates={d.candidates} close={close} />;
    case 'sequenceSettings':
      return <SequenceSettingsDialog id={d.sequenceId} close={close} />;
    case 'newSequence':
      return <SequenceSettingsDialog id={null} close={close} />;
    case 'relink':
      return <RelinkDialog close={close} />;
    case 'history':
      return <HistoryDialog close={close} projectId={d.projectId} projectPath={d.projectPath} />;
    case 'settings':
      return <SettingsDialog close={close} tab={d.tab} />;
    case 'share':
      return <ShareDialog close={close} />;
    case 'projects':
      return <ProjectsDialog close={close} />;
    case 'shortcuts':
      return <SettingsDialog close={close} tab="shortcuts" />;
    case 'about':
      return <AboutDialog close={close} />;
    case 'uninstall':
      return <UninstallDialog close={close} />;
    case 'canvas':
      return <CanvasDialog close={close} />;
    case 'exportImage':
      return <ExportImageDialog close={close} />;
    case 'imageSize':
      return <ImageSizeDialog close={close} />;
    case 'selectModify':
      return <SelectModifyDialog op={d.op} close={close} />;
    case 'aiUpscale':
      return (
        <Suspense fallback={null}>
          <UpscaleDialog close={close} />
        </Suspense>
      );
    case 'raw':
      return (
        <Suspense fallback={null}>
          <RawDialog path={d.path} mode={d.mode} close={close} />
        </Suspense>
      );
    case 'reframe':
      return (
        <Suspense fallback={null}>
          <ReframeDialog seqId={d.seqId} clipIds={d.clipIds} close={close} />
        </Suspense>
      );
    case 'duck':
      return (
        <Suspense fallback={null}>
          <DuckDialog seqId={d.seqId} close={close} />
        </Suspense>
      );
    case 'pauses':
      return (
        <Suspense fallback={null}>
          <PauseDialog seqId={d.seqId} close={close} />
        </Suspense>
      );
    case 'scenes':
      return (
        <Suspense fallback={null}>
          <SceneDialog target={d.target} close={close} />
        </Suspense>
      );
    case 'lensBlur':
      return (
        <Suspense fallback={null}>
          <LensBlurDialog close={close} />
        </Suspense>
      );
    case 'export':
      return null;
  }
}

function ProjectsDialog({ close }: { close: () => void }) {
  const sync = useSettings((s) => s.syncFolder);
  const [recent, removeRecent] = useRecentProjects();
  const synced = useSyncedProjects();
  const list = (rows: ProjectRow[], removable: boolean) => <ProjectList rows={rows} onOpen={close} onRemove={removable ? (p) => void removeRecent(p) : undefined} />;
  return (
    <Modal title="Open project" onClose={close} width={640}>
      <div className="share-body">
        <h3>Recent</h3>
        {recent == null ? <p className="muted">Loading…</p> : recent.length === 0 ? <p className="muted">Projects you open or save appear here.</p> : list(recent, true)}
        <h3>In your synced folder</h3>
        {!sync ? (
          <p className="muted">
            Choose a folder that iCloud Drive, Dropbox, OneDrive or another service syncs, and projects saved there on any of your devices appear here.{' '}
            <a href="#" onClick={(e) => { e.preventDefault(); useEditor.setState({ dialog: { kind: 'settings', tab: 'sync' } }); }}>
              Choose a folder
            </a>
          </p>
        ) : synced == null ? (
          <p className="muted">Reading {sync}…</p>
        ) : synced.length === 0 ? (
          <p className="muted">No projects in {sync} yet. Saving a new project puts it there.</p>
        ) : (
          list(synced, false)
        )}
      </div>
      <div className="dlg-actions">
        <Button variant="ghost" onClick={() => { close(); void newProject(); }}>
          New project
        </Button>
        <span className="grow" />
        <Button onClick={() => { close(); void openProject(); }}>Browse…</Button>
      </div>
    </Modal>
  );
}

function UninstallDialog({ close }: { close: () => void }) {
  const [target, setTarget] = useState<Awaited<ReturnType<typeof window.veyra.app.uninstallTarget>> | null>(null);
  const [purge, setPurge] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void window.veyra.app.uninstallTarget().then(setTarget);
  }, []);
  const run = async () => {
    setBusy(true);
    if (!(await prepareForRestart('uninstalling Veyra'))) return setBusy(false);
    try {
      await window.veyra.app.uninstall(purge);
    } catch (e) {
      setBusy(false);
      toast(`Couldn't uninstall: ${(e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`, 'error');
    }
  };
  return (
    <Modal
      title="Uninstall Veyra"
      onClose={close}
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => void run()} disabled={busy || !target?.ok}>
            {busy ? 'Uninstalling…' : 'Quit and uninstall'}
          </Button>
        </>
      }
    >
      {target == null ? (
        <p className="muted">Finding this copy of Veyra…</p>
      ) : !target.ok ? (
        <p>{target.reason}</p>
      ) : (
        <div className="form-stack">
          <p>
            Veyra quits and removes <bdi className="dlg-path">{target.path}</bdi>. Your projects, media and exports stay where you saved them.
          </p>
          <Checkbox label="Also delete Veyra's settings, caches, crash recovery and version history" checked={purge} onChange={setPurge} />
          <p className="form-help">Version history keeps earlier saves of your projects. Leave this off to keep it and your settings for when you install Veyra again.</p>
        </div>
      )}
    </Modal>
  );
}

function RecoveryDialog({ candidates, close }: { candidates: RecoveryCandidate[]; close: () => void }) {
  const [busy, setBusy] = useState(false);
  const c = candidates[0];
  const discard = async () => {
    for (const x of candidates) await window.veyra.project.discardRecovery(x.projectId);
    close();
    if (c.projectPath) await openProject(c.projectPath);
  };
  return (
    <Modal
      title="Recover unsaved work"
      onClose={() => close()}
      closeOnBackdrop={false}
      footer={
        <>
          <Button variant="ghost" onClick={() => void discard()} disabled={busy}>
            Discard changes
          </Button>
          <Button
            variant="primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              if (await recover(c)) {
                for (const x of candidates.slice(1)) await window.veyra.project.discardRecovery(x.projectId);
                close();
              }
              setBusy(false);
            }}
          >
            Recover
          </Button>
        </>
      }
    >
      <p className="dlg-p">
        Veyra didn't close normally while you were editing <b>{c.projectName}</b>. {c.entries} change{c.entries === 1 ? ' was' : 's were'} recorded after the last save ({ago(c.updatedAt)}).
      </p>
      <p className="dlg-p muted">Recovering opens the project with those changes applied. Nothing is written to your project file until you save. Discarding keeps the last saved version; earlier versions also remain in version history.</p>
      {c.projectPath && <p className="dlg-path">{c.projectPath}</p>}
    </Modal>
  );
}

const PRESETS: { label: string; w: number; h: number; fps: Rational }[] = [
  { label: '1080p 23.976', w: 1920, h: 1080, fps: RATES['23.976'] },
  { label: '1080p 25', w: 1920, h: 1080, fps: RATES['25'] },
  { label: '1080p 29.97', w: 1920, h: 1080, fps: RATES['29.97'] },
  { label: '1080p 30', w: 1920, h: 1080, fps: { num: 30, den: 1 } },
  { label: '1080p 60', w: 1920, h: 1080, fps: { num: 60, den: 1 } },
  { label: 'UHD 4K 24', w: 3840, h: 2160, fps: { num: 24, den: 1 } },
  { label: 'UHD 4K 30', w: 3840, h: 2160, fps: { num: 30, den: 1 } },
  { label: 'Vertical 1080×1920 30', w: 1080, h: 1920, fps: { num: 30, den: 1 } },
  { label: 'Square 1080 30', w: 1080, h: 1080, fps: { num: 30, den: 1 } },
  { label: '720p 30', w: 1280, h: 720, fps: { num: 30, den: 1 } },
];
const FPS: Rational[] = [RATES['23.976'], { num: 24, den: 1 }, RATES['25'], RATES['29.97'], { num: 30, den: 1 }, { num: 48, den: 1 }, { num: 50, den: 1 }, { num: 60000, den: 1001 }, { num: 60, den: 1 }, { num: 120, den: 1 }];

function SequenceSettingsDialog({ id, close }: { id: string | null; close: () => void }) {
  const seq = useProject((p) => (id ? p.sequences[id] : null));
  const defaults = useProject((p) => p.settings.sequence);
  const [name, setName] = useState(seq?.name ?? `Sequence ${Object.keys(store.state.sequences).length + 1}`);
  const [s, setS] = useState<SequenceSettings>(seq?.settings ?? defaultSequenceSettings(defaults));
  const hasClips = !!seq && Object.keys(seq.clips).length > 0;
  const fpsChanged = !!seq && (seq.settings.frameRate.num !== s.frameRate.num || seq.settings.frameRate.den !== s.frameRate.den);
  const apply = async () => {
    if (!seq) {
      const { newSequence } = await import('../services/edit');
      const nid = newSequence(name);
      act('Sequence settings', (p) => void (p.sequences[nid].settings = s));
    } else
      act('Sequence settings', (p) => {
        const d = p.sequences[seq.id];
        d.name = name.trim() || d.name;
        d.settings = s;
      });
    close();
  };
  return (
    <Modal
      title={seq ? 'Sequence settings' : 'New sequence'}
      onClose={close}
      width={460}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void apply()}>
            {seq ? 'Apply' : 'Create'}
          </Button>
        </>
      }
    >
      <div className="form">
        <label>Name</label>
        <TextField value={name} onCommit={setName} />
        <label>Preset</label>
        <Select<number>
          value={PRESETS.findIndex((p) => p.w === s.width && p.h === s.height && p.fps.num === s.frameRate.num && p.fps.den === s.frameRate.den)}
          options={[{ value: -1, label: 'Custom' }, ...PRESETS.map((p, i) => ({ value: i, label: p.label }))]}
          onChange={(i) => i >= 0 && setS({ ...s, width: PRESETS[i].w, height: PRESETS[i].h, frameRate: PRESETS[i].fps })}
        />
        <label>Frame size</label>
        <div className="form-inline">
          <NumberField value={s.width} min={16} max={16384} step={2} onChange={(v) => setS({ ...s, width: Math.round(v / 2) * 2 })} gesture={false} width={80} />
          <span>×</span>
          <NumberField value={s.height} min={16} max={16384} step={2} onChange={(v) => setS({ ...s, height: Math.round(v / 2) * 2 })} gesture={false} width={80} />
          <Button small variant="ghost" onClick={() => setS({ ...s, width: s.height, height: s.width })}>
            Swap
          </Button>
        </div>
        <label>Frame rate</label>
        <Select<number> value={FPS.findIndex((f) => f.num === s.frameRate.num && f.den === s.frameRate.den)} options={[...(FPS.some((f) => f.num === s.frameRate.num && f.den === s.frameRate.den) ? [] : [{ value: -1, label: `${rateLabel(s.frameRate)} fps` }]), ...FPS.map((f, i) => ({ value: i, label: `${rateLabel(f)} fps` }))]} onChange={(i) => i >= 0 && setS({ ...s, frameRate: FPS[i] })} />
        <label>Audio</label>
        <Select<number> value={s.sampleRate} options={[{ value: 48000, label: '48 kHz' }, { value: 44100, label: '44.1 kHz' }, { value: 96000, label: '96 kHz' }]} onChange={(v) => setS({ ...s, sampleRate: v })} />
        <label>Background</label>
        <Select<string> value={s.background} options={[{ value: '#000000', label: 'Black' }, { value: '#ffffff', label: 'White' }, { value: 'transparent', label: 'Transparent (for alpha exports)' }]} onChange={(v) => setS({ ...s, background: v })} />
      </div>
      {hasClips && fpsChanged && <p className="dlg-note">Clips keep their positions in time. Edit points that no longer fall on a frame boundary are rounded when you next edit them.</p>}
    </Modal>
  );
}

function RelinkDialog({ close }: { close: () => void }) {
  const offline = useEditor((s) => s.offline);
  const media = useProject((p) => p.media);
  const roots = useProject((p) => p.settings.mediaSearchPaths);
  const [busy, setBusy] = useState<string | null>(null);
  const items = offline.map((id) => media[id]).filter(Boolean);
  const search = async () => {
    const [dir] = await window.veyra.dialog.openFiles({ title: 'Search a folder for missing media', directory: true });
    if (!dir) return;
    setBusy('Searching…');
    const found = await autoRelink(offline, [dir], (d, t) => setBusy(`Searching… ${d}/${t}`));
    setBusy(null);
    if (found.length && !roots.includes(dir)) act('Add media search folder', (p) => void p.settings.mediaSearchPaths.push(dir), { history: false });
    toast(found.length ? `Relinked ${found.length} of ${offline.length}` : 'No matching files found in that folder', found.length ? 'ok' : 'warn');
  };
  return (
    <Modal title="Relink media" onClose={close} width={620} footer={<Button onClick={close}>Done</Button>}>
      {items.length === 0 ? (
        <p className="dlg-p">All media files are online.</p>
      ) : (
        <>
          <p className="dlg-p">
            {items.length} file{items.length === 1 ? ' is' : 's are'} missing. Veyra checks the content of each candidate, so renamed or moved copies are found and different files with the same name are never used by mistake.
          </p>
          <div className="dlg-actions">
            <Button icon="search" onClick={() => void search()} disabled={!!busy}>
              Search a folder…
            </Button>
            {busy && <span className="muted">{busy}</span>}
          </div>
          <div className="dlg-list">
            {items.map((m) => (
              <div key={m.id} className="dlg-list-row">
                <Icon name="warn" size={14} />
                <div className="grow">
                  <div>{m.name}</div>
                  <div className="dlg-path">{m.path}</div>
                </div>
                <Button
                  small
                  onClick={async () => {
                    const [p] = await window.veyra.dialog.openFiles({ title: `Locate ${baseName(m.path)}`, filters: MEDIA_FILTERS, defaultPath: dirName(m.path) });
                    if (p) await relinkManually(m.id, p);
                  }}
                >
                  Locate…
                </Button>
              </div>
            ))}
          </div>
        </>
      )}
    </Modal>
  );
}

function HistoryDialog({ close, projectId, projectPath }: { close: () => void; projectId?: string; projectPath?: string | null }) {
  const pid = projectId ?? store.state.id;
  const [versions, setVersions] = useState<VersionEntry[] | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ name: string; seqs: number; clips: number; media: number } | null>(null);
  const undo = useMemo(() => store.entries(), []);
  useEffect(() => {
    void window.veyra.project.versions(pid).then((v) => setVersions(v.sort((a, b) => b.savedAt - a.savedAt)));
  }, [pid]);
  useEffect(() => {
    if (!sel) return setPreview(null);
    void window.veyra.project
      .readVersion(pid, sel)
      .then((json) => {
        const { project } = parseProject(json);
        setPreview({ name: project.name, seqs: Object.keys(project.sequences).length, clips: Object.values(project.sequences).reduce((n, s) => n + Object.keys(s.clips).length, 0), media: Object.keys(project.media).length });
      })
      .catch((e) => {
        setPreview(null);
        toast(`That version can't be read: ${(e as Error).message}`, 'error');
      });
  }, [sel, pid]);
  const restore = async () => {
    if (!sel) return;
    const json = await window.veyra.project.readVersion(pid, sel);
    const { project } = parseProject(json);
    // keep a copy of what we're replacing
    if (pid === store.state.id) await window.veyra.project.snapshot({ projectId: pid, json: serializeProject(store.state), kind: 'pre-restore', label: 'Before restoring an earlier version' });
    if (pid === store.state.id) {
      // An ordinary edit, so Undo takes you straight back. View state (zoom, scroll) stays.
      act('Restore earlier version', (d) => {
        const draft = d as unknown as Record<string, unknown>;
        const src = project as unknown as Record<string, unknown>;
        for (const k of Object.keys(draft)) if (k !== 'view' && !(k in src)) delete draft[k];
        for (const [k, v] of Object.entries(src)) if (k !== 'view') draft[k] = v;
      });
    } else {
      store.replace(project, 'Restore version');
      useEditor.setState({ projectPath: projectPath ?? useEditor.getState().projectPath });
    }
    useEditor.setState({ saveState: 'unsaved' });
    toast('Earlier version restored. Save to keep it as the current version.', 'ok', { label: 'Save', run: () => void save() });
    close();
  };
  const kindLabel: Record<VersionEntry['kind'], string> = { save: 'Saved', autosave: 'Saved automatically', manual: 'Snapshot', 'pre-restore': 'Before restore', import: 'Imported' };
  return (
    <Modal
      title="Version history"
      onClose={close}
      width={760}
      footer={
        <>
          <Button
            variant="ghost"
            onClick={async () => {
              await window.veyra.project.snapshot({ projectId: pid, json: serializeProject(store.state), kind: 'manual', label: 'Manual snapshot' });
              setVersions(await window.veyra.project.versions(pid).then((v) => v.sort((a, b) => b.savedAt - a.savedAt)));
              toast('Snapshot saved', 'ok');
            }}
          >
            Take snapshot now
          </Button>
          <span className="grow" />
          <Button variant="ghost" onClick={close}>
            Close
          </Button>
          <Button variant="primary" disabled={!sel || !preview} onClick={() => void restore()}>
            Restore this version
          </Button>
        </>
      }
    >
      <div className="history">
        <div className="history-col">
          <h3>Saved versions</h3>
          {versions == null ? (
            <div className="muted">Loading…</div>
          ) : versions.length === 0 ? (
            <div className="muted">No saved versions yet. Versions are kept each time the project is saved.</div>
          ) : (
            <div className="dlg-list">
              {versions.map((v) => (
                <div key={v.id} className={cx('dlg-list-row selectable', sel === v.id && 'on')} onClick={() => setSel(v.id)}>
                  <Icon name={v.kind === 'manual' ? 'marker' : 'history'} size={14} />
                  <div className="grow">
                    <div>{new Date(v.savedAt).toLocaleString()}</div>
                    <div className="muted">
                      {v.label ?? kindLabel[v.kind]}, {(v.bytes / 1024).toFixed(0)} KB
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
          {preview && (
            <p className="dlg-note">
              {preview.name}: {preview.seqs} sequence{preview.seqs === 1 ? '' : 's'}, {preview.clips} clips, {preview.media} media items.
            </p>
          )}
        </div>
        <div className="history-col">
          <h3>This session's edits</h3>
          {undo.length === 0 ? (
            <div className="muted">No edits yet.</div>
          ) : (
            <div className="dlg-list">
              {[...undo].reverse().map((u) => (
                <div
                  key={u.index}
                  className="dlg-list-row selectable"
                  data-tip="Go back to just after this edit"
                  onClick={() => {
                    store.jumpTo(u.index);
                    close();
                  }}
                >
                  <span className="grow">{u.label}</span>
                  <span className="muted tnum">{new Date(u.at).toLocaleTimeString()}</span>
                </div>
              ))}
            </div>
          )}
          <p className="dlg-note">Older versions are kept automatically: every save for two hours, one per 10 minutes for two days, then one per day for 60 days.</p>
        </div>
      </div>
    </Modal>
  );
}

/* ---------------- settings ---------------- */

const TABS = [
  { id: 'general', label: 'General' },
  { id: 'playback', label: 'Playback' },
  { id: 'editing', label: 'Editing' },
  { id: 'shortcuts', label: 'Shortcuts' },
  { id: 'sync', label: 'Sync and accounts' },
  { id: 'ai', label: 'AI' },
  { id: 'updates', label: 'Updates' },
  { id: 'about', label: 'About' },
];

function SettingsDialog({ close, tab }: { close: () => void; tab?: string }) {
  const [t, setT] = useState(tab ?? 'general');
  const s = useSettings();
  const set = (p: Partial<Settings>) => setSettings(p);
  return (
    <Modal title="Settings" onClose={close} width={780} className="settings-modal">
      <div className="settings">
        <nav className="settings-nav">
          {TABS.map((x) => (
            <button key={x.id} type="button" className={cx(t === x.id && 'on')} onClick={() => setT(x.id)}>
              {x.label}
            </button>
          ))}
        </nav>
        <div className="settings-body">
          {t === 'general' && (
            <div className="form">
              <label>Save automatically</label>
              <div className="form-inline">
                <Switch checked={s.autosave} onChange={(v) => set({ autosave: v })} />
                <span className="muted">after</span>
                <NumberField value={s.autosaveDelaySec} min={5} max={600} unit=" s" onChange={(v) => set({ autosaveDelaySec: Math.round(v) })} gesture={false} width={70} disabled={!s.autosave} />
                <span className="muted">without changes</span>
              </div>
              <span />
              <p className="form-help">Every save is also kept in version history. Unsaved changes are journaled continuously, so a crash never loses more than a moment of work.</p>
              <label>On launch</label>
              <Segmented value={s.openAtStart} onChange={(v) => set({ openAtStart: v })} options={[{ value: 'home', label: 'Start screen' }, { value: 'last', label: 'Last project' }]} />
              <label>Time display</label>
              <Segmented value={s.timecodeDisplay} onChange={(v) => set({ timecodeDisplay: v })} options={[{ value: 'timecode', label: 'Timecode' }, { value: 'frames', label: 'Frames' }, { value: 'seconds', label: 'Seconds' }]} />
              <label>This device</label>
              <TextField value={s.deviceName} placeholder="Name shown to other devices" onCommit={(v) => set({ deviceName: v })} />
              <label>Confirmations</label>
              <Checkbox label="Ask before removing media that's used in sequences" checked={s.confirmDelete} onChange={(v) => set({ confirmDelete: v })} />
              <label>Uninstall</label>
              <div>
                <Button variant="danger" onClick={() => useEditor.setState({ dialog: { kind: 'uninstall' } })}>
                  Uninstall Veyra…
                </Button>
              </div>
            </div>
          )}
          {t === 'playback' && (
            <div className="form">
              <label>Preview resolution</label>
              <Select value={s.previewQuality} options={[{ value: 'auto', label: 'Automatic (lower while playing if needed)' }, { value: 'full', label: 'Full' }, { value: 'half', label: 'Half' }, { value: 'quarter', label: 'Quarter' }]} onChange={(v) => set({ previewQuality: v })} />
              <label>Proxies</label>
              <Checkbox
                label="Play proxies when available"
                checked={store.state.settings.useProxies}
                onChange={(v) => act('Use proxies', (p) => void (p.settings.useProxies = v), { history: false })}
              />
              <label>Unsupported formats</label>
              <Checkbox label="Create optimized media automatically on import" checked={s.autoOptimize} onChange={(v) => set({ autoOptimize: v })} />
              <label>Scrubbing</label>
              <Checkbox label="Play audio while scrubbing" checked={s.scrubAudio} onChange={(v) => set({ scrubAudio: v })} />
            </div>
          )}
          {t === 'editing' && (
            <div className="form">
              <label>Still image duration</label>
              <NumberField value={s.defaultStillSec} min={0.1} max={600} step={0.5} unit=" s" onChange={(v) => { set({ defaultStillSec: v }); act('Still duration', (p) => void (p.settings.stillDuration = Math.round(v * 705_600_000)), { history: false }); }} gesture={false} width={80} />
              <label>Transition duration</label>
              <NumberField value={s.defaultTransitionFrames} min={1} max={600} unit=" frames" onChange={(v) => set({ defaultTransitionFrames: Math.round(v) })} gesture={false} width={100} />
              <label>Shortcut set</label>
              <Select value={s.keymapPreset} options={[{ value: 'veyra', label: 'Veyra' }, { value: 'premiere', label: 'Like Premiere Pro' }, { value: 'resolve', label: 'Like DaVinci Resolve' }, { value: 'fcp', label: 'Like Final Cut Pro' }]} onChange={(v) => set({ keymapPreset: v })} />
            </div>
          )}
          {t === 'shortcuts' && <ShortcutsTab />}
          {t === 'sync' && <SyncTab />}
          {t === 'ai' && <AiTab />}
          {t === 'updates' && <UpdatesTab />}
          {t === 'about' && <AboutBody />}
        </div>
      </div>
    </Modal>
  );
}

function ShortcutsTab() {
  const [q, setQ] = useState('');
  const [rec, setRec] = useState<string | null>(null);
  const custom = useSettings((s) => s.customKeys);
  useSettings((s) => s.keymapPreset);
  useEffect(() => {
    if (!rec) return;
    const on = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') return setRec(null);
      const k = eventKey(e);
      if (!k) return;
      const me = COMMAND_MAP.get(rec)!;
      const clash = COMMANDS.find((c) => c.id !== rec && keysFor(c.id).includes(k) && (['video', 'photo'] as const).some((m) => inMode(c, m) && inMode(me, m)));
      setCustomKeys(rec, [k]);
      if (clash) {
        setCustomKeys(clash.id, keysFor(clash.id).filter((x) => x !== k));
        toast(`${keyLabel(k)} moved from “${clash.label}”`, 'info');
      }
      setRec(null);
    };
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  }, [rec]);
  const list = COMMANDS.filter((c) => `${c.group} ${c.label}`.toLowerCase().includes(q.toLowerCase()));
  const groups = [...new Set(list.map((c) => c.group))];
  return (
    <div className="shortcuts">
      <div className="form-inline">
        <input className="field grow" placeholder="Search commands" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
        <Button small variant="ghost" onClick={() => setSettings({ customKeys: {} })} disabled={!Object.keys(custom).length}>
          Reset all
        </Button>
      </div>
      <div className="shortcut-list">
        {groups.map((g) => (
          <div key={g}>
            <h4>{g}</h4>
            {list
              .filter((c) => c.group === g)
              .map((c) => (
                <div key={c.id} className="shortcut-row">
                  <span className="grow">{c.label}</span>
                  {rec === c.id ? (
                    <span className="rec">Press keys… (Esc to cancel)</span>
                  ) : (
                    <>
                      {keysFor(c.id).map((k) => (
                        <Kbd key={k} k={k} />
                      ))}
                      <button type="button" className="link" onClick={() => setRec(c.id)}>
                        {keysFor(c.id).length ? 'Change' : 'Assign'}
                      </button>
                      {custom[c.id] && (
                        <button
                          type="button"
                          className="link"
                          onClick={() => {
                            const { [c.id]: _, ...rest } = custom;
                            setSettings({ customKeys: rest });
                          }}
                        >
                          Reset
                        </button>
                      )}
                    </>
                  )}
                </div>
              ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function SyncTab() {
  const s = useSettings();
  return (
    <div className="form">
      <label>Cloud folder</label>
      <div>
        <div className="form-inline">
          <span className="dlg-path grow">{s.syncFolder ?? 'Not set'}</span>
          <Button
            small
            onClick={async () => {
              const [d] = await window.veyra.dialog.openFiles({ title: 'Choose a synced folder (iCloud Drive, Dropbox, OneDrive, Google Drive, Syncthing…)', directory: true });
              if (d) setSettings({ syncFolder: d });
            }}
          >
            Choose…
          </Button>
          {s.syncFolder && (
            <Button small variant="ghost" onClick={() => setSettings({ syncFolder: null })}>
              Clear
            </Button>
          )}
        </div>
        <p className="form-help">New projects are saved here by default, and the folder's projects are listed in Open project. Saves are atomic and record which device saved last; if another device saved the same project while it was open here, Veyra asks which version to keep instead of overwriting. Media inside the project's folder relinks itself on the other device.</p>
      </div>
      <label>Local network</label>
      <div>
        <Switch checked={s.lanEnabled} onChange={(v) => setSettings({ lanEnabled: v })} label="Let nearby Veyra devices find this one" />
        <p className="form-help">Sends project packages directly between computers on the same network. Nothing leaves your network, and every transfer must be accepted on the receiving device.</p>
      </div>
      <label>GitHub</label>
      <GitHubAccountField />
    </div>
  );
}

function GitHubAccountField() {
  const [gh, setGh] = useState<GitHubAccount | null | undefined>(undefined);
  const [code, setCode] = useState<DeviceCodeInfo | null>(null);
  const [opts, setOpts] = useState({ deviceFlow: false, secureStorage: true });
  const oneClick = opts.deviceFlow;
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void window.veyra.share.githubStatus().then(setGh).catch(() => setGh(null));
    void window.veyra.share.githubOptions().then(setOpts);
  }, []);
  const help = <p className="form-help">Optional. Projects you choose to upload are kept in a private repository named veyra-projects in your own account, with every upload in its history. There is no Veyra server, and media files stay on your devices.</p>;
  if (gh === undefined) return <span className="muted">Checking…</span>;
  if (gh)
    return (
      <div>
        <div className="form-inline">
          {gh.avatarUrl && <img src={gh.avatarUrl} width={20} height={20} alt="" className="avatar" />}
          <span>Signed in as {gh.login}</span>
          <Button small variant="ghost" onClick={async () => { await window.veyra.share.githubLogout(); setGh(null); }}>
            Sign out
          </Button>
        </div>
        {help}
      </div>
    );
  if (code)
    return (
      <div>
        <p className="dlg-p">
          Enter <b className="code">{code.userCode}</b> at {code.verificationUri}
        </p>
        <div className="form-inline">
          <Button small onClick={() => void window.veyra.app.openExternal(code.verificationUri)}>
            Open GitHub
          </Button>
          <span className="muted">Waiting for approval…</span>
        </div>
      </div>
    );
  const signInWithToken = async () => {
    setBusy(true);
    try {
      const acc = await window.veyra.share.githubTokenLogin(token);
      setGh(acc);
      setToken('');
      toast(`Signed in as ${acc.login}`, 'ok');
    } catch (e) {
      toast(`GitHub sign-in failed: ${(e as Error).message}`, 'error');
    }
    setBusy(false);
  };
  return (
    <div>
      {oneClick && (
        <Button
          small
          icon="user"
          onClick={async () => {
            try {
              const info = await window.veyra.share.githubBeginLogin();
              setCode(info);
              void window.veyra.app.openExternal(info.verificationUri);
              const acc = await window.veyra.share.githubCompleteLogin();
              setGh(acc);
              toast(`Signed in as ${acc.login}`, 'ok');
            } catch (e) {
              toast(`GitHub sign-in failed: ${(e as Error).message}`, 'error');
            }
            setCode(null);
          }}
        >
          Sign in with GitHub
        </Button>
      )}
      {!oneClick && (
        <>
          <ol className="steps">
            <li>
              <a href="#" onClick={(e) => { e.preventDefault(); void window.veyra.app.openExternal('https://github.com/new?name=veyra-projects&visibility=private'); }}>
                Create a private repository
              </a>{' '}
              named veyra-projects.
            </li>
            <li>
              <a href="#" onClick={(e) => { e.preventDefault(); void window.veyra.app.openExternal('https://github.com/settings/personal-access-tokens/new'); }}>
                Create a fine-grained token
              </a>{' '}
              for only that repository, with Contents set to read and write.
            </li>
            <li>Paste the token here.</li>
          </ol>
          <div className="form-inline">
            <input className="field grow" type="password" autoComplete="off" spellCheck={false} placeholder="github_pat_…" value={token} onChange={(e) => setToken(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && token && void signInWithToken()} aria-label="GitHub token" />
            <Button small disabled={!token || busy} onClick={() => void signInWithToken()}>
              Sign in
            </Button>
          </div>
          <p className="form-help">{opts.secureStorage ? 'The token is encrypted with your system keychain and only ever sent to GitHub.' : 'No system keychain is available, so the token is stored in a file only your user account can read. It is only ever sent to GitHub.'}</p>
        </>
      )}
      {help}
    </div>
  );
}

function UpdatesTab() {
  const [st, setSt] = useState<UpdateState | null>(null);
  const s = useSettings();
  useEffect(() => {
    void window.veyra.updater.state().then(setSt);
    return window.veyra.updater.onState(setSt);
  }, []);
  if (!st) return <div className="muted">Loading…</div>;
  const latest = st.latest;
  return (
    <div className="updates">
      <div className="form">
        <label>Installed</label>
        <span className="tnum">Veyra {st.current}</span>
        <label>Channel</label>
        <Segmented value={s.updateChannel} onChange={(v) => setSettings({ updateChannel: v })} options={[{ value: 'stable', label: 'Stable' }, { value: 'beta', label: 'Beta' }]} />
        <label>Automatic check</label>
        <Checkbox label="Check for updates when Veyra starts" checked={s.checkUpdates} onChange={(v) => setSettings({ checkUpdates: v })} />
      </div>
      <div className="update-status">
        {st.phase === 'checking' && <span><span className="spinner" /> Checking GitHub releases…</span>}
        {st.phase === 'available' && latest && <span>Veyra {latest.version} is available.</span>}
        {st.phase === 'up-to-date' && <span><Icon name="check" size={14} /> Veyra is up to date{st.checkedAt ? ` (checked ${ago(st.checkedAt)})` : ''}.</span>}
        {st.phase === 'error' && <span className="error"><Icon name="warn" size={14} /> {st.error}</span>}
        {(st.phase === 'downloading' || st.phase === 'verifying') && (
          <span>
            <span className="spinner" /> {st.phase === 'downloading' ? `Downloading ${Math.round((st.progress ?? 0) * 100)}%` : 'Verifying checksum…'}
          </span>
        )}
        {st.phase === 'ready' && <span><Icon name="check" size={14} /> Update {latest?.version} downloaded and verified.</span>}
        {st.phase === 'installing' && <span><span className="spinner" /> Installing… Veyra will restart.</span>}
        <span className="grow" />
        {(st.phase === 'idle' || st.phase === 'up-to-date' || st.phase === 'error' || st.phase === 'available') && (
          <Button small onClick={() => void window.veyra.updater.check({ includePrerelease: s.updateChannel === 'beta' }).then(setSt)}>
            Check now
          </Button>
        )}
        {st.phase === 'available' && latest?.compatible && (
          <Button small variant="primary" onClick={() => void window.veyra.updater.download(latest.tag)}>
            Download {latest.version}
          </Button>
        )}
        {st.phase === 'ready' && (
          <Button
            small
            variant="primary"
            onClick={async () => {
              if (!(await prepareForRestart('updating'))) return;
              await window.veyra.updater.install().catch((e) => toast(`Couldn't install: ${(e as Error).message}`, 'error'));
            }}
          >
            Install and restart
          </Button>
        )}
      </div>
      {latest && (st.phase === 'available' || st.phase === 'ready' || st.phase === 'downloading') && (
        <div className="release-notes">
          <h3>
            {latest.name || latest.version} <span className="muted">{new Date(latest.publishedAt).toLocaleDateString()}</span>
          </h3>
          {!latest.compatible && <p className="error">{latest.incompatibleReason}</p>}
          {latest.notes ? <Markdown text={latest.notes} /> : <p className="muted">No release notes.</p>}
        </div>
      )}
      {st.canRollback && (
        <p className="form-help">
          Veyra {st.rollbackVersion} is also kept on this computer, so you can switch back if this version causes problems.{' '}
          <button
            type="button"
            className="link"
            onClick={async () => {
              if (!(await prepareForRestart(`switching to Veyra ${st.rollbackVersion}`))) return;
              await window.veyra.updater.rollback().catch((e) => toast(`Couldn't switch: ${(e as Error).message}`, 'error'));
            }}
          >
            Switch to {st.rollbackVersion}
          </button>
        </p>
      )}
      <p className="form-help">Updates come from this project's GitHub releases. Each download is checked against its published SHA-256 checksum before anything is installed, and your projects, settings and caches are never touched.</p>
    </div>
  );
}

function AboutBody() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const gpu = gpuInfo();
  useEffect(() => {
    void window.veyra.app.info().then(setInfo);
  }, []);
  return (
    <div className="about">
      <img src={logo} width={56} height={56} alt="" />
      <div>
        <h2>Veyra</h2>
        <p className="tnum">{info ? `Version ${info.version}, ${({ darwin: 'macOS', win32: 'Windows', linux: 'Linux' } as Record<string, string>)[info.platform] ?? info.platform} ${info.arch}` : ''}</p>
        <p className="muted tnum">{info ? `Electron ${info.electron}, Chromium ${info.chrome}, Node ${info.node}` : ''}</p>
        <p className={cx('tnum', gpu.software ? 'warn-text' : 'muted')} data-tip={gpu.software ? SOFTWARE_TIP : undefined}>
          Graphics: {gpu.renderer ?? 'WebGL2 is unavailable'}
          {gpu.software ? ' (software, no GPU acceleration)' : ''}
        </p>
        <p>Free and open source under the GNU General Public License v3.0 or later. Works fully offline; accounts and sync are optional.</p>
        <p className="muted">Uses mediabunny (MPL-2.0), FFmpeg (GPL), React, Immer and Zustand (MIT), IBM Plex fonts (OFL).</p>
        {info && (
          <div className="form-inline">
            <Button small onClick={() => void window.veyra.app.showItemInFolder(info.userData)}>
              Show app data folder
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

function AboutDialog({ close }: { close: () => void }) {
  return (
    <Modal title="About Veyra" onClose={close} width={520}>
      <AboutBody />
    </Modal>
  );
}

function ShareDialog({ close }: { close: () => void }) {
  const lan = useSettings((s) => s.lanEnabled);
  const [peers, setPeers] = useState<LanPeer[]>([]);
  const [tab, setTab] = useState<'package' | 'lan' | 'github'>('package');
  useEffect(() => {
    if (!lan) return;
    void window.veyra.share.lanPeers().then(setPeers).catch(() => {});
    return window.veyra.share.onLanEvent((e) => {
      if (e.type === 'peers') setPeers(e.peers);
    });
  }, [lan]);
  const path = useEditor((s) => s.projectPath);
  return (
    <Modal title="Share and transfer" onClose={close} width={560}>
      <Segmented value={tab} onChange={setTab} options={[{ value: 'package', label: 'Package' }, { value: 'lan', label: 'Nearby devices' }, { value: 'github', label: 'GitHub' }]} />
      {tab === 'package' && (
        <div className="share-body">
          <p className="dlg-p">A package is a single file you can move by USB drive, AirDrop, email or any cloud service. Open it on another computer to continue editing.</p>
          <div className="dlg-actions">
            <Button icon="export" onClick={() => void exportPackage(false)}>
              Project only
            </Button>
            <Button icon="film" onClick={() => void exportPackage(true)}>
              Project and media
            </Button>
          </div>
          <p className="form-help">“Project only” is small; the other device relinks media it already has. “Project and media” copies every file the project uses.</p>
        </div>
      )}
      {tab === 'lan' && (
        <div className="share-body">
          {!lan ? (
            <>
              <p className="dlg-p">Turn on local network sharing to send projects directly to Veyra on another computer on this network.</p>
              <Button onClick={() => setSettings({ lanEnabled: true })}>Turn on</Button>
            </>
          ) : peers.length === 0 ? (
            <p className="dlg-p muted">Looking for Veyra on this network. The other computer needs local network sharing turned on in Settings, Sync.</p>
          ) : (
            <div className="dlg-list">
              {peers.map((p) => (
                <div key={p.id} className="dlg-list-row">
                  <Icon name="share" size={14} />
                  <span className="grow">
                    {p.name} <span className="muted">{p.platform}</span>
                  </span>
                  <Button small onClick={() => void sendToPeer(p, false)}>
                    Send project
                  </Button>
                  <Button small variant="ghost" onClick={() => void sendToPeer(p, true)}>
                    With media
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {tab === 'github' && <GitHubShare path={path} />}
    </Modal>
  );
}

function GitHubShare({ path }: { path: string | null }) {
  const [gh, setGh] = useState<GitHubAccount | null | undefined>(undefined);
  const [list, setList] = useState<{ name: string; path: string; updatedAt: string }[] | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void window.veyra.share.githubStatus().then((a) => {
      setGh(a);
      if (a) void window.veyra.share.githubList().then(setList).catch(() => setList([]));
    });
  }, []);
  if (gh === undefined) return <p className="dlg-p muted">Checking…</p>;
  if (!gh)
    return (
      <div className="share-body">
        <p className="dlg-p">Sign in with GitHub in Settings to keep projects in a private repository in your own account and open them on any device.</p>
        <Button onClick={() => useEditor.setState({ dialog: { kind: 'settings', tab: 'sync' } })}>Open sync settings</Button>
      </div>
    );
  return (
    <div className="share-body">
      <div className="dlg-actions">
        <Button
          icon="cloud"
          disabled={busy || !path}
          onClick={async () => {
            if (!path) return;
            setBusy(true);
            try {
              const { serializeProject } = await import('@core/serialize');
              await save();
              const r = await window.veyra.share.githubPush({ projectPath: path, projectName: store.state.name, json: serializeProject(store.state) });
              toast('Project uploaded to your private repository', 'ok', { label: 'View', run: () => void window.veyra.app.openExternal(r.url) });
              setList(await window.veyra.share.githubList());
            } catch (e) {
              toast(`Upload failed: ${(e as Error).message}`, 'error');
            }
            setBusy(false);
          }}
        >
          Upload this project
        </Button>
        {!path && <span className="muted">Save the project first.</span>}
      </div>
      <h3>In your account</h3>
      {list == null ? (
        <p className="muted">Loading…</p>
      ) : list.length === 0 ? (
        <p className="muted">No projects uploaded yet.</p>
      ) : (
        <div className="dlg-list">
          {list.map((p) => (
            <div key={p.path} className="dlg-list-row">
              <Icon name="cloud" size={14} />
              <span className="grow">
                {p.name} <span className="muted">{new Date(p.updatedAt).toLocaleString()}</span>
              </span>
              <Button
                small
                onClick={async () => {
                  const [dest] = await window.veyra.dialog.openFiles({ title: 'Choose where to save the project', directory: true });
                  if (!dest) return;
                  try {
                    const file = await window.veyra.share.githubPull({ path: p.path, destination: dest });
                    await openProject(file);
                  } catch (e) {
                    toast(`Download failed: ${(e as Error).message}`, 'error');
                  }
                }}
              >
                Open
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
