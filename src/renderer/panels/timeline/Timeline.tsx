/** Timeline panel: toolbar, track headers and the canvas editing surface. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Clip, Sequence, Track } from '@core/model';
import { FLICKS, formatTimecode, frameDuration, snapToFrame, type Time } from '@core/time';
import { clipEnd, makeContext, moveClips, placeClips, razorClips, sequenceDuration, slideClip, slipClip, trimClip, withLinked, fixTransitions, removeTrack, allTracks } from '@core/timeline';
import { uid } from '@core/ids';
import { actSeq, act, store, useProject, useSequence } from '../../state/project';
import { editor, select, useEditor, type Tool } from '../../state/editor';
import { program, source } from '../../services/transport';
import * as E from '../../services/edit';
import { importMedia } from '../../services/media';
import { keysFor, runCommand } from '../../services/commands';
import { editImageInPhoto } from '../../services/roundtrip';
import { openSceneDialog } from '../../services/scenes';
import { IconButton, Select, contextMenu, cx, Slider, type MenuItem } from '../../ui/controls';
import { Icon } from '../../ui/Icon';
import { drawBase, drawOverlay, LABELS, type DrawState } from './draw';
import { hitTest, layoutTracks, nearestRow, rowAt, rowY, timeToX, xToTime, RULER_H, DIVIDER_H, type Layout, type View, type Row } from './geometry';
import { onCacheUpdate } from './cache';
import { TRANSITIONS } from '@core/effects';

/** Media ids being dragged from the media pool (dataTransfer can't be read during dragover). */
export const dragState: { media: string[] | null } = { media: null };

const HEADER_W = 172;
/** Per-sequence view. autoY: the user hasn't scrolled vertically, so keep the V/A divider in view on resize. */
const views = new Map<string, { pxPerSec: number; scrollSec: number; scrollY: number; autoY: boolean }>();

export function Timeline() {
  const seq = useSequence();
  return (
    <div className="panel timeline" onPointerDown={() => useEditor.setState({ focus: 'timeline', activeViewer: 'program' })}>
      <TimelineToolbar seq={seq} />
      {seq ? <TimelineBody key={seq.id} seq={seq} /> : <NoSequence />}
    </div>
  );
}

function NoSequence() {
  const [over, setOver] = useState(false);
  return (
    <div
      className={cx('tl-empty', over && 'over')}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={async (e) => {
        e.preventDefault();
        setOver(false);
        let ids = dragState.media;
        if (!ids?.length && e.dataTransfer.files.length) ids = await importMedia([...e.dataTransfer.files].map((f) => window.veyra.fs.pathForFile(f)));
        if (ids?.length) E.editMedia(ids, 'overwrite', 0);
      }}
    >
      <div className="empty-title">No sequence open</div>
      <div className="empty-body">Drop clips here to create a sequence that matches their format, or create one with set settings.</div>
      <button type="button" className="btn" onClick={() => E.newSequence()}>
        New sequence
      </button>
    </div>
  );
}

const TOOLS: { value: Tool; icon: string; tip: string; cmd: string }[] = [
  { value: 'select', icon: 'select', tip: 'Selection', cmd: 'tool.select' },
  { value: 'trackForward', icon: 'chevronRight', tip: 'Select all clips to the right', cmd: 'tool.trackForward' },
  { value: 'ripple', icon: 'ripple', tip: 'Ripple edit', cmd: 'tool.ripple' },
  { value: 'roll', icon: 'roll', tip: 'Rolling edit', cmd: 'tool.roll' },
  { value: 'slip', icon: 'slip', tip: 'Slip', cmd: 'tool.slip' },
  { value: 'slide', icon: 'slide', tip: 'Slide', cmd: 'tool.slide' },
  { value: 'razor', icon: 'razor', tip: 'Razor', cmd: 'tool.razor' },
  { value: 'hand', icon: 'hand', tip: 'Hand', cmd: 'tool.hand' },
];

function TimelineToolbar({ seq }: { seq: Sequence | null }) {
  const tool = useEditor((s) => s.tool);
  const snapping = useEditor((s) => s.snapping);
  const linked = useEditor((s) => s.linkedSelection);
  const seqs = useProject((p) => Object.values(p.sequences).map((s) => ({ id: s.id, name: s.name })));
  return (
    <div className="panel-head tl-toolbar">
      <span className="panel-title">Timeline</span>
      {seqs.length > 0 && (
        <Select
          className="seq-select"
          value={seq?.id ?? ''}
          options={seqs.map((s) => ({ value: s.id, label: s.name }))}
          onChange={(id) => E.openSequence(id)}
          title="Open sequence"
        />
      )}
      <IconButton icon="plus" tip="New sequence" keys={keysFor('seq.new')[0]} onClick={() => E.newSequence()} />
      <span className="tsep" />
      <div className="toolset" role="toolbar" aria-label="Tools">
        {TOOLS.map((t) => (
          <IconButton key={t.value} icon={t.icon} tip={t.tip} keys={keysFor(t.cmd)[0]} active={tool === t.value} onClick={() => useEditor.setState({ tool: t.value })} />
        ))}
      </div>
      <span className="tsep" />
      <IconButton icon="magnet" tip="Snapping" keys={keysFor('tl.snap')[0]} active={snapping} className="accent" onClick={() => useEditor.setState({ snapping: !snapping })} />
      <IconButton icon="link" tip="Linked selection" active={linked} className="accent" onClick={() => useEditor.setState({ linkedSelection: !linked })} />
      <IconButton icon="marker" tip="Add marker" keys={keysFor('mark.marker')[0]} onClick={E.addMarker} disabled={!seq} />
      <IconButton icon="razor" tip="Split at playhead" keys={keysFor('edit.split')[0]} onClick={() => E.razorAtPlayhead()} disabled={!seq} />
      <IconButton icon="transition" tip="Add cross dissolve at playhead" keys={keysFor('edit.transition')[0]} onClick={() => E.addTransition()} disabled={!seq} />
      <IconButton icon="text" tip="Add title" keys={keysFor('edit.title')[0]} onClick={() => E.addGenerated('text')} />
      <span className="grow" />
      <ZoomControl disabled={!seq} />
    </div>
  );
}

