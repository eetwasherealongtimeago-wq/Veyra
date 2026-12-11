/** Source / program viewer: a worker-rendered canvas plus transport controls. */
import { useEffect, useRef, useState } from 'react';
import { EngineClient } from '@engine/client';
import type { ViewState } from '@engine/protocol';
import { formatTimecode, parseTimecode, frameDuration, type Time } from '@core/time';
import { sequenceDuration } from '@core/timeline';
import { useEditor, type ViewerId } from '../state/editor';
import { useProject } from '../state/project';
import { useSettings } from '../state/settings';
import { transports } from '../services/transport';
import * as E from '../services/edit';
import { IconButton, Select, cx, showMenu } from '../ui/controls';
import { Icon } from '../ui/Icon';
import { keysFor, runCommand } from '../services/commands';
import { TransformOverlay } from './TransformOverlay';
import { TrackerOverlay, useActiveTracker } from './TrackerOverlay';
import { useCompUi } from '../state/focus';
import { attachEngine, detachEngine } from '../photo/raster';

const engines: Partial<Record<ViewerId, EngineClient>> = {};
export const viewerEngine = (id: ViewerId) => engines[id] ?? null;

/**
 * A worker-rendered canvas inside `holder` for viewer `id`, alive as long as the component. The
 * program viewer also receives photo rasters. Returns where the frame is drawn (device pixels).
 */
export function useEngineCanvas(id: ViewerId, holder: React.RefObject<HTMLDivElement | null>) {
  const tr = transports[id];
  const [rect, setRect] = useState({ x: 0, y: 0, w: 0, h: 0 });
  const [size, setSize] = useState({ w: 0, h: 0 });
  // One canvas + worker per viewer for the lifetime of the panel.
  useEffect(() => {
    const host = holder.current!;
    const canvas = document.createElement('canvas');
    canvas.className = 'viewer-canvas';
    host.prepend(canvas);
    const client = new EngineClient(canvas, id);
    engines[id] = client;
    tr.attach(client);
    // Photo layers and masks: the canvas gets every raster, and every change to one.
    if (id === 'program') attachEngine(client);
    client.onFrameRect = (r) => setRect(r);
    client.onOffline = () => {};
    const ro = new ResizeObserver(() => {
      const r = host.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      canvas.style.width = `${r.width}px`;
      canvas.style.height = `${r.height}px`;
      client.resize(Math.max(1, Math.round(r.width * dpr)), Math.max(1, Math.round(r.height * dpr)));
      setSize({ w: r.width, h: r.height });
    });
    ro.observe(host);
    return () => {
      ro.disconnect();
      if (id === 'program') detachEngine(client);
      tr.detach(client);
      client.dispose();
      if (engines[id] === client) delete engines[id];
      canvas.remove();
    };
  }, [id, tr, holder]);
  return { rect, size };
}

/** `photo`: a still canvas for photo projects, without the scrubber, transport or playback settings. */
export function Viewer({ id, compact, photo }: { id: ViewerId; compact?: boolean; photo?: boolean }) {
  const tr = transports[id];
  const wrap = useRef<HTMLDivElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const active = useEditor((s) => s.activeViewer === id);
  const quality = useSettings((s) => s.previewQuality);
  const [view, setViewState] = useState<Partial<ViewState>>({ zoom: 0, checker: !!photo, zebra: false, channel: 0 });
  const [safe, setSafe] = useState(false);
  const { rect } = useEngineCanvas(id, holder);

  useEffect(() => {
    viewerEngine(id)?.setView({ ...view, quality });
  }, [view, quality, id]);

  const dpr = window.devicePixelRatio || 1;
  return (
    <div ref={wrap} className={cx('panel viewer', active && 'active')} onPointerDown={() => useEditor.setState({ activeViewer: id, focus: id })}>
      <ViewerHeader id={id} view={view} setView={setViewState} safe={safe} setSafe={setSafe} photo={photo} />
      <div className="viewer-stage" ref={holder} onWheel={(e) => {
        if (!e.ctrlKey && !e.metaKey) return;
        const z = view.zoom || rect.w / Math.max(1, tr.sequence()?.settings.width ?? 1) / dpr || 1;
        setViewState((v) => ({ ...v, zoom: Math.min(8, Math.max(0.1, z * (e.deltaY < 0 ? 1.15 : 1 / 1.15))) }));
      }} onDoubleClick={() => setViewState((v) => ({ ...v, zoom: 0, panX: 0, panY: 0 }))}>
        {safe && rect.w > 0 && (
          <div className="safe-guides" style={{ left: rect.x / dpr, top: rect.y / dpr, width: rect.w / dpr, height: rect.h / dpr }}>
            <div className="safe-action" />
            <div className="safe-title" />
          </div>
        )}
        {id === 'program' && <ProgramOverlay rect={rect} />}
        <ViewerEmpty id={id} photo={photo} />
      </div>
      {!photo && <Scrubber id={id} />}
      {!compact && !photo && <TransportBar id={id} />}
    </div>
  );
}

