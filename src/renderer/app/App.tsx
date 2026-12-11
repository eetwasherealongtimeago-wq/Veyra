/** Application shell: title bar, layouts, status bar, toasts and dialogs. */
import { useEffect, useState, lazy, Suspense } from 'react';
import { useEditor, dismissToast, type Layout } from '../state/editor';
import { useProject, store } from '../state/project';
import { useSettings } from '../state/settings';
import { COMMAND_MAP, menusFor, isMac, keysFor, runCommand, nativeMenuSpec } from '../services/commands';
import { MenuHost, TooltipHost, Split, IconButton, showMenu, cx, type MenuItem } from '../ui/controls';
import { gpuInfo, SOFTWARE_TIP } from '../services/gpu';
import { Icon } from '../ui/Icon';
import { MediaPool } from '../panels/MediaPool';
import { Viewer } from '../panels/Viewer';
import { Timeline } from '../panels/timeline/Timeline';
import { Inspector } from '../panels/Inspector';
import { Meters } from '../panels/Meters';
import { Dialogs } from './Dialogs';
import { CommandPalette } from './CommandPalette';
import { Home } from './Home';
import { PhotoStatus, PhotoWorkspace, PhotoWorkspaces } from '../photo/PhotoWorkspace';
import { useSizes } from './sizes';
import { TranscriptPanel } from '../panels/Transcript';
import logo from '../assets/logo.svg';

const CompositeGraph = lazy(() => import('../panels/Composite').then((m) => ({ default: m.CompositeGraph })));
const CompositeInspector = lazy(() => import('../panels/Composite').then((m) => ({ default: m.CompositeInspector })));
const ColorPanel = lazy(() => import('../panels/Color').then((m) => ({ default: m.ColorPanel })));
const Scopes = lazy(() => import('../panels/Scopes').then((m) => ({ default: m.Scopes })));
const Mixer = lazy(() => import('../panels/Mixer').then((m) => ({ default: m.Mixer })));
const ExportPanel = lazy(() => import('../panels/Export').then((m) => ({ default: m.ExportPanel })));
const ExportQueue = lazy(() => import('../panels/Export').then((m) => ({ default: m.ExportQueue })));

export function App() {
  const layout = useEditor((s) => s.layout);
  const home = useEditor((s) => s.home);
  const photo = useProject((p) => p.mode === 'photo');
  useEffect(() => {
    // keep the native macOS menu in sync with checked/enabled state
    if (!isMac) return;
    let t: ReturnType<typeof setTimeout> | null = null;
    const push = () => {
      if (t) return;
      t = setTimeout(() => {
        t = null;
        window.veyra.app.setMenu(nativeMenuSpec());
      }, 150);
    };
    push();
    const a = store.subscribe(push);
    const b = useEditor.subscribe(push);
    const c = useSettings.subscribe(push);
    return () => {
      a();
      b();
      c();
    };
  }, []);
  return (
    <div className={cx('app', isMac && 'mac')}>
      <TitleBar />
      <main className="workspace">{home ? <Home /> : photo ? <PhotoWorkspace /> : <Workspace layout={layout} />}</main>
      {!home && <StatusBar />}
      <Toasts />
      <Dialogs />
      <CommandPalette />
      <MenuHost />
      <TooltipHost />
    </div>
  );
}

/** Media and Transcript share the left panel of the Edit layout. */
function LeftPanel() {
  const tab = useEditor((s) => s.leftTab);
  const tabs = (
    <div className="panel-tabs" role="tablist">
      {(
        [
          ['media', 'Media'],
          ['transcript', 'Transcript'],
        ] as const
      ).map(([id, label]) => (
        <button key={id} type="button" role="tab" aria-selected={tab === id} className={cx(tab === id && 'on')} onClick={() => useEditor.setState({ leftTab: id })}>
          {label}
        </button>
      ))}
    </div>
  );
  return tab === 'transcript' ? <TranscriptPanel tabs={tabs} /> : <MediaPool tabs={tabs} />;
}

