/**
 * Editing operations shared by shortcuts, menus and panels. Each is one undo step.
 */
import { audioStreamsToPlace } from '@core/audiostreams';
import type { Draft } from 'immer';
import type { Clip, MediaItem, Project, Sequence, Track, TransitionKind } from '@core/model';
import { FLICKS, frameDuration, type Time } from '@core/time';
import { uid } from '@core/ids';
import { createMediaClip, createSequence, createTrack, defaultSequenceSettings, createTextClip, createColorClip, createAdjustmentClip } from '@core/factory';
import {
  addMarker as addMarkerTo,
  addTrack as addTrackTo,
  addTransition as addTransitionTo,
  allTracks,
  clipEnd,
  clipsAt,
  deleteClips,
  editPointNear,
  liftRange,
  linkClips,
  makeContext,
  moveClips,
  placeClips,
  razor,
  razorClips,
  rippleDeleteRange,
  sequenceDuration,
  trimClip,
  unlinkClips,
  withLinked,
  closeGapAt,
  setClipSpeed,
} from '@core/timeline';
import { act, actSeq, activeSequence, store } from '../state/project';
import { editor, select, toast, useEditor } from '../state/editor';
import { settings } from '../state/settings';
import { program, source, activeTransport } from './transport';

const seqNow = () => activeSequence();
const frame = (s: Sequence) => frameDuration(s.settings.frameRate);

/** Create a sequence whose format matches a media item (or project defaults). */
export function newSequence(name?: string, from?: MediaItem): string {
  const p = store.state;
  const n = name ?? `Sequence ${Object.keys(p.sequences).length + 1}`;
  const v = from?.video;
  const rot = v && (v.rotation === 90 || v.rotation === 270);
  const st = v
    ? defaultSequenceSettings({ ...p.settings.sequence, width: rot ? v.height : v.width, height: rot ? v.width : v.height, frameRate: from!.kind === 'image' ? p.settings.sequence.frameRate : v.frameRate })
    : { ...p.settings.sequence };
  const seq = createSequence(n, p.rootBinId, st);
  act(`New sequence ${n}`, (d) => {
    d.sequences[seq.id] = seq as Draft<Sequence>;
    d.activeSequenceId = seq.id;
  });
  useEditor.setState({ playhead: 0, selection: [] });
  return seq.id;
}

export function openSequence(id: string) {
  const prev = store.state.activeSequenceId;
  if (prev === id) return;
  program.pause();
  if (prev) store.apply('View', (d) => void (d.view[`playhead:${prev}`] = editor().playhead as never));
  store.apply('Open sequence', (d) => {
    d.activeSequenceId = id;
  }, { history: false });
  const pos = (store.state.view[`playhead:${id}`] as number | undefined) ?? 0;
  useEditor.setState({ playhead: pos, selection: [], selectedTransition: null });
  program.seek(pos);
}

function sourceRange(m: MediaItem): { in: Time; dur: Time } {
  const full = m.kind === 'image' ? store.state.settings.stillDuration : m.duration;
  const i = m.inPoint ?? 0;
  const o = m.outPoint ?? full;
  return { in: m.kind === 'image' ? 0 : Math.max(0, i), dur: Math.max(1, (m.kind === 'image' && m.inPoint == null && m.outPoint == null ? full : o - i)) };
}

function targets(seq: Sequence): { v: Track | null; a: Track[] } {
  const v = seq.videoTracks.find((t) => t.targeted && !t.locked) ?? seq.videoTracks.find((t) => !t.locked) ?? null;
  let a = seq.audioTracks.filter((t) => t.targeted && !t.locked);
  if (!a.length) a = seq.audioTracks.filter((t) => !t.locked).slice(0, 1);
  return { v, a };
}