function ViewerEmpty({ id, photo }: { id: ViewerId; photo?: boolean }) {
  const hasSource = useEditor((s) => !!s.source.mediaId);
  const hasClips = useProject((p) => {
    const seq = p.activeSequenceId ? p.sequences[p.activeSequenceId] : null;
    return !!seq && Object.keys(seq.clips).length > 0;
  });
  if (id === 'source' ? hasSource : hasClips) return null;
  return (
    <div className="viewer-empty">
      {photo ? 'Add a layer from the Layers panel, or drop images on it' : id === 'source' ? 'Double-click a clip in Media to view it here' : 'Drag media to the timeline to start editing'}
    </div>
  );
}

function ViewerHeader({ id, view, setView, safe, setSafe, photo }: { id: ViewerId; view: Partial<ViewState>; setView: (f: (v: Partial<ViewState>) => Partial<ViewState>) => void; safe: boolean; setSafe: (b: boolean) => void; photo?: boolean }) {
  const name = useProject((p) => (id === 'program' ? (p.activeSequenceId ? p.sequences[p.activeSequenceId]?.name : null) : null));
  const srcName = useProject((p) => {
    const mid = useEditor.getState().source.mediaId;
    return mid ? p.media[mid]?.name : null;
  });
  useEditor((s) => s.source.mediaId);
  const quality = useSettings((s) => s.previewQuality);
  const zoomOpts = [
    { value: 0, label: 'Fit' },
    { value: 0.25, label: '25%' },
    { value: 0.5, label: '50%' },
    { value: 1, label: '100%' },
    { value: 2, label: '200%' },
  ];
  const z = view.zoom ?? 0;
  return (
    <div className="panel-head">
      <span className="panel-title">{photo ? 'Canvas' : id === 'source' ? 'Source' : 'Program'}</span>
      {!photo && <span className="panel-sub">{id === 'source' ? (srcName ?? '') : (name ?? '')}</span>}
      <span className="grow" />
      <Select value={zoomOpts.some((o) => o.value === z) ? z : -1} options={zoomOpts.some((o) => o.value === z) ? zoomOpts : [...zoomOpts, { value: -1, label: `${Math.round(z * 100)}%` }]} onChange={(v) => v >= 0 && setView((s) => ({ ...s, zoom: v, panX: 0, panY: 0 }))} title="Zoom" />
      {!photo && <Select
        value={quality}
        title="Playback resolution"
        options={[
          { value: 'auto', label: 'Auto' },
          { value: 'full', label: 'Full' },
          { value: 'half', label: '1/2' },
          { value: 'quarter', label: '1/4' },
        ]}
        onChange={(v) => import('../state/settings').then((m) => m.setSettings({ previewQuality: v }))}
      />}
      <IconButton
        icon="more"
        tip="View options"
        onClick={(e) => {
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          showMenu(
            [
              { label: 'Safe margins', checked: safe, run: () => setSafe(!safe) },
              { label: 'Transparency grid', checked: !!view.checker, run: () => setView((s) => ({ ...s, checker: !s.checker })) },
              { label: 'Highlight overexposure', checked: !!view.zebra, run: () => setView((s) => ({ ...s, zebra: !s.zebra })) },
              { separator: true },
              { heading: true, label: 'Channels' },
              ...['RGB', 'Red', 'Green', 'Blue', 'Alpha', 'Luma'].map((l, i) => ({ label: l, checked: (view.channel ?? 0) === i, run: () => setView((s) => ({ ...s, channel: i })) })),
              ...(id === 'program' ? [{ separator: true }, { label: 'Edit frame in photo mode', run: () => runCommand('clip.frameToPhoto') }] : []),
            ],
            r.right - 200,
            r.bottom + 2,
          );
        }}
      />
    </div>
  );
}