function ZoomControl({ disabled }: { disabled: boolean }) {
  const [z, setZ] = useState(0.5);
  useEffect(() => {
    const on = (e: Event) => setZ((e as CustomEvent<number>).detail);
    window.addEventListener('veyra:tlzoomlevel', on);
    return () => window.removeEventListener('veyra:tlzoomlevel', on);
  }, []);
  const send = (detail: number | { abs: number }) => window.dispatchEvent(new CustomEvent('veyra:tlzoom', { detail }));
  return (
    <div className="tl-zoom">
      <IconButton icon="zoomOut" tip="Zoom out" keys={keysFor('tl.zoomOut')[0]} onClick={() => send(1 / 1.5)} disabled={disabled} />
      <Slider value={z} min={0} max={1} onChange={(v) => send({ abs: v })} style={{ width: 90, flex: 'none' }} disabled={disabled} />
      <IconButton icon="zoom" tip="Zoom in" keys={keysFor('tl.zoomIn')[0]} onClick={() => send(1.5)} disabled={disabled} />
      <IconButton icon="fullscreen" tip="Zoom to fit" keys={keysFor('tl.zoomFit')[0]} onClick={() => send(0)} disabled={disabled} />
    </div>
  );
}

const MIN_PPS = 0.5;
const MAX_PPS = 2400;
const zoomToSlider = (pps: number) => Math.log(pps / MIN_PPS) / Math.log(MAX_PPS / MIN_PPS);
const sliderToZoom = (v: number) => MIN_PPS * Math.pow(MAX_PPS / MIN_PPS, v);

type Drag =
  | { kind: 'scrub' }
  | { kind: 'move'; ids: string[]; grab: Clip; startX: number; startRow: Row; started: boolean; delta: Time; trackMap: Record<string, string>; snapPts: Time[]; alt: boolean }
  | { kind: 'trim'; ids: string[]; primary: string; edge: 'start' | 'end'; mode: 'normal' | 'ripple' | 'roll'; startX: number; applied: Time; snapPts: Time[]; gesture: string }
  | { kind: 'slip' | 'slide'; ids: string[]; primary: string; startX: number; applied: Time; gesture: string }
  | { kind: 'trans'; id: string; edge: 'start' | 'end'; startX: number; orig: Time; gesture: string }
  | { kind: 'marquee'; x0: number; y0: number; x1: number; y1: number; add: boolean; base: string[] }
  | { kind: 'pan'; startX: number; startY: number; sec: number; sy: number };