/** Build linked clips for a media item at `start` on the targeted tracks. */
function clipsFor(seq: Draft<Sequence>, m: MediaItem, start: Time, range = sourceRange(m), forcedTracks?: { v?: string | null; a?: string[] }): Clip[] {
  const t = targets(seq as Sequence);
  const vId = forcedTracks?.v !== undefined ? forcedTracks.v : t.v?.id;
  const aIds = forcedTracks?.a ?? t.a.map((x) => x.id);
  const out: Clip[] = [];
  const link = uid('l');
  const dur = Math.max(frame(seq as Sequence), Math.round(range.dur / frame(seq as Sequence)) * frame(seq as Sequence));
  if (m.kind !== 'audio' && vId) out.push(createMediaClip(m, vId, 'video', start, { in: range.in, duration: dur }));
  if (m.audio && m.kind !== 'image') {
    // one clip per placed stream (alternates such as spatial audio are left out),
    // on consecutive audio tracks starting at the first target
    const streams = audioStreamsToPlace(m.audio);
    const startIdx = Math.max(0, seq.audioTracks.findIndex((x) => x.id === aIds[0]));
    for (let k = 0; k < streams.length; k++) {
      const s = streams[k];
      let track = seq.audioTracks[startIdx + k];
      if (!track) {
        if (k > 0 && !forcedTracks) {
          track = createTrack('audio', seq.audioTracks.length) as Draft<Track>;
          addTrackTo(seq, track as Track);
        } else break;
      }
      if (aIds.length && track.locked) continue;
      out.push(createMediaClip(m, track.id, 'audio', start, { in: range.in, duration: dur, stream: s }));
    }
  }
  if (out.length > 1) for (const c of out) c.linkId = link;
  return out;
}

/** Insert or overwrite the source viewer's media (in→out) at the program playhead. */
export function editFromSource(mode: 'insert' | 'overwrite' | 'placeOnTop' | 'append') {
  const mid = editor().source.mediaId ?? editor().mediaSelection[0];
  const m = mid ? store.state.media[mid] : null;
  if (!m) return toast('Open a clip in the source viewer first', 'info');
  return editMedia([m.id], mode);
}

export function editMedia(ids: string[], mode: 'insert' | 'overwrite' | 'placeOnTop' | 'append', at?: Time, tracks?: { v?: string | null; a?: string[] }) {
  const items = ids.map((id) => store.state.media[id]).filter((m): m is MediaItem => !!m);
  if (!items.length) return;
  if (!seqNow()) newSequence(undefined, items.find((m) => m.kind === 'video') ?? items[0]);
  const seq0 = seqNow()!;
  let start = at ?? (mode === 'append' ? sequenceDuration(seq0) : (seq0.inPoint ?? editor().playhead));
  const placed: string[] = [];
  const ok = actSeq(items.length === 1 ? `${mode === 'insert' ? 'Insert' : mode === 'append' ? 'Append' : 'Overwrite'} ${items[0].name}` : `${mode === 'insert' ? 'Insert' : 'Add'} ${items.length} clips`, (seq) => {
    for (const m of items) {
      let range = sourceRange(m);
      if (m.kind === 'image' && m.inPoint == null) range = { in: 0, dur: settings().defaultStillSec * FLICKS };
      if (seq0.outPoint != null && seq0.inPoint != null && items.length === 1 && mode !== 'append') {
        // Three-point edit: sequence in/out defines the duration.
        range = { in: range.in, dur: Math.min(seq0.outPoint - seq0.inPoint, m.kind === 'image' ? Infinity : m.duration - range.in) };
      }
      const clips = clipsFor(seq, m, start, range, tracks);
      if (!clips.length) throw new Error('No unlocked target track');
      placeClips(seq as Sequence, clips, mode === 'insert' ? 'insert' : 'overwrite');
      placed.push(...clips.map((c) => c.id));
      start = Math.max(...clips.map(clipEnd));
    }
  });
  if (ok) {
    select(placed);
    program.seek(start);
  }
}