/** Mini timeline under the picture: drag to scrub, shows in/out and markers. */
function Scrubber({ id }: { id: ViewerId }) {
  const tr = transports[id];
  const t = useEditor((s) => (id === 'program' ? s.playhead : s.source.t));
  const srcId = useEditor((s) => s.source.mediaId);
  const info = useProject((p) => {
    if (id === 'program') {
      const s = p.activeSequenceId ? p.sequences[p.activeSequenceId] : null;
      if (!s) return null;
      return { dur: sequenceDuration(s), in: s.inPoint, out: s.outPoint, markers: s.markers };
    }
    const m = srcId ? p.media[srcId] : null;
    if (!m) return null;
    return { dur: m.kind === 'image' ? p.settings.stillDuration : m.duration, in: m.inPoint ?? null, out: m.outPoint ?? null, markers: m.markers };
  });
  const ref = useRef<HTMLDivElement>(null);
  if (!info || !info.dur) return <div className="scrubber disabled" />;
  const pct = (x: Time) => `${Math.max(0, Math.min(1, x / info.dur)) * 100}%`;
  const seekAt = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    tr.seek(((clientX - r.left) / r.width) * info.dur, { scrub: true });
  };
  return (
    <div
      ref={ref}
      className="scrubber"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        if (tr.playing) tr.pause();
        const el = ref.current!;
        el.setPointerCapture(e.pointerId);
        seekAt(e.clientX);
        const mv = (ev: PointerEvent) => seekAt(ev.clientX);
        const up = () => {
          el.removeEventListener('pointermove', mv);
          el.removeEventListener('pointerup', up);
        };
        el.addEventListener('pointermove', mv);
        el.addEventListener('pointerup', up);
      }}
    >
      {(info.in != null || info.out != null) && <div className="scrub-range" style={{ left: pct(info.in ?? 0), right: `calc(100% - ${pct(info.out ?? info.dur)})` }} />}
      {info.markers.map((m) => (
        <div key={m.id} className={`scrub-marker label-${m.color}`} style={{ left: pct(m.t) }} />
      ))}
      <div className="scrub-head" style={{ left: pct(t) }} />
    </div>
  );
}

function Timecode({ id }: { id: ViewerId }) {
  const tr = transports[id];
  const t = useEditor((s) => (id === 'program' ? s.playhead : s.source.t));
  useEditor((s) => s.source.mediaId);
  useProject((p) => p.activeSequenceId);
  const display = useSettings((s) => s.timecodeDisplay);
  const [edit, setEdit] = useState<string | null>(null);
  const seq = tr.sequence();
  const rate = seq?.settings.frameRate ?? { num: 30, den: 1 };
  const fmt = (x: Time) => (display === 'frames' ? String(Math.round(x / frameDuration(rate))) : display === 'seconds' ? `${(x / 705_600_000).toFixed(2)}s` : formatTimecode(x, rate));
  if (edit != null)
    return (
      <input
        className="tc tc-edit"
        autoFocus
        value={edit}
        onFocus={(e) => e.target.select()}
        onChange={(e) => setEdit(e.target.value)}
        onBlur={() => setEdit(null)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') {
            const r = parseTimecode(edit, rate);
            if (r) tr.seek(r.relative ? tr.t + r.time : r.time);
            setEdit(null);
          } else if (e.key === 'Escape') setEdit(null);
        }}
      />
    );
  return (
    <button type="button" className="tc" data-tip="Click to type a timecode (+/- for relative)" onClick={() => setEdit(fmt(t))}>
      {fmt(t)}
    </button>
  );
}

