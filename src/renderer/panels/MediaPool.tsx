/** Media pool: bins, clips and sequences. Import, organize, preview and drag to the timeline. */
import { useMemo, useRef, useState, useEffect } from 'react';
import type { Bin, MediaItem, Sequence } from '@core/model';
import { formatDuration, rateLabel, FLICKS } from '@core/time';
import { createBin } from '@core/factory';
import { duplicateSequence } from '@core/timeline';
import { act, store, useProject } from '../state/project';
import { editor, useEditor } from '../state/editor';
import { source } from '../services/transport';
import * as E from '../services/edit';
import { createProxy, ensurePlayable, importMedia, mediaUsage, MEDIA_FILTERS, codecLabel } from '../services/media';
import { relinkManually } from '../services/relink';
import { transcribeMedia } from '../services/transcribe';
import { settings } from '../state/settings';
import { IconButton, contextMenu, cx, Empty, Button, Segmented, type MenuItem } from '../ui/controls';
import { Icon } from '../ui/Icon';
import { thumbAt, onCacheUpdate } from './timeline/cache';
import { dragState } from './timeline/Timeline';
import { LABELS } from './timeline/draw';
import { keysFor } from '../services/commands';
import { editImageInPhoto } from '../services/roundtrip';
import { openSceneDialog } from '../services/scenes';

type Entry = { kind: 'bin'; bin: Bin } | { kind: 'media'; m: MediaItem } | { kind: 'seq'; s: Sequence };