export function razorAtPlayhead(allTracksToo = false) {
  const seq = seqNow();
  if (!seq) return;
  const t = editor().playhead;
  const sel = editor().selection.filter((id) => seq.clips[id] && seq.clips[id].start < t && clipEnd(seq.clips[id]) > t);
  actSeq('Split', (s) => {
    if (sel.length && !allTracksToo) razorClips(s as Sequence, t, withLinked(s as Sequence, sel));
    else razor(s as Sequence, t, allTracks(s as Sequence).filter((x) => !x.locked).map((x) => x.id));
  });
}

export function deleteSelection(ripple: boolean) {
  const seq = seqNow();
  if (!seq) return;
  const e = editor();
  if (e.selectedTransition && seq.transitions[e.selectedTransition]) {
    const id = e.selectedTransition;
    actSeq('Delete transition', (s) => {
      delete s.transitions[id];
    });
    useEditor.setState({ selectedTransition: null });
    return;
  }
  const ids = e.selection.filter((id) => seq.clips[id]);
  if (!ids.length) {
    if (ripple) {
      // Ripple-delete the gap under the playhead on the first track with one.
      for (const t of allTracks(seq)) {
        if (t.locked) continue;
        const onTrack = Object.values(seq.clips).filter((c) => c.trackId === t.id);
        const inGap = onTrack.every((c) => !(c.start <= e.playhead && clipEnd(c) > e.playhead)) && onTrack.some((c) => c.start > e.playhead);
        if (inGap) {
          actSeq('Close gap', (s) => {
            closeGapAt(s as Sequence, t.id, e.playhead);
          });
          return;
        }
      }
    }
    return;
  }
  actSeq(ripple ? 'Ripple delete' : 'Delete', (s) => deleteClips(s as Sequence, ids, ripple));
  select([]);
}

export function liftOrExtract(extract: boolean) {
  const seq = seqNow();
  if (!seq || seq.inPoint == null || seq.outPoint == null) return toast('Set in and out points on the timeline first', 'info');
  const ids = allTracks(seq).filter((t) => t.targeted && !t.locked).map((t) => t.id);
  const tracks = ids.length ? ids : undefined;
  const a = seq.inPoint;
  const b = seq.outPoint;
  actSeq(extract ? 'Extract' : 'Lift', (s) => {
    if (extract) rippleDeleteRange(s as Sequence, a, b, tracks);
    else liftRange(s as Sequence, a, b, tracks);
    s.outPoint = null;
    if (extract) s.inPoint = null;
  });
  if (extract) program.seek(a);
}

export function markIn(which = editor().activeViewer) {
  const tr = which === 'program' ? program : source;
  const t = tr.t;
  if (which === 'program') actSeq('Mark in', (s) => {
    s.inPoint = t;
    if (s.outPoint != null && s.outPoint <= t) s.outPoint = null;
  });
  else {
    const id = editor().source.mediaId;
    if (id) act('Mark source in', (p) => {
      const m = p.media[id];
      m.inPoint = t;
      if (m.outPoint != null && m.outPoint <= t) m.outPoint = undefined;
    });
  }
}
/** Set In and Out together (for example from words selected in a transcript). */
export function markInOutAt(which: 'source' | 'program', a: Time, b: Time) {
  if (which === 'program')
    actSeq('Mark in and out', (s) => {
      s.inPoint = a;
      s.outPoint = b;
    });
  else {
    const id = editor().source.mediaId;
    if (id)
      act('Mark source in and out', (p) => {
        p.media[id].inPoint = a;
        p.media[id].outPoint = b;
      });
  }
}
export function markOut(which = editor().activeViewer) {
  const tr = which === 'program' ? program : source;
  const t = tr.t + tr.frameDur();
  if (which === 'program') actSeq('Mark out', (s) => {
    s.outPoint = t;
    if (s.inPoint != null && s.inPoint >= t) s.inPoint = null;
  });
  else {
    const id = editor().source.mediaId;
    if (id) act('Mark source out', (p) => {
      const m = p.media[id];
      m.outPoint = t;
      if (m.inPoint != null && m.inPoint >= t) m.inPoint = undefined;
    });
  }
}
export function clearInOut(which = editor().activeViewer, part: 'in' | 'out' | 'both' = 'both') {
  if (which === 'program') actSeq('Clear in/out', (s) => {
    if (part !== 'out') s.inPoint = null;
    if (part !== 'in') s.outPoint = null;
  });
  else {
    const id = editor().source.mediaId;
    if (id) act('Clear source in/out', (p) => {
      if (part !== 'out') p.media[id].inPoint = undefined;
      if (part !== 'in') p.media[id].outPoint = undefined;
    });
  }
}
export function markClip() {
  const seq = seqNow();
  if (!seq) return;
  const t = editor().playhead;
  const sel = editor().selection.map((id) => seq.clips[id]).filter(Boolean);
  const c = sel[0] ?? clipsAt(seq, t).sort((a, b) => trackOrder(seq, a.trackId) - trackOrder(seq, b.trackId))[0];
  if (!c) return;
  actSeq('Mark clip', (s) => {
    s.inPoint = c.start;
    s.outPoint = clipEnd(c);
  });
}