function TransportBar({ id }: { id: ViewerId }) {
  const tr = transports[id];
  const rate = useEditor((s) => s.playing[id]);
  const loop = useEditor((s) => s.loop);
  const srcId = useEditor((s) => s.source.mediaId);
  const range = useProject((p) => {
    if (id === 'program') {
      const s = p.activeSequenceId ? p.sequences[p.activeSequenceId] : null;
      return s ? { in: s.inPoint, out: s.outPoint, dur: sequenceDuration(s), rate: s.settings.frameRate } : null;
    }
    const m = srcId ? p.media[srcId] : null;
    return m ? { in: m.inPoint ?? null, out: m.outPoint ?? null, dur: m.kind === 'image' ? p.settings.stillDuration : m.duration, rate: m.video?.frameRate ?? { num: 30, den: 1 } } : null;
  });
  const k = (cmd: string) => keysFor(cmd)[0];
  const durLabel = range ? formatTimecode((range.out ?? range.dur) - (range.in ?? 0), range.rate) : '';
  return (
    <div className="transport">
      <Timecode id={id} />
      <span className="grow" />
      <IconButton icon="markIn" tip="Mark in" keys={k('mark.in')} onClick={() => E.markIn(id)} />
      <IconButton icon="markOut" tip="Mark out" keys={k('mark.out')} onClick={() => E.markOut(id)} />
      <span className="tsep" />
      <IconButton icon="toStart" tip="Go to start" keys={k('play.start')} onClick={() => tr.seek(0)} />
      <IconButton icon="stepBack" tip="Previous frame" keys={k('play.prevFrame')} onClick={() => tr.step(-1)} />
      <IconButton icon={rate !== 0 ? 'pause' : 'play'} tip={rate !== 0 ? 'Pause' : 'Play'} keys={k('play.toggle')} className="play" onClick={() => tr.toggle()} />
      <IconButton icon="stepFwd" tip="Next frame" keys={k('play.nextFrame')} onClick={() => tr.step(1)} />
      <IconButton icon="toEnd" tip="Go to end" keys={k('play.end')} onClick={() => tr.seek(tr.duration() - tr.frameDur())} />
      <IconButton icon="loop" tip="Loop" active={loop} className="accent" onClick={() => useEditor.setState({ loop: !loop })} />
      <span className="tsep" />
      {id === 'source' ? (
        <>
          <IconButton icon="import" tip="Insert into timeline" keys={k('edit.insert')} onClick={() => E.editFromSource('insert')} disabled={!srcId} />
          <IconButton icon="layers" tip="Overwrite into timeline" keys={k('edit.overwrite')} onClick={() => E.editFromSource('overwrite')} disabled={!srcId} />
        </>
      ) : (
        <>
          <IconButton icon="export" tip="Lift in to out" keys={k('edit.lift')} onClick={() => E.liftOrExtract(false)} />
          <IconButton icon="ripple" tip="Extract in to out" keys={k('edit.extract')} onClick={() => E.liftOrExtract(true)} />
        </>
      )}
      <span className="grow" />
      <span className={cx('tc-dur tnum', rate !== 0 && Math.abs(rate) !== 1 && 'shuttle')} data-tip={range?.in != null || range?.out != null ? 'In to out duration' : 'Duration'}>
        {rate !== 0 && Math.abs(rate) !== 1 ? `${rate > 0 ? '▶' : '◀'} ${Math.abs(rate)}×` : durLabel}
      </span>
    </div>
  );
}

export { Icon };

/** On the program viewer: the active tracker's box while one is being edited, otherwise the selected clip's transform. */
function ProgramOverlay({ rect }: { rect: { x: number; y: number; w: number; h: number } }) {
  const tracker = useActiveTracker();
  // A composition node's own image has no clip transform or tracker to draw.
  const nodeShown = useCompUi((s) => s.shown) !== null;
  if (nodeShown) return null;
  return tracker ? <TrackerOverlay rect={rect} /> : <TransformOverlay rect={rect} />;
}