function Workspace({ layout }: { layout: Layout }) {
  const [rows, setRows] = useSizes(`${layout}:rows`, layout === 'audio' ? [0.42, 0.58] : layout === 'color' ? [0.46, 0.38, 0.16] : layout === 'composite' ? [0.8, 0.2] : [0.55, 0.45]);
  const [top, setTop] = useSizes(`${layout}:top`, layout === 'edit' ? [0.22, 0.27, 0.31, 0.2] : layout === 'color' ? [0.62, 0.38] : layout === 'audio' ? [0.4, 0.6] : layout === 'composite' ? [0.76, 0.24] : [0.6, 0.4]);
  const [stack, setStack] = useSizes(`${layout}:stack`, [0.56, 0.44]);
  const [bottom, setBottom] = useSizes(`${layout}:bottom`, [0.94, 0.06]);
  const [cols, setCols] = useSizes(`${layout}:cols`, [0.27, 0.73]);
  const timelineRow = (
    <Split dir="row" sizes={bottom} onSizes={setBottom} min={40}>
      <Timeline />
      <Meters />
    </Split>
  );
  if (layout === 'composite')
    // Viewer over the node graph, the node's settings beside both, a short timeline below.
    return (
      <Split dir="col" sizes={rows} onSizes={setRows}>
        <Split dir="row" sizes={top} onSizes={setTop} min={220}>
          <Split dir="col" sizes={stack} onSizes={setStack} min={140}>
            <Viewer id="program" />
            <Suspense fallback={<div className="panel" />}>
              <CompositeGraph />
            </Suspense>
          </Split>
          <Suspense fallback={<div className="panel" />}>
            <CompositeInspector />
          </Suspense>
        </Split>
        <Timeline />
      </Split>
    );
  if (layout === 'color')
    return (
      <Split dir="col" sizes={rows} onSizes={setRows}>
        <Split dir="row" sizes={top} onSizes={setTop} min={200}>
          <Viewer id="program" />
          <Suspense fallback={<div className="panel" />}>
            <Scopes />
          </Suspense>
        </Split>
        <Suspense fallback={<div className="panel" />}>
          <ColorPanel />
        </Suspense>
        <Timeline />
      </Split>
    );
  if (layout === 'audio')
    return (
      <Split dir="col" sizes={rows} onSizes={setRows}>
        <Split dir="row" sizes={top} onSizes={setTop} min={200}>
          <Viewer id="program" compact />
          <Suspense fallback={<div className="panel" />}>
            <Mixer />
          </Suspense>
        </Split>
        {timelineRow}
      </Split>
    );
  if (layout === 'deliver')
    // Export settings run the full height on the left so the whole form stays in view.
    return (
      <Split dir="row" sizes={cols} onSizes={setCols} min={300}>
        <Suspense fallback={<div className="panel" />}>
          <ExportPanel />
        </Suspense>
        <Split dir="col" sizes={rows} onSizes={setRows}>
          <Split dir="row" sizes={top} onSizes={setTop} min={260}>
            <Viewer id="program" />
            <Suspense fallback={<div className="panel" />}>
              <ExportQueue />
            </Suspense>
          </Split>
          <Timeline />
        </Split>
      </Split>
    );
  return (
    <Split dir="col" sizes={rows} onSizes={setRows}>
      <Split dir="row" sizes={top} onSizes={setTop} min={160}>
        <LeftPanel />
        <Viewer id="source" />
        <Viewer id="program" />
        <Inspector />
      </Split>
      {timelineRow}
    </Split>
  );
}

const LAYOUTS: { value: Layout; label: string; cmd: string }[] = [
  { value: 'edit', label: 'Edit', cmd: 'layout.edit' },
  { value: 'composite', label: 'Composite', cmd: 'layout.composite' },
  { value: 'color', label: 'Color', cmd: 'layout.color' },
  { value: 'audio', label: 'Audio', cmd: 'layout.audio' },
  { value: 'deliver', label: 'Deliver', cmd: 'layout.deliver' },
];

function menuItems(ids: (string | '-')[]): MenuItem[] {
  return ids.map((id) => {
    if (id === '-') return { separator: true };
    const c = COMMAND_MAP.get(id)!;
    return { label: c.label, keys: keysFor(id)[0], run: () => runCommand(id), disabled: c.enabled ? !c.enabled() : false, checked: c.checked?.() };
  });
}