function trackOrder(seq: Sequence, trackId: string): number {
  const v = seq.videoTracks.findIndex((t) => t.id === trackId);
  if (v >= 0) return -v; // top video first
  return 100 + seq.audioTracks.findIndex((t) => t.id === trackId);
}

export function addMarker() {
  const which = editor().activeViewer;
  if (which === 'source') {
    const id = editor().source.mediaId;
    const t = source.t;
    if (id) act('Add marker', (p) => void addMarkerTo(p.media[id].markers as never, t));
    return;
  }
  const seq = seqNow();
  if (!seq) return;
  const t = editor().playhead;
  const sel = editor().selection.filter((id) => seq.clips[id] && seq.clips[id].start <= t && clipEnd(seq.clips[id]) > t);
  if (sel.length === 1) {
    const c = seq.clips[sel[0]];
    actSeq('Add clip marker', (s) => void addMarkerTo(s.clips[c.id].markers as never, t - c.start));
  } else actSeq('Add marker', (s) => void addMarkerTo(s.markers as never, t));
}

export function goToEdit(dir: 1 | -1) {
  const seq = seqNow();
  if (!seq) return;
  const t = editor().playhead;
  const pts = new Set<Time>([0, sequenceDuration(seq)]);
  for (const c of Object.values(seq.clips)) {
    pts.add(c.start);
    pts.add(clipEnd(c));
  }
  for (const m of seq.markers) pts.add(m.t);
  const sorted = [...pts].sort((a, b) => a - b);
  const next = dir > 0 ? sorted.find((x) => x > t) : [...sorted].reverse().find((x) => x < t);
  if (next != null) program.seek(next);
}

export function nudge(frames: number) {
  const seq = seqNow();
  if (!seq) return;
  const ids = editor().selection.filter((id) => seq.clips[id]);
  if (!ids.length) return activeTransport().step(frames);
  actSeq('Nudge', (s) => moveClips(s as Sequence, { clipIds: withLinked(s as Sequence, ids), delta: frames * frame(s as Sequence) }), { gesture: `nudge-${ids.join()}` });
}

/** Q / W: ripple-trim the clip under the playhead to the playhead. */
export function rippleTrimToPlayhead(side: 'start' | 'end') {
  const seq = seqNow();
  if (!seq) return;
  const t = editor().playhead;
  const ids = allTracks(seq).filter((tr) => !tr.locked).flatMap((tr) => clipsAt(seq, t, [tr.id]).map((c) => c.id));
  if (!ids.length) return;
  const ctx = makeContext(store.state, seq);
  actSeq(side === 'start' ? 'Ripple trim start' : 'Ripple trim end', (s) => {
    for (const id of ids) {
      const c = s.clips[id];
      if (!c) continue;
      if (side === 'start') trimClip(s as Sequence, ctx, id, 'start', t - c.start, 'ripple');
      else trimClip(s as Sequence, ctx, id, 'end', t - clipEnd(c), 'ripple');
    }
  });
  if (side === 'start') {
    const firstStart = Math.min(...ids.map((id) => seq.clips[id].start));
    program.seek(firstStart);
  }
}