function TimelineBody({ seq }: { seq: Sequence }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const baseRef = useRef<HTMLCanvasElement>(null);
  const overRef = useRef<HTMLCanvasElement>(null);
  const saved = views.get(seq.id);
  const viewRef = useRef<View>({ pxPerSec: saved?.pxPerSec ?? 40, scrollSec: saved?.scrollSec ?? 0, scrollY: saved?.scrollY ?? 0, width: 800, height: 300 });
  const autoY = useRef(saved?.autoY ?? true);
  const seqRef = useRef(seq);
  seqRef.current = seq;
  const layout = useRef<Layout>(layoutTracks(seq));
  layout.current = layoutTracks(seq);
  const dragRef = useRef<Drag | null>(null);
  const overlayExtra = useRef<Parameters<typeof drawOverlay>[3]>({});
  const ghostRef = useRef<DrawState['ghost']>(null);
  const dropRef = useRef<DrawState['drop']>(null);
  const [, setTick] = useState(0);
  const rerenderHeaders = () => setTick((t) => t + 1);
  const dirty = useRef({ base: true, over: true });
  const raf = useRef(0);
  const tool = useEditor((s) => s.tool);
  const [hover, setHover] = useState<string>('default');

  const schedule = (base = true) => {
    if (base) dirty.current.base = true;
    dirty.current.over = true;
    if (raf.current) return;
    raf.current = requestAnimationFrame(paint);
  };

  function paint() {
    raf.current = 0;
    const v = viewRef.current;
    const dpr = window.devicePixelRatio || 1;
    const s = seqRef.current;
    if (dirty.current.base && baseRef.current) {
      const ctx = baseRef.current.getContext('2d')!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const ed = editor();
      drawBase(ctx, {
        project: store.state,
        seq: s,
        layout: layout.current,
        view: v,
        selection: new Set(ed.selection),
        selectedTransition: ed.selectedTransition,
        offline: new Set(ed.offline),
        ghost: ghostRef.current,
        drop: dropRef.current,
      });
      dirty.current.base = false;
    }
    if (dirty.current.over && overRef.current) {
      const ctx = overRef.current.getContext('2d')!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawOverlay(ctx, v, editor().playhead, overlayExtra.current);
      dirty.current.over = false;
    }
  }

  const persistView = () => {
    const v = viewRef.current;
    views.set(seq.id, { pxPerSec: v.pxPerSec, scrollSec: v.scrollSec, scrollY: v.scrollY, autoY: autoY.current });
    window.dispatchEvent(new CustomEvent('veyra:tlzoomlevel', { detail: zoomToSlider(v.pxPerSec) }));
  };

  const clampScroll = () => {
    const v = viewRef.current;
    const dur = sequenceDuration(seqRef.current) / FLICKS;
    v.scrollSec = Math.max(0, Math.min(v.scrollSec, Math.max(0, dur + (v.width * 0.5) / v.pxPerSec - v.width / v.pxPerSec)));
    if (v.scrollSec < 0) v.scrollSec = 0;
    const maxY = Math.max(0, layout.current.contentH + RULER_H + 40 - v.height);
    v.scrollY = Math.max(0, Math.min(v.scrollY, maxY));
  };

  const zoomAround = (factor: number, x: number) => {
    const v = viewRef.current;
    const t = v.scrollSec + x / v.pxPerSec;
    v.pxPerSec = Math.max(MIN_PPS, Math.min(MAX_PPS, v.pxPerSec * factor));
    v.scrollSec = t - x / v.pxPerSec;
    clampScroll();
    persistView();
    schedule();
  };
  const zoomFit = () => {
    const v = viewRef.current;
    const dur = Math.max(10, sequenceDuration(seqRef.current) / FLICKS);
    v.pxPerSec = Math.max(MIN_PPS, Math.min(MAX_PPS, (v.width - 30) / dur));
    v.scrollSec = 0;
    persistView();
    schedule();
  };

  // canvas sizing
  useLayoutEffect(() => {
    const el = wrapRef.current!;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const v = viewRef.current;
      v.width = Math.max(1, Math.floor(r.width));
      v.height = Math.max(1, Math.floor(r.height));
      for (const c of [baseRef.current!, overRef.current!]) {
        c.width = Math.round(v.width * dpr);
        c.height = Math.round(v.height * dpr);
        c.style.width = `${v.width}px`;
        c.style.height = `${v.height}px`;
      }
      if (!saved && sequenceDuration(seqRef.current) > 0) zoomFit();
      // A short timeline (the Color page's) would otherwise show only the empty
      // upper video tracks: centre the divider between video and audio instead.
      if (autoY.current) {
        const L = layout.current;
        const v1 = seqRef.current.videoTracks[0]?.height ?? 0;
        v.scrollY = Math.min(L.videoBottom + DIVIDER_H / 2 - (v.height - RULER_H) / 2, L.videoBottom - v1);
      }
      clampScroll();
      rerenderHeaders();
      schedule();
      rerenderHeaders();
    });
    ro.observe(el);
    persistView();
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // redraw triggers
  useEffect(() => {
    const unStore = store.subscribe(() => schedule());
    const unCache = onCacheUpdate(() => schedule());
    let last = editor();
    const unEd = useEditor.subscribe((s) => {
      if (s.selection !== last.selection || s.selectedTransition !== last.selectedTransition || s.offline !== last.offline) schedule(true);
      if (s.playhead !== last.playhead) {
        // follow the playhead during playback (page scrolling)
        const v = viewRef.current;
        const x = timeToX(v, s.playhead);
        if (s.playing.program !== 0 && (x > v.width - 20 || x < 0)) {
          v.scrollSec = Math.max(0, s.playhead / FLICKS - (s.playing.program > 0 ? 0.05 : 0.95) * (v.width / v.pxPerSec));
          persistView();
          schedule(true);
        } else schedule(false);
      }
      last = s;
    });
    const onZoom = (e: Event) => {
      const d = (e as CustomEvent<number | { abs: number }>).detail;
      const v = viewRef.current;
      if (typeof d === 'object') {
        const px = Math.max(0, Math.min(v.width, timeToX(v, editor().playhead)));
        zoomAround(sliderToZoom(d.abs) / v.pxPerSec, px);
      } else if (d === 0) zoomFit();
      else {
        const px = timeToX(v, editor().playhead);
        zoomAround(d, px >= 0 && px <= v.width ? px : v.width / 2);
      }
    };
    window.addEventListener('veyra:tlzoom', onZoom);
    return () => {
      unStore();
      unCache();
      unEd();
      window.removeEventListener('veyra:tlzoom', onZoom);
      cancelAnimationFrame(raf.current);
      raf.current = 0;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => schedule(), [seq]);

  const local = (e: { clientX: number; clientY: number }) => {
    const r = wrapRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const frame = () => frameDuration(seqRef.current.settings.frameRate);
  const snapFrame = (t: Time) => snapToFrame(t, seqRef.current.settings.frameRate);

  const snapPoints = (exclude: Set<string>): Time[] => {
    const s = seqRef.current;
    const pts = [0, editor().playhead];
    if (s.inPoint != null) pts.push(s.inPoint);
    if (s.outPoint != null) pts.push(s.outPoint);
    for (const m of s.markers) pts.push(m.t);
    for (const c of Object.values(s.clips)) {
      if (exclude.has(c.id)) continue;
      pts.push(c.start, clipEnd(c));
    }
    return pts;
  };
  /** Snap a set of candidate times; returns the adjustment to apply and the snap time. */
  const snapDelta = (cands: Time[], pts: Time[], enabled: boolean): { adj: Time; at: Time | null } => {
    if (!enabled) return { adj: 0, at: null };
    const v = viewRef.current;
    const tol = (8 / v.pxPerSec) * FLICKS;
    let best = { adj: 0, at: null as Time | null, d: tol };
    for (const c of cands)
      for (const p of pts) {
        const d = Math.abs(p - c);
        if (d < best.d) best = { adj: p - c, at: p, d };
      }
    return { adj: best.adj, at: best.at };
  };

  const selectionFor = (c: Clip, alt: boolean): string[] => {
    if (!editor().linkedSelection || alt) return [c.id];
    return withLinked(seqRef.current, [c.id]);
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button === 1) {
      startPan(e);
      return;
    }
    if (e.button !== 0) return;
    const { x, y } = local(e);
    const s = seqRef.current;
    const v = viewRef.current;
    const hit = hitTest(s, layout.current, v, x, y);
    const ed = editor();
    const mod = e.ctrlKey || e.metaKey;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    wrapRef.current!.dataset.dragging = 'true';

    if (hit.kind === 'ruler') {
      if (program.playing) program.pause();
      dragRef.current = { kind: 'scrub' };
      program.seek(snapFrame(hit.t), { scrub: true });
      return;
    }
    if (ed.tool === 'hand') return startPan(e);
    if (ed.tool === 'razor' && hit.kind === 'clip') {
      let t = snapFrame(xToTime(v, x));
      if (ed.snapping) t += snapDelta([t], snapPoints(new Set([hit.clip.id])), true).adj;
      const ids = e.shiftKey ? allTracks(s).filter((tr) => !tr.locked).flatMap((tr) => Object.values(s.clips).filter((c) => c.trackId === tr.id && c.start < t && clipEnd(c) > t).map((c) => c.id)) : selectionFor(hit.clip, e.altKey);
      actSeq('Razor', (d) => void razorClips(d as Sequence, t, ids));
      dragRef.current = null;
      return;
    }
    if (hit.kind === 'transition') {
      useEditor.setState({ selectedTransition: hit.tr.id, selection: [] });
      if (hit.zone !== 'body') dragRef.current = { kind: 'trans', id: hit.tr.id, edge: hit.zone, startX: x, orig: hit.tr.duration, gesture: store.beginGesture() };
      else dragRef.current = null;
      return;
    }
    if (hit.kind === 'clip') {
      const c = hit.clip;
      if (hit.row.track.locked) return;
      if (ed.tool === 'trackForward') {
        const ids = Object.values(s.clips).filter((k) => k.start >= c.start && (e.shiftKey ? k.trackId === c.trackId : true)).map((k) => k.id);
        select(ids);
        dragRef.current = { kind: 'move', ids, grab: c, startX: x, startRow: hit.row, started: false, delta: 0, trackMap: {}, snapPts: snapPoints(new Set(ids)), alt: false };
        return;
      }
      // selection
      let sel = ed.selection;
      const group = selectionFor(c, e.altKey);
      if (e.shiftKey || mod) {
        const has = sel.includes(c.id);
        sel = has ? sel.filter((id) => !group.includes(id)) : [...new Set([...sel, ...group])];
        select(sel);
      } else if (!sel.includes(c.id)) {
        sel = group;
        select(sel);
      }
      if (hit.zone !== 'body' && (ed.tool === 'select' || ed.tool === 'ripple' || ed.tool === 'roll')) {
        const mode = ed.tool === 'ripple' || (ed.tool === 'select' && mod) ? 'ripple' : ed.tool === 'roll' ? 'roll' : 'normal';
        const edgeT = hit.zone === 'start' ? c.start : clipEnd(c);
        const partners = (editor().linkedSelection && !e.altKey ? withLinked(s, [c.id]) : [c.id]).filter((id) => {
          const k = s.clips[id];
          return k && (hit.zone === 'start' ? k.start === edgeT : clipEnd(k) === edgeT);
        });
        select(partners);
        dragRef.current = { kind: 'trim', ids: partners, primary: c.id, edge: hit.zone, mode, startX: x, applied: 0, snapPts: snapPoints(new Set(partners)), gesture: store.beginGesture() };
        return;
      }
      if (ed.tool === 'slip' || ed.tool === 'slide') {
        const ids = editor().linkedSelection && !e.altKey ? withLinked(s, [c.id]) : [c.id];
        dragRef.current = { kind: ed.tool, ids, primary: c.id, startX: x, applied: 0, gesture: store.beginGesture() };
        return;
      }
      const ids = editor().selection.filter((id) => s.clips[id] && !s.videoTracks.concat(s.audioTracks).find((t) => t.id === s.clips[id].trackId)?.locked);
      dragRef.current = { kind: 'move', ids, grab: c, startX: x, startRow: hit.row, started: false, delta: 0, trackMap: {}, snapPts: snapPoints(new Set(ids)), alt: e.altKey };
      return;
    }
    // empty space: marquee
    if (!e.shiftKey && !mod) useEditor.setState({ selection: [], selectedTransition: null });
    dragRef.current = { kind: 'marquee', x0: x, y0: y, x1: x, y1: y, add: e.shiftKey || mod, base: e.shiftKey || mod ? editor().selection : [] };
  };

  const startPan = (e: React.PointerEvent) => {
    const { x, y } = local(e);
    const v = viewRef.current;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = { kind: 'pan', startX: x, startY: y, sec: v.scrollSec, sy: v.scrollY };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const { x, y } = local(e);
    const v = viewRef.current;
    const s = seqRef.current;
    const d = dragRef.current;
    if (!d) {
      // cursor feedback
      const hit = hitTest(s, layout.current, v, x, y);
      const t = editor().tool;
      let cur = 'default';
      if (t === 'hand') cur = 'grab';
      else if (t === 'razor' && hit.kind === 'clip') cur = 'razor';
      else if (hit.kind === 'clip' && hit.zone !== 'body' && (t === 'select' || t === 'ripple' || t === 'roll')) cur = t === 'roll' ? 'roll' : t === 'ripple' ? (hit.zone === 'start' ? 'ripple-start' : 'ripple-end') : hit.zone === 'start' ? 'trim-start' : 'trim-end';
      else if (hit.kind === 'transition' && hit.zone !== 'body') cur = 'col-resize';
      else if (hit.kind === 'clip' && (t === 'slip' || t === 'slide')) cur = 'ew-resize';
      setHover(cur);
      if (t === 'razor') {
        const row = rowAt(layout.current, v, y);
        let tt = snapFrame(xToTime(v, x));
        if (editor().snapping) tt += snapDelta([tt], snapPoints(new Set()), true).adj;
        overlayExtra.current = { ...overlayExtra.current, razorX: hit.kind === 'clip' && row ? timeToX(v, tt) : null, razorRow: row ? { y: rowY(v, row), h: row.h } : null };
        schedule(false);
      }
      return;
    }
    switch (d.kind) {
      case 'scrub': {
        let t = snapFrame(Math.max(0, xToTime(v, x)));
        if (e.shiftKey && editor().snapping) t += snapDelta([t], snapPoints(new Set()), true).adj;
        program.seek(t, { scrub: true });
        if (x > v.width - 10 || x < 10) {
          v.scrollSec = Math.max(0, v.scrollSec + (x < 10 ? -1 : 1) * (20 / v.pxPerSec));
          persistView();
          schedule();
        }
        break;
      }
      case 'pan': {
        v.scrollSec = d.sec - (x - d.startX) / v.pxPerSec;
        v.scrollY = d.sy - (y - d.startY);
        if (y !== d.startY) autoY.current = false;
        clampScroll();
        persistView();
        schedule();
        rerenderHeaders();
        break;
      }
      case 'marquee': {
        d.x1 = x;
        d.y1 = y;
        overlayExtra.current = { ...overlayExtra.current, marquee: { x0: d.x0, y0: d.y0, x1: x, y1: y } };
        const t0 = xToTime(v, Math.min(d.x0, x));
        const t1 = xToTime(v, Math.max(d.x0, x));
        const ya = Math.min(d.y0, y);
        const yb = Math.max(d.y0, y);
        const hits = Object.values(s.clips)
          .filter((c) => {
            const row = layout.current.byId.get(c.trackId);
            if (!row || row.track.locked) return false;
            const ry = rowY(v, row);
            return c.start < t1 && clipEnd(c) > t0 && ry < yb && ry + row.h > ya;
          })
          .map((c) => c.id);
        const all = editor().linkedSelection ? withLinked(s, hits) : hits;
        select([...new Set([...d.base, ...all])]);
        schedule(false);
        break;
      }
      case 'move': {
        if (!d.started) {
          if (Math.abs(x - d.startX) < 4) return;
          d.started = true;
        }
        let delta = xToTime(v, x) - xToTime(v, d.startX);
        const clips = d.ids.map((id) => s.clips[id]).filter(Boolean);
        const minStart = Math.min(...clips.map((c) => c.start));
        delta = snapFrame(delta);
        const snap = snapDelta(clips.flatMap((c) => [c.start + delta, clipEnd(c) + delta]), d.snapPts, editor().snapping !== e.shiftKey);
        delta += snap.adj;
        if (minStart + delta < 0) delta = -minStart;
        d.delta = delta;
        // track change (same kind as the grabbed clip)
        const kind = d.startRow.track.kind;
        const target = nearestRow(layout.current, v, y, kind);
        const map: Record<string, string> = {};
        if (target && target.track.id !== d.startRow.track.id) {
          const di = target.index - d.startRow.index;
          const list = kind === 'video' ? s.videoTracks : s.audioTracks;
          const okAll = clips.filter((c) => list.some((t) => t.id === c.trackId)).every((c) => {
            const i = list.findIndex((t) => t.id === c.trackId) + di;
            return i >= 0 && i < list.length && !list[i].locked;
          });
          if (okAll)
            for (const c of clips) {
              const idx = list.findIndex((t) => t.id === c.trackId);
              if (idx >= 0) map[c.trackId] = list[idx + di].id;
            }
        }
        d.trackMap = map;
        ghostRef.current = { ids: new Set(d.ids), delta, trackMap: map, copy: d.alt };
        overlayExtra.current = { ...overlayExtra.current, snapX: snap.at != null ? timeToX(v, snap.at) : null, trimLabel: { x, y: Math.max(RULER_H + 18, y - 8), text: `${delta >= 0 ? '+' : '−'}${formatTimecode(Math.abs(delta), s.settings.frameRate)}${(e.ctrlKey || e.metaKey) ? '  insert' : ''}${d.alt ? '  copy' : ''}` } };
        schedule();
        break;
      }
      case 'trim': {
        const c = s.clips[d.primary];
        if (!c) break;
        let want = snapFrame(xToTime(v, x) - xToTime(v, d.startX));
        const origEdge = (d.edge === 'start' ? c.start : clipEnd(c)) - d.applied;
        const snap = snapDelta([origEdge + want], d.snapPts, editor().snapping);
        want += snap.adj;
        const inc = want - d.applied;
        if (inc !== 0) {
          let got = 0;
          const ctx = makeContext(store.state, s);
          actSeq(d.mode === 'ripple' ? 'Ripple trim' : d.mode === 'roll' ? 'Roll edit' : 'Trim', (sd) => {
            got = trimClip(sd as Sequence, ctx, d.primary, d.edge, inc, d.mode);
            for (const id of d.ids) if (id !== d.primary && got !== 0) trimClip(sd as Sequence, ctx, id, d.edge, got, d.mode);
          }, { gesture: d.gesture });
          d.applied += got;
        }
        const nc = seqRef.current.clips[d.primary];
        if (nc) {
          const edgeT = d.edge === 'start' ? nc.start : clipEnd(nc) - frame();
          program.engine?.seek(edgeT);
          overlayExtra.current = { ...overlayExtra.current, snapX: snap.at != null ? timeToX(v, snap.at) : null, trimLabel: { x, y: Math.max(RULER_H + 18, y - 8), text: `${d.applied >= 0 ? '+' : '−'}${formatTimecode(Math.abs(d.applied), s.settings.frameRate)}  ${formatTimecode(nc.duration, s.settings.frameRate)}` } };
        }
        schedule(false);
        break;
      }
      case 'slip':
      case 'slide': {
        const want = snapFrame(xToTime(v, x) - xToTime(v, d.startX));
        const inc = want - d.applied;
        if (inc !== 0) {
          let got = 0;
          const ctx = makeContext(store.state, s);
          actSeq(d.kind === 'slip' ? 'Slip' : 'Slide', (sd) => {
            if (d.kind === 'slip') {
              got = -slipClip(sd as Sequence, ctx, d.primary, -inc);
              for (const id of d.ids) if (id !== d.primary && got) slipClip(sd as Sequence, ctx, id, -got);
            } else {
              got = slideClip(sd as Sequence, ctx, d.primary, inc);
              for (const id of d.ids) if (id !== d.primary && got) slideClip(sd as Sequence, ctx, id, got);
            }
          }, { gesture: d.gesture });
          d.applied += got;
        }
        const nc = seqRef.current.clips[d.primary];
        if (nc) program.engine?.seek(d.kind === 'slip' ? nc.start : nc.start);
        overlayExtra.current = { ...overlayExtra.current, trimLabel: { x, y: Math.max(RULER_H + 18, y - 8), text: `${d.applied >= 0 ? '+' : '−'}${formatTimecode(Math.abs(d.applied), s.settings.frameRate)}` } };
        schedule(false);
        break;
      }
      case 'trans': {
        const tr = s.transitions[d.id];
        if (!tr) break;
        const dt = xToTime(v, x) - xToTime(v, d.startX);
        const want = Math.max(frame(), snapFrame(d.orig + (d.edge === 'end' ? 2 : -2) * dt));
        act('Transition duration', (p) => {
          const sd = p.sequences[s.id];
          const t2 = sd.transitions[d.id];
          if (t2) t2.duration = want;
          fixTransitions(sd as Sequence);
        }, { gesture: d.gesture });
        break;
      }
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const d = dragRef.current;
    dragRef.current = null;
    delete wrapRef.current!.dataset.dragging;
    overlayExtra.current = {};
    if (!d) return schedule();
    if (d.kind === 'move' && d.started && (d.delta !== 0 || Object.keys(d.trackMap).length)) {
      const insert = e.ctrlKey || e.metaKey;
      if (d.alt) {
        const ids: string[] = [];
        actSeq('Duplicate clips', (sd) => {
          const links = new Map<string, string>();
          const copies = d.ids.map((id) => {
            const c = structuredClone(sd.clips[id]) as Clip;
            c.id = uid('c');
            c.start += d.delta;
            c.trackId = d.trackMap[c.trackId] ?? c.trackId;
            if (c.linkId) {
              if (!links.has(c.linkId)) links.set(c.linkId, uid('l'));
              c.linkId = links.get(c.linkId);
            }
            ids.push(c.id);
            return c;
          });
          placeClips(sd as Sequence, copies, insert ? 'insert' : 'overwrite');
        });
        select(ids);
      } else actSeq(insert ? 'Move (insert)' : 'Move', (sd) => moveClips(sd as Sequence, { clipIds: d.ids, delta: d.delta, trackMap: d.trackMap, mode: insert ? 'insert' : 'overwrite' }));
    }
    if (d.kind === 'trim' || d.kind === 'slip' || d.kind === 'slide' || d.kind === 'trans') {
      store.endGesture();
      program.engine?.seek(editor().playhead);
    }
    ghostRef.current = null;
    if (d.kind === 'marquee' && Math.abs(d.x1 - d.x0) < 3 && Math.abs(d.y1 - d.y0) < 3 && !d.add) {
      // a plain click on empty track space: select nothing (already done)
    }
    schedule();
  };

  const onWheel = (e: React.WheelEvent) => {
    const v = viewRef.current;
    const { x } = local(e);
    if (e.ctrlKey || e.metaKey || e.altKey) {
      zoomAround(Math.pow(1.0018, -(e.deltaY || e.deltaX)), x);
      return;
    }
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      v.scrollSec += (e.shiftKey ? e.deltaY : e.deltaX) / v.pxPerSec;
    } else {
      v.scrollY += e.deltaY;
      autoY.current = false;
    }
    clampScroll();
    persistView();
    schedule();
    rerenderHeaders();
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    const { x, y } = local(e);
    const hit = hitTest(seqRef.current, layout.current, viewRef.current, x, y);
    if (hit.kind !== 'clip') return;
    const c = hit.clip;
    if (c.type === 'nested' && c.sequenceId) E.openSequence(c.sequenceId);
    else if (c.mediaId && store.state.media[c.mediaId]) {
      source.loadSource(store.state.media[c.mediaId], c.in);
      useEditor.setState({ activeViewer: 'source' });
    } else useEditor.setState({ focus: 'inspector' });
  };

  const onContextMenu = (e: React.MouseEvent) => {
    const { x, y } = local(e);
    const s = seqRef.current;
    const hit = hitTest(s, layout.current, viewRef.current, x, y);
    const t = snapFrame(xToTime(viewRef.current, x));
    const k = (id: string) => keysFor(id)[0];
    if (hit.kind === 'clip') {
      if (!editor().selection.includes(hit.clip.id)) select(selectionFor(hit.clip, false));
      const c = hit.clip;
      const ids = editor().selection;
      const items: MenuItem[] = [
        { label: 'Cut', keys: k('edit.cut'), run: () => E.copySelection(true) },
        { label: 'Copy', keys: k('edit.copy'), run: () => E.copySelection(false) },
        { label: 'Delete', keys: k('edit.delete'), run: () => E.deleteSelection(false) },
        { label: 'Ripple delete', keys: k('edit.rippleDelete'), run: () => E.deleteSelection(true) },
        { separator: true },
        { label: 'Split here', run: () => actSeq('Split', (sd) => void razorClips(sd as Sequence, t, withLinked(sd as Sequence, [c.id]))) },
        { label: c.enabled ? 'Disable' : 'Enable', keys: k('edit.enable'), run: E.toggleEnabled },
        { label: c.linkId ? 'Unlink' : 'Link', keys: k('edit.link'), run: E.toggleLink, disabled: !c.linkId && ids.length < 2 },
        {
          label: 'Speed',
          submenu: [25, 50, 75, 100, 150, 200, 400, -100].map((p) => ({ label: p === -100 ? 'Reverse (−100%)' : `${p}%`, checked: Math.round(c.speed * 100) === p, run: () => E.setSpeed(ids, p / 100, true) })),
        },
        {
          label: 'Label',
          submenu: (Object.keys(LABELS) as (keyof typeof LABELS)[]).map((l) => ({ label: l === 'none' ? 'Default' : l[0].toUpperCase() + l.slice(1), checked: c.label === l, run: () => actSeq('Label', (sd) => { for (const id of ids) if (sd.clips[id]) sd.clips[id].label = l; }) })),
        },
        { separator: true },
        { label: 'Show in source viewer', keys: k('mark.matchFrame'), disabled: !c.mediaId, run: () => { if (c.mediaId) { source.loadSource(store.state.media[c.mediaId], c.in); useEditor.setState({ activeViewer: 'source' }); } } },
        { label: 'Reveal in media', disabled: !c.mediaId, run: () => useEditor.setState({ mediaSelection: c.mediaId ? [c.mediaId] : [], focus: 'media' }) },
        { label: 'Show file', disabled: !c.mediaId, run: () => c.mediaId && window.veyra.app.showItemInFolder(store.state.media[c.mediaId].path) },
        { separator: true },
        ...(c.mediaId && store.state.media[c.mediaId]?.kind === 'video' && hit.row.track.kind === 'video' ? [{ label: 'Detect scenes…', run: () => openSceneDialog({ kind: 'clip', seqId: store.state.activeSequenceId!, clipId: c.id }) }] : []),
        ...(hit.row.track.kind === 'video' && c.mediaId && store.state.media[c.mediaId]?.kind === 'video' ? [{ label: 'Smart reframe…', run: () => runCommand('clip.reframe') }] : []),
        { label: 'Remove pauses…', run: () => runCommand('clip.removePauses') },
        ...(hit.row.track.kind === 'audio' ? [{ label: 'Duck music under speech…', run: () => runCommand('audio.duck') }] : []),
        { label: 'Edit frame in photo mode', run: () => runCommand('clip.frameToPhoto') },
        ...(c.mediaId && store.state.media[c.mediaId]?.kind === 'image' ? [{ label: 'Edit image in photo mode', run: () => void editImageInPhoto(c.mediaId!) }] : []),
      ];
      contextMenu(e, items);
    } else if (hit.kind === 'transition') {
      const tr = hit.tr;
      contextMenu(e, [
        { heading: true, label: 'Transition' },
        ...TRANSITIONS.filter((x) => (hit.row.track.kind === 'audio') === (x.kind === 'crossfade')).map((x) => ({ label: x.name, checked: tr.kind === x.kind, run: () => actSeq('Change transition', (sd) => { if (sd.transitions[tr.id]) sd.transitions[tr.id].kind = x.kind as typeof tr.kind; }) })),
        { separator: true },
        { label: 'Delete transition', run: () => actSeq('Delete transition', (sd) => { delete sd.transitions[tr.id]; }) },
      ]);
    } else if (hit.kind === 'track' || hit.kind === 'none') {
      contextMenu(e, [
        { label: 'Paste', keys: k('edit.paste'), run: () => { program.seek(t); E.paste(false); } },
        { label: 'Close gap', keys: k('edit.rippleDelete'), disabled: hit.kind !== 'track', run: () => { if (hit.kind === 'track') { program.seek(t); E.deleteSelection(true); } } },
        { label: 'Add marker here', run: () => { program.seek(t); E.addMarker(); } },
        { separator: true },
        { label: 'Add title here', run: () => { program.seek(t); E.addGenerated('text'); } },
        { label: 'Add color matte here', run: () => { program.seek(t); E.addGenerated('color'); } },
        { label: 'Add adjustment layer here', run: () => { program.seek(t); E.addGenerated('adjustment'); } },
      ]);
    } else if (hit.kind === 'ruler') {
      const mk = s.markers.find((m) => Math.abs(timeToX(viewRef.current, m.t) - x) < 6);
      contextMenu(e, [
        { label: 'Add marker here', run: () => { program.seek(t); E.addMarker(); } },
        { label: 'Delete marker', disabled: !mk, run: () => mk && actSeq('Delete marker', (sd) => { sd.markers = sd.markers.filter((m) => m.id !== mk.id); }) },
        { label: 'Delete all markers', disabled: !s.markers.length, run: () => actSeq('Delete all markers', (sd) => { sd.markers = []; }) },
        { separator: true },
        { label: 'Mark in here', run: () => { program.seek(t); E.markIn('program'); } },
        { label: 'Mark out here', run: () => { program.seek(t); E.markOut('program'); } },
        { label: 'Clear in and out', run: () => E.clearInOut('program') },
      ]);
    }
  };

  // drag & drop from the media pool / file system
  const dropPlan = (e: React.DragEvent) => {
    const ids = dragState.media;
    if (!ids?.length) return null;
    const { x, y } = local(e);
    const v = viewRef.current;
    const s = seqRef.current;
    const items = ids.map((id) => store.state.media[id]).filter(Boolean);
    let t = snapFrame(Math.max(0, xToTime(v, x)));
    const over = rowAt(layout.current, v, y);
    const vRow = over?.track.kind === 'video' ? over : null;
    const aRow = over?.track.kind === 'audio' ? over : null;
    const vTrack = vRow?.track ?? s.videoTracks.find((tr) => tr.targeted && !tr.locked) ?? s.videoTracks[0];
    const aTrack = aRow?.track ?? s.audioTracks.find((tr) => tr.targeted && !tr.locked) ?? s.audioTracks[0];
    const totalDur = items.reduce((a, m) => a + (m.kind === 'image' ? store.state.settings.stillDuration : (m.outPoint ?? m.duration) - (m.inPoint ?? 0)), 0);
    if (editor().snapping) t += snapDelta([t, t + totalDur], snapPoints(new Set()), true).adj;
    const clips: NonNullable<DrawState['drop']>['clips'] = [];
    let at = t;
    for (const m of items) {
      const dur = m.kind === 'image' ? store.state.settings.stillDuration : (m.outPoint ?? m.duration) - (m.inPoint ?? 0);
      if (m.kind !== 'audio' && vTrack) clips.push({ trackId: vTrack.id, start: at, duration: dur, name: m.name, kind: 'video' });
      if (m.audio && m.kind !== 'image' && aTrack) clips.push({ trackId: aTrack.id, start: at, duration: dur, name: m.name, kind: 'audio' });
      at += dur;
    }
    return { ids, t, clips, tracks: { v: vRow ? vRow.track.id : undefined, a: aRow ? [aRow.track.id] : undefined } };
  };

  return (
    <div className="tl-body">
      <TrackHeaders seq={seq} layout={layout.current} scrollY={viewRef.current.scrollY} />
      <div
        ref={wrapRef}
        className={cx('tl-canvas', `cur-${hover}`, tool === 'hand' && 'cur-grab')}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={() => {
          if (overlayExtra.current.razorX != null) {
            overlayExtra.current = {};
            schedule(false);
          }
        }}
        onWheel={onWheel}
        onDoubleClick={onDoubleClick}
        onContextMenu={onContextMenu}
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          const plan = dropPlan(e);
          dropRef.current = plan ? { clips: plan.clips } : null;
          schedule();
        }}
        onDragLeave={() => {
          dropRef.current = null;
          schedule();
        }}
        onDrop={async (e) => {
          e.preventDefault();
          const plan = dropPlan(e);
          dropRef.current = null;
          schedule();
          const mode = e.ctrlKey || e.metaKey ? 'insert' : 'overwrite';
          if (plan) {
            E.editMedia(plan.ids, mode, plan.t, plan.tracks);
            dragState.media = null;
          } else if (e.dataTransfer.files.length) {
            const { x } = local(e);
            const t = snapFrame(Math.max(0, xToTime(viewRef.current, x)));
            const ids = await importMedia([...e.dataTransfer.files].map((f) => window.veyra.fs.pathForFile(f)));
            if (ids.length) E.editMedia(ids, mode, t);
          }
        }}
      >
        <canvas ref={baseRef} className="tl-layer" />
        <canvas ref={overRef} className="tl-layer" />
      </div>
    </div>
  );
}