function TitleBar() {
  const name = useProject((p) => p.name);
  const layout = useEditor((s) => s.layout);
  const saveState = useEditor((s) => s.saveState);
  const path = useEditor((s) => s.projectPath);
  const home = useEditor((s) => s.home);
  const photo = useProject((p) => p.mode === 'photo');
  const MENUS = menusFor(photo ? 'photo' : 'video');
  const [openMenu, setOpenMenu] = useState<number | null>(null);
  const openAt = (i: number, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    setOpenMenu(i);
    showMenu(menuItems(MENUS[i].items), r.left, r.bottom + 2, { minWidth: 220, onClose: () => setOpenMenu((x) => (x === i ? null : x)) });
  };
  const stateLabel = saveState === 'saving' ? 'Saving…' : saveState === 'error' ? 'Save failed' : saveState === 'unsaved' ? (path ? 'Edited' : 'Not saved yet') : saveState === 'autosaved' ? 'Saved automatically' : path ? 'Saved' : ''; // an untouched new project has nothing to report
  return (
    <header className="titlebar">
      <img className="tb-logo" src={logo} alt="" width={18} height={18} />
      {!isMac && (
        <nav className="tb-menus">
          {MENUS.map((m, i) => (
            <button
              key={m.label}
              type="button"
              className={cx(openMenu === i && 'open')}
              onPointerDown={(e) => {
                e.preventDefault();
                if (openMenu === i) return;
                openAt(i, e.currentTarget);
              }}
              onPointerEnter={(e) => openMenu != null && openMenu !== i && openAt(i, e.currentTarget)}
            >
              {m.label}
            </button>
          ))}
        </nav>
      )}
      <div className="tb-center">
        {!home && (
          <>
            <span className="tb-project" title={path ?? 'Not saved yet'}>
              {name}
            </span>
            <span className={cx('tb-save', saveState)} data-tip={path ?? undefined}>
              {saveState === 'saving' ? <span className="spinner" /> : saveState === 'error' ? <Icon name="warn" size={12} /> : null}
              {stateLabel}
            </span>
          </>
        )}
      </div>
      {!home && (
        <>
          {photo && <BackToVideo />}
          {photo && <PhotoWorkspaces />}
          {!photo && <nav className="tb-layouts" aria-label="Layouts">
            {LAYOUTS.map((l) => (
              <button key={l.value} type="button" className={cx(layout === l.value && 'on')} data-tip={`${l.label} layout\u0000${keysFor(l.cmd)[0] ?? ''}`} onClick={() => useEditor.setState({ layout: l.value })}>
                {l.label}
              </button>
            ))}
          </nav>}
          <IconButton icon="share" tip="Share and transfer" onClick={() => useEditor.setState({ dialog: { kind: 'share' } })} />
        </>
      )}
      <IconButton icon="settings" tip="Settings" keys={keysFor('app.settings')[0]} onClick={() => useEditor.setState({ dialog: { kind: 'settings' } })} />
      {!isMac && <div className="tb-controls-space" />}
    </header>
  );
}

/** A photo opened from a video project goes back to it, saved, with the photo in place. */
function BackToVideo() {
  const origin = useProject((p) => p.origin?.name ?? null);
  if (!origin) return null;
  return (
    <button type="button" className="tb-back" data-tip={`Save the photo and go back to ${origin} with it\u0000${keysFor('photo.back')[0] ?? ''}`} onClick={() => runCommand('photo.back')}>
      <Icon name="chevronLeft" size={14} />
      Back to {origin}
    </button>
  );
}