export function addTransition(kind: TransitionKind = 'dissolve', which: 'video' | 'audio' | 'both' = 'both') {
  const seq = seqNow();
  if (!seq) return;
  const t = editor().playhead;
  const f = frame(seq);
  const dur = settings().defaultTransitionFrames * f;
  const tol = Math.round(f * 3);
  const sel = new Set(editor().selection);
  const tracks = allTracks(seq).filter((tr) => !tr.locked && (which === 'both' || tr.kind === which));
  const chosen = tracks.filter((tr) => {
    const ep = editPointNear(seq, tr.id, t, tol);
    if (!ep || (!ep.from && !ep.to)) return false;
    if (sel.size) return (ep.from && sel.has(ep.from.id)) || (ep.to && sel.has(ep.to.id));
    return tr.targeted;
  });
  if (!chosen.length && sel.size) {
    // Playhead away from the selection's edits: put transitions on the cuts at either
    // end of each selected clip, where it meets another clip.
    const points: { trackId: string; at: Time; audio: boolean }[] = [];
    for (const id of sel) {
      const c = seq.clips[id];
      const tr = c && tracks.find((x) => x.id === c.trackId);
      if (!c || !tr) continue;
      for (const at of [c.start, clipEnd(c)]) {
        const ep = editPointNear(seq, tr.id, at, 0);
        if (ep?.from && ep.to && !points.some((p) => p.trackId === tr.id && p.at === at)) points.push({ trackId: tr.id, at, audio: tr.kind === 'audio' });
      }
    }
    if (!points.length) return toast('The selected clips don’t meet another clip, so there’s no cut for a transition', 'info');
    actSeq(points.length > 1 ? 'Add transitions' : 'Add transition', (s) => {
      for (const p of points) addTransitionTo(s as Sequence, p.trackId, p.at, p.audio ? 'crossfade' : kind, dur, 0);
    });
    return;
  }
  if (!chosen.length) return toast('Move the playhead to an edit point on a targeted track', 'info');
  actSeq('Add transition', (s) => {
    for (const tr of chosen) addTransitionTo(s as Sequence, tr.id, t, tr.kind === 'audio' ? 'crossfade' : kind, dur, tol);
  });
}

export function toggleEnabled() {
  const seq = seqNow();
  if (!seq) return;
  const ids = editor().selection.filter((id) => seq.clips[id]);
  if (!ids.length) return;
  const on = !seq.clips[ids[0]].enabled;
  actSeq(on ? 'Enable clips' : 'Disable clips', (s) => {
    for (const id of ids) s.clips[id].enabled = on;
  });
}

export function toggleLink() {
  const seq = seqNow();
  if (!seq) return;
  const ids = editor().selection.filter((id) => seq.clips[id]);
  if (!ids.length) return;
  const linked = ids.some((id) => seq.clips[id].linkId);
  actSeq(linked ? 'Unlink' : 'Link', (s) => (linked ? unlinkClips(s as Sequence, ids) : linkClips(s as Sequence, ids)));
}

let clipboard: { clips: Clip[]; origin: Time } | null = null;
export function copySelection(cut = false) {
  const seq = seqNow();
  if (!seq) return;
  const ids = editor().selection.filter((id) => seq.clips[id]);
  if (!ids.length) return;
  const clips = ids.map((id) => structuredClone(seq.clips[id]) as Clip);
  clipboard = { clips, origin: Math.min(...clips.map((c) => c.start)) };
  if (cut) deleteSelection(false);
}
export function paste(insert = false) {
  const seq = seqNow();
  if (!seq || !clipboard) return;
  const at = editor().playhead;
  const cb = clipboard;
  const ids: string[] = [];
  let end = at;
  actSeq(insert ? 'Paste insert' : 'Paste', (s) => {
    const links = new Map<string, string>();
    const clips = cb.clips
      .filter((c) => allTracks(s as Sequence).some((t) => t.id === c.trackId))
      .map((c) => {
        const n = structuredClone(c);
        n.id = uid('c');
        n.start = at + (c.start - cb.origin);
        if (c.linkId) {
          if (!links.has(c.linkId)) links.set(c.linkId, uid('l'));
          n.linkId = links.get(c.linkId);
        }
        ids.push(n.id);
        end = Math.max(end, clipEnd(n));
        return n;
      });
    if (!clips.length) throw new Error('The copied clips came from tracks that no longer exist');
    placeClips(s as Sequence, clips, insert ? 'insert' : 'overwrite');
  });
  select(ids);
  program.seek(end);
}