function PlayheadTimecode({ seq }: { seq: Sequence }) {
  const t = useEditor((s) => s.playhead);
  return <div className="tl-tc tnum">{formatTimecode(t, seq.settings.frameRate)}</div>;
}

function TrackHeaders({ seq, layout, scrollY }: { seq: Sequence; layout: Layout; scrollY: number }) {
  return (
    <div className="tl-headers" style={{ width: HEADER_W }}>
      <div className="tl-corner" style={{ height: RULER_H }}>
        <PlayheadTimecode seq={seq} />
      </div>
      <div className="tl-header-rows">
        <div style={{ transform: `translateY(${-scrollY}px)` }}>
          {layout.rows.map((r) => (
            <TrackHeader key={r.track.id} seq={seq} row={r} top={r.y} />
          ))}
          <div className="tl-divider" style={{ top: layout.videoBottom }} />
        </div>
      </div>
    </div>
  );
}

function TrackHeader({ seq, row, top }: { seq: Sequence; row: Row; top: number }) {
  const t = row.track;
  const [rename, setRename] = useState(false);
  const label = `${t.kind === 'video' ? 'V' : 'A'}${row.index + 1}`;
  const upd = (label2: string, fn: (tr: Track) => void, history = true) =>
    act(
      label2,
      (p) => {
        const s = p.sequences[seq.id];
        const tr = [...s.videoTracks, ...s.audioTracks].find((x) => x.id === t.id);
        if (tr) fn(tr as Track);
      },
      history ? {} : { history: false },
    );
  const small = t.height < 36;
  return (
    <div
      className={cx('tl-header', t.kind, t.locked && 'locked')}
      style={{ top, height: t.height }}
      onContextMenu={(e) =>
        contextMenu(e, [
          { label: 'Rename', run: () => setRename(true) },
          { label: t.syncLock ? 'Turn off sync lock' : 'Turn on sync lock', run: () => upd('Sync lock', (x) => void (x.syncLock = !x.syncLock)) },
          { separator: true },
          { label: `Add ${t.kind} track`, run: () => E.addTrack(t.kind) },
          {
            label: 'Delete track',
            danger: true,
            disabled: (t.kind === 'video' ? seq.videoTracks : seq.audioTracks).length <= 1,
            run: () => actSeq('Delete track', (s) => removeTrack(s as Sequence, t.id)),
          },
          { separator: true },
          { label: 'Height', submenu: [['Small', 28], ['Medium', 48], ['Large', 72], ['Extra large', 110]].map(([l, h]) => ({ label: l as string, checked: t.height === h, run: () => upd('Track height', (x) => void (x.height = h as number), false) })) },
        ])
      }
    >
      <button type="button" className={cx('tl-target', t.targeted && 'on')} data-tip={t.targeted ? 'Targeted for edits (click to untarget)' : 'Click to target for insert/overwrite'} onClick={() => upd('Target track', (x) => void (x.targeted = !x.targeted), false)}>
        {label}
      </button>
      {rename ? (
        <input
          className="field tl-name-edit"
          autoFocus
          defaultValue={t.name}
          onFocus={(e) => e.target.select()}
          onBlur={(e) => {
            setRename(false);
            if (e.target.value.trim() && e.target.value !== t.name) upd('Rename track', (x) => void (x.name = e.target.value.trim()));
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            if (e.key === 'Escape') setRename(false);
          }}
        />
      ) : (
        <span className="tl-name" onDoubleClick={() => setRename(true)} data-tip={/^[VA]\d+$/.test(t.name) ? 'Double-click to name this track' : undefined}>
          {/^[VA]\d+$/.test(t.name) ? '' : t.name}
        </span>
      )}
      <span className={cx('tl-btns', small && 'small')}>
        <IconButton icon={t.locked ? 'lock' : 'unlock'} tip={t.locked ? 'Unlock track' : 'Lock track'} active={t.locked} size={14} onClick={() => upd(t.locked ? 'Unlock track' : 'Lock track', (x) => void (x.locked = !x.locked))} />
        {t.kind === 'video' ? (
          <IconButton icon={t.muted ? 'eyeOff' : 'eye'} tip={t.muted ? 'Show track' : 'Hide track'} active={t.muted} size={14} onClick={() => upd(t.muted ? 'Show track' : 'Hide track', (x) => void (x.muted = !x.muted))} />
        ) : (
          <>
            <button type="button" className={cx('tl-ms', t.muted && 'on mute')} data-tip="Mute" onClick={() => upd(t.muted ? 'Unmute' : 'Mute', (x) => void (x.muted = !x.muted))}>
              M
            </button>
            <button type="button" className={cx('tl-ms', t.solo && 'on solo')} data-tip="Solo" onClick={() => upd(t.solo ? 'Unsolo' : 'Solo', (x) => void (x.solo = !x.solo))}>
              S
            </button>
          </>
        )}
      </span>
      {!t.syncLock && <Icon name="unlink" size={12} className="tl-nosync" title="Sync lock off" />}
      <div
        className="tl-resize"
        onPointerDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
          const el = e.currentTarget;
          el.setPointerCapture(e.pointerId);
          const y0 = e.clientY;
          const h0 = t.height;
          const mv = (ev: PointerEvent) => upd('Track height', (x) => void (x.height = Math.max(24, Math.min(240, Math.round(h0 + ev.clientY - y0)))), false);
          const up = () => {
            el.removeEventListener('pointermove', mv);
            el.removeEventListener('pointerup', up);
          };
          el.addEventListener('pointermove', mv);
          el.addEventListener('pointerup', up);
        }}
      />
    </div>
  );
}