function StatusBar() {
  const jobs = useEditor((s) => s.jobs);
  const lastSaved = useEditor((s) => s.lastSavedAt);
  const seq = useProject((p) => (p.activeSequenceId ? p.sequences[p.activeSequenceId]?.settings : null));
  const photo = useProject((p) => p.mode === 'photo');
  const [stats, setStats] = useState<{ fps: number; dropped: number; scale: number; playing: boolean } | null>(null);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => {
      tick((x) => x + 1);
      import('../panels/Viewer').then(({ viewerEngine }) => {
        const s = viewerEngine('program')?.stats;
        if (s) setStats({ fps: s.fps, dropped: s.dropped, scale: s.scale, playing: s.playing });
      });
    }, 1000);
    return () => clearInterval(t);
  }, []);
  const list = Object.values(jobs);
  const running = list.filter((j) => j.state === 'running');
  const failed = list.filter((j) => j.state === 'error');
  const ago = lastSaved ? Math.round((Date.now() - lastSaved) / 60000) : null;
  return (
    <footer className="statusbar">
      <button
        type="button"
        className={cx('sb-jobs', failed.length > 0 && 'error')}
        disabled={!list.length}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          showMenu(
            list.map((j) => ({
              label: `${j.label}: ${j.state === 'running' ? (j.progress >= 0 ? `${Math.round(j.progress * 100)} %` : (j.detail ?? 'working')) : j.state === 'error' ? `failed, ${j.detail ?? ''}` : j.state === 'done' ? 'done' : 'cancelled'}`,
              icon: j.state === 'error' ? 'warn' : j.state === 'done' ? 'check' : 'clock',
              submenu: j.state === 'running' && j.cancel ? [{ label: 'Cancel', run: j.cancel }] : undefined,
            })),
            r.left,
            r.top - 8 - list.length * 24,
            { minWidth: 320 },
          );
        }}
      >
        {running.length > 0 ? (
          <>
            <span className="spinner" />
            <span>
              {running[0].label}
              {running[0].progress >= 0 ? ` ${Math.round(running[0].progress * 100)}%` : ''}
              {running.length > 1 ? ` (+${running.length - 1} more)` : ''}
            </span>
            {running[0].progress >= 0 && (
              <span className="sb-progress">
                <i style={{ width: `${running[0].progress * 100}%` }} />
              </span>
            )}
          </>
        ) : failed.length ? (
          <>
            <Icon name="warn" size={12} /> {failed[0].label} failed
          </>
        ) : (
          <span className="muted">No background tasks</span>
        )}
      </button>
      <span className="grow" />
      {stats?.playing && (
        <span className={cx('sb-item tnum', stats.dropped > 0 && 'warn')} data-tip="Playback frame rate and dropped frames">
          {stats.fps.toFixed(1)} fps{stats.dropped > 0 ? `, ${stats.dropped} dropped` : ''}
        </span>
      )}
      {stats && stats.scale < 1 && !photo && (
        <span className="sb-item" data-tip="Preview is rendering at reduced resolution to keep playback smooth">
          {Math.round(stats.scale * 100)}% preview
        </span>
      )}
      {photo && <PhotoStatus />}
      {seq && (
        <span className="sb-item tnum">
          {seq.width}×{seq.height}
          {photo ? ' px' : `, ${(seq.frameRate.num / seq.frameRate.den).toFixed(seq.frameRate.den === 1 ? 0 : 3)} fps`}
        </span>
      )}
      {gpuInfo().software && (
        <span className="sb-item warn" data-tip={SOFTWARE_TIP}>
          Software rendering
        </span>
      )}
      <span className="sb-item">{lastSaved ? (ago === 0 ? 'Saved just now' : `Saved ${ago} min ago`) : 'Recovery journal active'}</span>
    </footer>
  );
}

function Toasts() {
  const toasts = useEditor((s) => s.toasts);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={cx('toast', t.kind)}>
          <Icon name={t.kind === 'error' || t.kind === 'warn' ? 'warn' : t.kind === 'ok' ? 'check' : 'info'} size={14} />
          <span className="toast-text">{t.text}</span>
          {t.action && (
            <button
              type="button"
              className="toast-action"
              onClick={() => {
                dismissToast(t.id);
                t.action!.run();
              }}
            >
              {t.action.label}
            </button>
          )}
          <IconButton icon="close" tip="Dismiss" size={12} onClick={() => dismissToast(t.id)} />
        </div>
      ))}
    </div>
  );
}