export function MediaPool({ tabs }: { tabs?: React.ReactNode } = {}) {
  const rootId = useProject((p) => p.rootBinId);
  const [binId, setBinId] = useState<string>(rootId);
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<'grid' | 'list'>('grid');
  const [over, setOver] = useState(false);
  const bins = useProject((p) => p.bins);
  const media = useProject((p) => p.media);
  const seqs = useProject((p) => p.sequences);
  const activeSeq = useProject((p) => p.activeSequenceId);
  const sel = useEditor((s) => s.mediaSelection);
  const offline = useEditor((s) => s.offline);
  const jobs = useEditor((s) => s.jobs);
  const [renaming, setRenaming] = useState<string | null>(null);
  // Items dragged inside the pool (media, sequences, bins) and the bin under the pointer.
  const poolDrag = useRef<string[] | null>(null);
  const [dropBin, setDropBin] = useState<string | null>(null);
  const [, force] = useState(0);
  useEffect(() => onCacheUpdate(() => force((x) => x + 1)), []);
  useEffect(() => {
    if (!bins[binId]) setBinId(rootId);
  }, [bins, binId, rootId]);

  const entries = useMemo<Entry[]>(() => {
    const q = query.trim().toLowerCase();
    const out: Entry[] = [];
    if (q) {
      for (const m of Object.values(media)) if (m.name.toLowerCase().includes(q) || m.tags.some((t) => t.toLowerCase().includes(q))) out.push({ kind: 'media', m });
      for (const s of Object.values(seqs)) if (s.name.toLowerCase().includes(q)) out.push({ kind: 'seq', s });
      return out;
    }
    for (const b of Object.values(bins)) if (b.parentId === binId) out.push({ kind: 'bin', bin: b });
    for (const s of Object.values(seqs)) if ((s.binId ?? rootId) === binId || (!bins[s.binId] && binId === rootId)) out.push({ kind: 'seq', s });
    for (const m of Object.values(media)) if (m.binId === binId || (!bins[m.binId] && binId === rootId)) out.push({ kind: 'media', m });
    const name = (e: Entry) => (e.kind === 'bin' ? e.bin.name : e.kind === 'seq' ? e.s.name : e.m.name);
    const rank = (e: Entry) => (e.kind === 'bin' ? 0 : e.kind === 'seq' ? 1 : 2);
    return out.sort((a, b) => rank(a) - rank(b) || name(a).localeCompare(name(b), undefined, { numeric: true }));
  }, [bins, media, seqs, binId, query, rootId]);

  const mediaIds = entries.filter((e) => e.kind === 'media').map((e) => (e as { m: MediaItem }).m.id);
  const lastClicked = useRef<string | null>(null);
  const clickMedia = (id: string, e: React.MouseEvent) => {
    let next: string[];
    if (e.shiftKey && lastClicked.current) {
      const a = mediaIds.indexOf(lastClicked.current);
      const b = mediaIds.indexOf(id);
      next = a >= 0 && b >= 0 ? mediaIds.slice(Math.min(a, b), Math.max(a, b) + 1) : [id];
    } else if (e.ctrlKey || e.metaKey) next = sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id];
    else next = [id];
    lastClicked.current = id;
    useEditor.setState({ mediaSelection: next, inspectorMediaId: id });
  };

  const openMedia = (m: MediaItem) => {
    if (!m.decodable && !m.optimized) void ensurePlayable(m.id);
    source.loadSource(m);
    useEditor.setState({ activeViewer: 'source' });
  };

  const importInto = async () => {
    const paths = await window.veyra.dialog.openFiles({ title: 'Import media', filters: MEDIA_FILTERS, multi: true });
    if (paths.length) await importMedia(paths, binId);
  };

  const newBin = () => {
    const b = createBin('New bin', binId);
    act('New bin', (p) => void (p.bins[b.id] = b));
    setRenaming(b.id);
  };

  /** Bin `id` is `target` or contains it, so `target` can't become its parent. */
  const contains = (id: string, target: string): boolean => {
    for (let b: Bin | undefined = bins[target]; b; b = b.parentId ? bins[b.parentId] : undefined) if (b.id === id) return true;
    return false;
  };
  const moveToBin = (ids: string[], target: string) => {
    const movable = ids.filter((id) => !bins[id] || !contains(id, target));
    if (!movable.length || !bins[target]) return;
    act(movable.length === 1 ? 'Move to bin' : `Move ${movable.length} items to bin`, (p) => {
      for (const id of movable) {
        if (p.media[id]) p.media[id].binId = target;
        else if (p.sequences[id]) p.sequences[id].binId = target;
        else if (p.bins[id]) p.bins[id].parentId = target;
      }
    });
  };
  const binPath = (b: Bin): string => {
    const names: string[] = [];
    for (let x: Bin | undefined = b; x; x = x.parentId ? bins[x.parentId] : undefined) names.unshift(x.parentId ? x.name : 'Project');
    return names.join(' / ');
  };
  /** "Move to" submenu for items `ids`, which currently sit in bin `here`. */
  const moveMenu = (ids: string[], here: string): MenuItem => {
    const targets = Object.values(bins)
      .filter((b) => b.id !== here && !ids.some((id) => bins[id] && contains(id, b.id)))
      .map((b) => ({ b, path: binPath(b) }))
      .sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
    return { label: 'Move to', disabled: !targets.length, submenu: targets.map(({ b, path }) => ({ label: path, run: () => moveToBin(ids, b.id) })) };
  };
  const startPoolDrag = (e: React.DragEvent, ids: string[]) => {
    poolDrag.current = ids;
    e.dataTransfer.setData('application/x-veyra-pool', JSON.stringify(ids));
    e.dataTransfer.effectAllowed = e.dataTransfer.effectAllowed === 'copy' ? 'copyMove' : 'move';
  };
  const endPoolDrag = () => {
    poolDrag.current = null;
    setDropBin(null);
  };
  /** Drop handlers that make an element accept pool items into bin `target`. */
  const binDrop = (target: string) => ({
    onDragOver: (e: React.DragEvent) => {
      const ids = poolDrag.current;
      if (!ids || ids.every((id) => id === target || (bins[id] && contains(id, target)))) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      if (dropBin !== target) setDropBin(target);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node) && dropBin === target) setDropBin(null);
    },
    onDrop: (e: React.DragEvent) => {
      const ids = poolDrag.current;
      if (!ids) return;
      e.preventDefault();
      e.stopPropagation();
      moveToBin(ids, target);
      endPoolDrag();
    },
  });

  const removeMedia = async (ids: string[]) => {
    const used = ids.reduce((n, id) => n + mediaUsage(store.state, id), 0);
    if (used) {
      const c = await window.veyra.dialog.message({ type: 'warning', message: `Remove ${ids.length === 1 ? `“${store.state.media[ids[0]].name}”` : `${ids.length} items`} from the project?`, detail: `${used} clip${used === 1 ? ' uses' : 's use'} this media. Clips of it are removed from sequences, and compositions that show it lose it. Files on disk are not touched.`, buttons: ['Remove', 'Cancel'], defaultId: 1, cancelId: 1 });
      if (c !== 0) return;
    }
    act(ids.length === 1 ? 'Remove media' : `Remove ${ids.length} media items`, (p) => {
      for (const id of ids) {
        delete p.media[id];
        for (const s of Object.values(p.sequences))
          for (const c of Object.values(s.clips)) {
            if (c.mediaId === id) delete s.clips[c.id];
            // Compositions that showed it keep their node, now empty.
            else for (const n of Object.values(c.video?.comp?.nodes ?? {})) if (n.type === 'media' && n.params.media?.value === id) n.params.media.value = '';
          }
      }
    });
    if (editor().source.mediaId && ids.includes(editor().source.mediaId!)) source.loadSource(null);
    useEditor.setState({ mediaSelection: [] });
  };

  const menuFor = (e: React.MouseEvent, entry: Entry | null) => {
    const k = (id: string) => keysFor(id)[0];
    if (!entry) {
      contextMenu(e, [
        { label: 'Import media…', keys: k('file.import'), run: () => void importInto() },
        { label: 'New bin', run: newBin },
        { label: 'New sequence', keys: k('seq.new'), run: () => E.newSequence() },
      ]);
      return;
    }
    if (entry.kind === 'bin') {
      const b = entry.bin;
      contextMenu(e, [
        { label: 'Open', run: () => setBinId(b.id) },
        { label: 'Rename', run: () => setRenaming(b.id) },
        moveMenu([b.id], b.parentId ?? rootId),
        { separator: true },
        {
          label: 'Delete bin',
          danger: true,
          run: () =>
            act('Delete bin', (p) => {
              // contents move up to the parent bin; nothing is lost
              const parent = b.parentId ?? p.rootBinId;
              for (const m of Object.values(p.media)) if (m.binId === b.id) m.binId = parent;
              for (const s of Object.values(p.sequences)) if (s.binId === b.id) s.binId = parent;
              for (const x of Object.values(p.bins)) if (x.parentId === b.id) x.parentId = parent;
              delete p.bins[b.id];
            }),
        },
      ]);
      return;
    }
    if (entry.kind === 'seq') {
      const s = entry.s;
      contextMenu(e, [
        { label: 'Open in timeline', run: () => E.openSequence(s.id) },
        { label: 'Rename', run: () => setRenaming(s.id) },
        { label: 'Sequence settings…', run: () => useEditor.setState({ dialog: { kind: 'sequenceSettings', sequenceId: s.id } }) },
        moveMenu([s.id], bins[s.binId] ? s.binId : rootId),
        {
          label: 'Duplicate',
          run: () =>
            act('Duplicate sequence', (p) => {
              const copy = duplicateSequence(store.state.sequences[s.id]);
              p.sequences[copy.id] = copy;
            }),
        },
        { separator: true },
        {
          label: 'Delete sequence',
          danger: true,
          run: async () => {
            const c = await window.veyra.dialog.message({ type: 'warning', message: `Delete sequence “${s.name}”?`, detail: 'You can undo this, and earlier versions stay in version history.', buttons: ['Delete', 'Cancel'], defaultId: 1, cancelId: 1 });
            if (c !== 0) return;
            act('Delete sequence', (p) => {
              delete p.sequences[s.id];
              if (p.activeSequenceId === s.id) p.activeSequenceId = Object.keys(p.sequences)[0] ?? null;
            });
          },
        },
      ]);
      return;
    }
    const m = entry.m;
    if (!sel.includes(m.id)) useEditor.setState({ mediaSelection: [m.id], inspectorMediaId: m.id });
    const ids = sel.includes(m.id) ? sel : [m.id];
    const items: MenuItem[] = [
      { label: 'Open in source viewer', run: () => openMedia(m) },
      { label: 'Insert into timeline', keys: k('edit.insert'), run: () => E.editMedia(ids, 'insert') },
      { label: 'Overwrite into timeline', keys: k('edit.overwrite'), run: () => E.editMedia(ids, 'overwrite') },
      { label: 'Append to timeline', run: () => E.editMedia(ids, 'append') },
      { label: 'New sequence from clip', run: () => { E.newSequence(m.name, m); E.editMedia(ids, 'overwrite', 0); } },
      { separator: true },
      { label: m.proxy ? 'Rebuild proxy' : 'Create proxy', disabled: m.kind !== 'video', run: () => ids.forEach((id) => void createProxy(id)) },
      { label: 'Use proxy for playback', disabled: !m.proxy, checked: store.state.settings.useProxies, run: () => act('Toggle proxies', (p) => void (p.settings.useProxies = !p.settings.useProxies)) },
      {
        label: m.transcript ? 'Show transcript' : 'Transcribe',
        disabled: !m.audio,
        run: () => {
          openMedia(m);
          useEditor.setState({ leftTab: 'transcript' });
          if (!m.transcript) void transcribeMedia(m.id, settings().transcribeModel, settings().transcribeLanguage);
        },
      },
      { label: 'Rename', run: () => setRenaming(m.id) },
      moveMenu(ids, bins[m.binId] ? m.binId : rootId),
      {
        label: 'Label',
        submenu: (Object.keys(LABELS) as (keyof typeof LABELS)[]).map((l) => ({ label: l === 'none' ? 'None' : l[0].toUpperCase() + l.slice(1), checked: m.label === l, run: () => act('Label media', (p) => { for (const id of ids) p.media[id].label = l; }) })),
      },
      ...(m.kind === 'image' ? [{ label: 'Edit in photo mode', run: () => void editImageInPhoto(m.id) }] : []),
      ...(m.kind === 'video' ? [{ label: 'Detect scenes…', run: () => openSceneDialog({ kind: 'media', mediaId: m.id }) }] : []),
      { separator: true },
      { label: 'Show file', run: () => void window.veyra.app.showItemInFolder(m.path) },
      {
        label: 'Relink…',
        run: async () => {
          const [p] = await window.veyra.dialog.openFiles({ title: `Locate ${m.name}`, filters: MEDIA_FILTERS });
          if (p) await relinkManually(m.id, p);
        },
      },
      { separator: true },
      { label: ids.length > 1 ? `Remove ${ids.length} items` : 'Remove from project', danger: true, keys: 'Delete', run: () => void removeMedia(ids) },
    ];
    contextMenu(e, items);
  };

  const crumbs: Bin[] = [];
  for (let b: Bin | undefined = bins[binId]; b; b = b.parentId ? bins[b.parentId] : undefined) crumbs.unshift(b);

  const commitRename = (id: string, name: string) => {
    setRenaming(null);
    const n = name.trim();
    if (!n) return;
    act('Rename', (p) => {
      if (p.media[id]) p.media[id].name = n;
      else if (p.bins[id]) p.bins[id].name = n;
      else if (p.sequences[id]) p.sequences[id].name = n;
    });
  };

  return (
    <div
      className={cx('panel media-pool', over && 'drop-over')}
      tabIndex={-1}
      onPointerDown={() => useEditor.setState({ focus: 'media' })}
      onKeyDown={(e) => {
        if ((e.target as HTMLElement).tagName === 'INPUT') return;
        if ((e.key === 'Delete' || e.key === 'Backspace') && sel.length) {
          e.preventDefault();
          e.stopPropagation();
          void removeMedia(sel);
        } else if (e.key === 'Enter' && sel.length === 1 && media[sel[0]]) {
          e.stopPropagation();
          openMedia(media[sel[0]]);
        } else if (e.key === 'F2' && sel.length === 1) setRenaming(sel[0]);
      }}
      onDragOver={(e) => {
        if (dragState.media || poolDrag.current) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setOver(false);
      }}
      onDrop={(e) => {
        setOver(false);
        if (dragState.media || poolDrag.current || !e.dataTransfer.files.length) return;
        e.preventDefault();
        void importMedia([...e.dataTransfer.files].map((f) => window.veyra.fs.pathForFile(f)), binId);
      }}
    >
      <div className="panel-head">
        {tabs ?? <span className="panel-title">Media</span>}
        <span className="grow" />
        <IconButton icon="import" tip="Import media" keys={keysFor('file.import')[0]} onClick={() => void importInto()} />
        <IconButton icon="folder" tip="New bin" onClick={newBin} />
        <Segmented
          value={mode}
          onChange={setMode}
          options={[
            { value: 'grid', icon: 'grid', tip: 'Thumbnails' },
            { value: 'list', icon: 'list', tip: 'List' },
          ]}
        />
      </div>
      <div className="pool-bar">
        <div className="pool-search">
          <Icon name="search" size={14} />
          <input className="field" placeholder="Search media" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') setQuery(''); }} spellCheck={false} />
        </div>
        {!query && crumbs.length > 1 && (
          <div className="crumbs">
            {crumbs.map((b, i) => (
              <span key={b.id}>
                {i > 0 && <Icon name="chevronRight" size={10} />}
                <button type="button" className={cx(i === crumbs.length - 1 && 'cur', dropBin === b.id && 'drop-target')} onClick={() => setBinId(b.id)} {...binDrop(b.id)}>
                  {b.parentId ? b.name : 'Project'}
                </button>
              </span>
            ))}
          </div>
        )}
      </div>
      <div className={cx('pool-items', mode)} onClick={(e) => e.target === e.currentTarget && useEditor.setState({ mediaSelection: [] })} onContextMenu={(e) => e.target === e.currentTarget && menuFor(e, null)}>
        {entries.length === 0 && (
          <Empty icon="film" title={query ? 'Nothing matches' : 'No media yet'}>
            {!query && (
              <>
                Drop files or folders here, or
                <div>
                  <Button icon="import" onClick={() => void importInto()}>
                    Import media
                  </Button>
                </div>
              </>
            )}
          </Empty>
        )}
        {mode === 'list' && entries.length > 0 && (
          <div className="pool-row head">
            <span className="c-name">Name</span>
            <span className="c-dur">Duration</span>
            <span className="c-fmt">Format</span>
            <span className="c-rate">Rate</span>
          </div>
        )}
        {entries.map((en) => {
          if (en.kind === 'bin')
            return (
              <div
                key={en.bin.id}
                className={cx('pool-item bin', mode, dropBin === en.bin.id && 'drop-target')}
                draggable={renaming !== en.bin.id}
                onDragStart={(e) => startPoolDrag(e, [en.bin.id])}
                onDragEnd={endPoolDrag}
                {...binDrop(en.bin.id)}
                onDoubleClick={() => setBinId(en.bin.id)}
                onContextMenu={(e) => menuFor(e, en)}
                onClick={() => mode === 'list' && setBinId(en.bin.id)}
              >
                {mode === 'grid' ? (
                  <div className="thumb folder">
                    <Icon name="folder" size={22} />
                  </div>
                ) : (
                  <Icon name="folder" size={14} />
                )}
                <Name id={en.bin.id} name={en.bin.name} renaming={renaming === en.bin.id} onCommit={commitRename} />
              </div>
            );
          if (en.kind === 'seq')
            return (
              <div
                key={en.s.id}
                className={cx('pool-item seq', mode, activeSeq === en.s.id && 'active')}
                draggable={renaming !== en.s.id}
                onDragStart={(e) => startPoolDrag(e, [en.s.id])}
                onDragEnd={endPoolDrag}
                onDoubleClick={() => E.openSequence(en.s.id)}
                onContextMenu={(e) => menuFor(e, en)}
                data-tip={`${en.s.settings.width}×${en.s.settings.height}, ${rateLabel(en.s.settings.frameRate)} fps`}
              >
                {mode === 'grid' ? (
                  <div className="thumb seqthumb">
                    <Icon name="layers" size={22} />
                    <span className="dur tnum">{formatDuration(Object.values(en.s.clips).reduce((a, c) => Math.max(a, c.start + c.duration), 0))}</span>
                  </div>
                ) : (
                  <Icon name="layers" size={14} />
                )}
                <Name id={en.s.id} name={en.s.name} renaming={renaming === en.s.id} onCommit={commitRename} />
                {mode === 'list' && (
                  <>
                    <span className="c-dur tnum">{formatDuration(Object.values(en.s.clips).reduce((a, c) => Math.max(a, c.start + c.duration), 0))}</span>
                    <span className="c-fmt">
                      {en.s.settings.width}×{en.s.settings.height}
                    </span>
                    <span className="c-rate tnum">{rateLabel(en.s.settings.frameRate)}</span>
                  </>
                )}
              </div>
            );
          const m = en.m;
          const isOff = offline.includes(m.id);
          const converting = Object.values(jobs).some((j) => j.state === 'running' && j.label.endsWith(m.name) && j.label.startsWith('Optimizing'));
          const status = isOff ? 'Offline' : !m.decodable && !m.optimized ? (converting ? 'Converting' : 'Needs conversion') : null;
          return (
            <div
              key={m.id}
              className={cx('pool-item', mode, sel.includes(m.id) && 'selected', isOff && 'offline')}
              draggable={!isOff}
              onDragStart={(e) => {
                const ids = sel.includes(m.id) ? sel : [m.id];
                dragState.media = ids;
                e.dataTransfer.setData('application/x-veyra-media', JSON.stringify(ids));
                e.dataTransfer.effectAllowed = 'copy';
                startPoolDrag(e, ids);
              }}
              onDragEnd={() => {
                setTimeout(() => (dragState.media = null), 0);
                endPoolDrag();
              }}
              onClick={(e) => clickMedia(m.id, e)}
              onDoubleClick={() => openMedia(m)}
              onContextMenu={(e) => menuFor(e, en)}
            >
              {mode === 'grid' ? <MediaThumb m={m} status={status} /> : <Icon name={m.kind === 'audio' ? 'wave' : m.kind === 'image' ? 'image' : 'film'} size={14} />}
              <Name id={m.id} name={m.name} renaming={renaming === m.id} onCommit={commitRename} label={m.label} />
              {mode === 'list' && (
                <>
                  <span className="c-dur tnum">{m.kind === 'image' ? 'Still' : formatDuration(m.duration)}</span>
                  <span className={cx('c-fmt', status && 'warn')}>{status ?? (m.video ? `${m.video.width}×${m.video.height} ${codecLabel(m.video.codec)}` : `${codecLabel(m.audio?.codec)}${m.audio ? `, ${m.audio.sampleRate / 1000} kHz` : ''}`)}</span>
                  <span className="c-rate tnum">{m.video && m.kind === 'video' ? `${rateLabel(m.video.frameRate)}${m.video.vfr ? ' VFR' : ''}` : ''}</span>
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Name({ id, name, renaming, onCommit, label }: { id: string; name: string; renaming: boolean; onCommit: (id: string, n: string) => void; label?: string }) {
  if (renaming)
    return (
      <input
        className="field pool-rename"
        autoFocus
        defaultValue={name}
        onFocus={(e) => e.target.select()}
        onClick={(e) => e.stopPropagation()}
        onBlur={(e) => onCommit(id, e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') onCommit(id, name);
        }}
      />
    );
  return (
    <span className="pool-name" title={name}>
      {label && label !== 'none' && <i className="label-dot" style={{ background: LABELS[label as keyof typeof LABELS] }} />}
      {name}
    </span>
  );
}

/** Thumbnail with hover-scrub: moving across it previews the clip. */
function MediaThumb({ m, status }: { m: MediaItem; status: string | null }) {
  const [hoverX, setHoverX] = useState<number | null>(null);
  const ref = useRef<HTMLCanvasElement>(null);
  const durSec = m.duration / FLICKS;
  const at = hoverX != null ? hoverX * durSec : Math.min(durSec * 0.15, 2);
  const step = hoverX != null ? Math.max(durSec / 30, 1 / 30) : 1;
  const bmp = m.kind !== 'audio' ? thumbAt(m, at, step) : null;
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const g = c.getContext('2d')!;
    g.clearRect(0, 0, c.width, c.height);
    if (bmp) {
      const s = Math.min(c.width / bmp.width, c.height / bmp.height);
      const w = bmp.width * s;
      const h = bmp.height * s;
      g.drawImage(bmp, (c.width - w) / 2, (c.height - h) / 2, w, h);
    }
  });
  return (
    <div
      className="thumb"
      onPointerMove={(e) => {
        if (m.kind !== 'video') return;
        const r = e.currentTarget.getBoundingClientRect();
        setHoverX(Math.max(0, Math.min(0.999, (e.clientX - r.left) / r.width)));
      }}
      onPointerLeave={() => setHoverX(null)}
    >
      {m.kind === 'audio' ? <Icon name="wave" size={22} /> : <canvas ref={ref} width={192} height={108} />}
      {hoverX != null && <div className="thumb-scrub" style={{ left: `${hoverX * 100}%` }} />}
      {m.kind !== 'image' && <span className="dur tnum">{formatDuration(m.duration)}</span>}
      {m.proxy && <span className="badge-proxy">P</span>}
      {status && (
        <span className="thumb-status">
          <Icon name="warn" size={12} /> {status}
        </span>
      )}
    </div>
  );
}