export function selectAll() {
  const seq = seqNow();
  if (seq) select(Object.keys(seq.clips));
}

/** F: show the source frame of the clip under the playhead in the source viewer. */
export function matchFrame() {
  const seq = seqNow();
  if (!seq) return;
  const t = editor().playhead;
  const sel = editor().selection.map((id) => seq.clips[id]).filter((c) => c && c.start <= t && clipEnd(c) > t);
  const c = sel[0] ?? clipsAt(seq, t).filter((x) => x.type === 'media').sort((a, b) => trackOrder(seq, a.trackId) - trackOrder(seq, b.trackId))[0];
  if (!c?.mediaId) return;
  const m = store.state.media[c.mediaId];
  if (!m) return;
  const srcT = c.in + Math.round((t - c.start) * Math.abs(c.speed));
  source.loadSource(m, srcT);
  useEditor.setState({ activeViewer: 'source' });
}

export function addGenerated(kind: 'text' | 'color' | 'adjustment') {
  if (!seqNow()) newSequence();
  const seq = seqNow()!;
  const t = editor().playhead;
  const f = frame(seq);
  const dur = Math.round((5 * FLICKS) / f) * f;
  // The lowest free track above everything under the playhead, so the new clip sits
  // directly on top of the picture; a new track if there's none.
  const busy = (tr: Track) => clipsAt(seq, t, [tr.id]).length > 0 || Object.values(seq.clips).some((c) => c.trackId === tr.id && c.start >= t && c.start < t + dur);
  const top = seq.videoTracks.reduce((m, tr, i) => (busy(tr) ? i : m), -1);
  const track = seq.videoTracks.slice(top + 1).find((tr) => !tr.locked && !busy(tr));
  let id = '';
  actSeq(kind === 'text' ? 'Add title' : kind === 'color' ? 'Add color matte' : 'Add adjustment layer', (s) => {
    let tr = track ? s.videoTracks.find((x) => x.id === track.id) : undefined;
    if (!tr) {
      const nt = createTrack('video', s.videoTracks.length);
      addTrackTo(s as Sequence, nt);
      tr = s.videoTracks[s.videoTracks.length - 1];
    }
    const c = kind === 'text' ? createTextClip(tr.id, t, dur, 'Title') : kind === 'color' ? createColorClip(tr.id, t, dur) : createAdjustmentClip(tr.id, t, dur);
    id = c.id;
    placeClips(s as Sequence, [c], 'overwrite');
  });
  if (id) select([id]);
}

export function addTrack(kind: 'video' | 'audio') {
  actSeq(`Add ${kind} track`, (s) => {
    const list = kind === 'video' ? s.videoTracks : s.audioTracks;
    addTrackTo(s as Sequence, createTrack(kind, list.length));
  });
}

export function setSpeed(ids: string[], speed: number, ripple: boolean) {
  const seq = seqNow();
  if (!seq) return;
  actSeq('Change speed', (s) => {
    for (const id of withLinked(s as Sequence, ids)) setClipSpeed(s as Sequence, makeContext(store.state, s as Sequence), id, speed, ripple);
  });
}

export function undo() {
  const l = store.undo();
  if (l) toast(`Undid ${l}`, 'info');
}
export function redo() {
  const l = store.redo();
  if (l) toast(`Redid ${l}`, 'info');
}

export type { Project };
