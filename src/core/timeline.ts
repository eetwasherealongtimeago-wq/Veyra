/**
 * Pure timeline edit operations. Every function mutates a Sequence in place and is
 * designed to run inside an Immer producer (see history.ts), which turns the
 * mutation into an undoable, journaled patch set.
 *
 * Invariant maintained by every operation: clips on one track never overlap.
 */
import { uid } from './ids';
import type { Clip, Marker, Project, Sequence, Track, Transition } from './model';
import { shiftKeys } from './params';
import { FLICKS, type Time } from './time';

export interface EditContext {
  /** Maximum source duration available for a clip (Infinity for stills/generators). */
  sourceDuration(clip: Clip): Time;
  /** Minimum clip duration (one sequence frame). */
  minDuration: Time;
}

export function makeContext(project: Project, seq: Sequence): EditContext {
  const frame = Math.round((705_600_000 * seq.settings.frameRate.den) / seq.settings.frameRate.num);
  return {
    minDuration: frame,
    sourceDuration(clip: Clip): Time {
      if (clip.type === 'media' && clip.mediaId) {
        const m = project.media[clip.mediaId];
        if (!m) return Infinity;
        return m.kind === 'image' ? Infinity : m.duration;
      }
      if (clip.type === 'nested' && clip.sequenceId) {
        const s = project.sequences[clip.sequenceId];
        return s ? sequenceDuration(s) : Infinity;
      }
      return Infinity;
    },
  };
}

export const clipEnd = (c: Clip): Time => c.start + c.duration;

/** Source time consumed by the clip. */
export const sourceSpan = (c: Clip): Time => Math.round(c.duration * Math.abs(c.speed));

export function allTracks(seq: Sequence): Track[] {
  return [...seq.videoTracks, ...seq.audioTracks];
}

export function findTrack(seq: Sequence, trackId: string): Track | undefined {
  return seq.videoTracks.find((t) => t.id === trackId) ?? seq.audioTracks.find((t) => t.id === trackId);
}

export function trackKind(seq: Sequence, trackId: string): 'video' | 'audio' | undefined {
  return findTrack(seq, trackId)?.kind;
}

export function clipsOnTrack(seq: Sequence, trackId: string): Clip[] {
  return Object.values(seq.clips)
    .filter((c) => c.trackId === trackId)
    .sort((a, b) => a.start - b.start);
}

export function sequenceDuration(seq: Sequence): Time {
  let end = 0;
  for (const c of Object.values(seq.clips)) end = Math.max(end, clipEnd(c));
  return end;
}

/** Clips whose time range contains t (start inclusive, end exclusive). */
export function clipsAt(seq: Sequence, t: Time, trackIds?: string[]): Clip[] {
  return Object.values(seq.clips).filter((c) => c.start <= t && t < clipEnd(c) && (!trackIds || trackIds.includes(c.trackId)));
}

/** Expand a selection with clips linked to it. */
export function withLinked(seq: Sequence, ids: Iterable<string>): string[] {
  const out = new Set<string>();
  const links = new Set<string>();
  for (const id of ids) {
    const c = seq.clips[id];
    if (!c) continue;
    out.add(id);
    if (c.linkId) links.add(c.linkId);
  }
  if (links.size) for (const c of Object.values(seq.clips)) if (c.linkId && links.has(c.linkId)) out.add(c.id);
  return [...out];
}

function isLocked(seq: Sequence, trackId: string): boolean {
  return findTrack(seq, trackId)?.locked ?? true;
}

function cloneClip(c: Clip): Clip {
  return JSON.parse(JSON.stringify(c)) as Clip;
}

function forEachParam(c: Clip, fn: (p: { keys?: { t: Time }[] }) => void): void {
  const visit = (o: unknown) => {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) {
      o.forEach(visit);
      return;
    }
    const rec = o as Record<string, unknown>;
    if ('value' in rec && 'keys' in rec && Array.isArray(rec.keys)) {
      fn(rec as { keys?: { t: Time }[] });
      return;
    }
    for (const v of Object.values(rec)) visit(v);
  };
  visit(c.video);
  visit(c.audio);
}

/** Shift all keyframes of a clip (keeps animation attached to source frames when the head moves). */
export function shiftClipKeys(c: Clip, delta: Time): void {
  if (!delta) return;
  forEachParam(c, (param) => shiftKeys(param as never, delta));
  for (const m of c.markers) m.t += delta;
}

/** Move the head of a clip by delta (positive = later), adjusting source in-point. */
function trimHead(c: Clip, delta: Time): void {
  c.start += delta;
  c.duration -= delta;
  c.in += Math.round(delta * c.speed);
  shiftClipKeys(c, -delta);
}

/**
 * Split a clip at sequence time `at`. Returns the new right-hand clip (or null
 * when `at` is not strictly inside the clip).
 */
export function splitClip(seq: Sequence, clipId: string, at: Time, rightLinkId?: string): Clip | null {
  const c = seq.clips[clipId];
  if (!c || at <= c.start || at >= clipEnd(c)) return null;
  const right = cloneClip(c);
  right.id = uid('clip');
  const offset = at - c.start;
  right.start = at;
  right.duration = c.duration - offset;
  right.in = c.in + Math.round(offset * c.speed);
  shiftClipKeys(right, -offset);
  right.markers = right.markers.filter((m) => m.t >= 0);
  c.duration = offset;
  c.markers = c.markers.filter((m) => m.t < offset);
  if (c.linkId) right.linkId = rightLinkId ?? uid('lnk');
  seq.clips[right.id] = right;
  // Transitions attached to the old clip's tail now belong to the right part.
  for (const tr of Object.values(seq.transitions)) if (tr.fromClipId === c.id) tr.fromClipId = right.id;
  return right;
}

/** Split every clip crossing `at` on the given tracks (all unlocked tracks by default). */
export function razor(seq: Sequence, at: Time, trackIds?: string[]): string[] {
  const linkMap = new Map<string, string>();
  const created: string[] = [];
  for (const c of clipsAt(seq, at)) {
    if (trackIds && !trackIds.includes(c.trackId)) continue;
    if (isLocked(seq, c.trackId) || at === c.start) continue;
    let rl: string | undefined;
    if (c.linkId) {
      rl = linkMap.get(c.linkId) ?? uid('lnk');
      linkMap.set(c.linkId, rl);
    }
    const r = splitClip(seq, c.id, at, rl);
    if (r) created.push(r.id);
  }
  return created;
}

/** Split only the given clips (and their linked partners) at `at`. */
export function razorClips(seq: Sequence, at: Time, clipIds: string[]): string[] {
  const ids = withLinked(seq, clipIds);
  const tracks = [...new Set(ids.map((id) => seq.clips[id]?.trackId).filter(Boolean) as string[])];
  const linkMap = new Map<string, string>();
  const created: string[] = [];
  for (const id of ids) {
    const c = seq.clips[id];
    if (!c || !tracks.includes(c.trackId) || isLocked(seq, c.trackId)) continue;
    let rl: string | undefined;
    if (c.linkId) {
      rl = linkMap.get(c.linkId) ?? uid('lnk');
      linkMap.set(c.linkId, rl);
    }
    const r = splitClip(seq, id, at, rl);
    if (r) created.push(r.id);
  }
  return created;
}

export function removeClip(seq: Sequence, clipId: string): void {
  delete seq.clips[clipId];
  for (const tr of Object.values(seq.transitions)) {
    if (tr.fromClipId === clipId) tr.fromClipId = null;
    if (tr.toClipId === clipId) tr.toClipId = null;
    if (!tr.fromClipId && !tr.toClipId) delete seq.transitions[tr.id];
  }
}

/** Remove everything on a track in [start, end), trimming/splitting clips that overlap. */
export function clearRange(seq: Sequence, trackId: string, start: Time, end: Time, except: Set<string> = new Set()): void {
  if (end <= start) return;
  for (const c of clipsOnTrack(seq, trackId)) {
    if (except.has(c.id)) continue;
    const ce = clipEnd(c);
    if (ce <= start || c.start >= end) continue;
    if (c.start >= start && ce <= end) {
      removeClip(seq, c.id);
    } else if (c.start < start && ce > end) {
      const right = splitClip(seq, c.id, end);
      if (right) right.linkId = c.linkId ? uid('lnk') : undefined;
      c.duration = start - c.start;
      detachTail(seq, c.id);
    } else if (c.start < start) {
      c.duration = start - c.start;
      detachTail(seq, c.id);
    } else {
      trimHead(c, end - c.start);
      detachHead(seq, c.id);
    }
  }
}

function detachTail(seq: Sequence, clipId: string) {
  for (const tr of Object.values(seq.transitions)) if (tr.fromClipId === clipId) tr.fromClipId = null;
}
function detachHead(seq: Sequence, clipId: string) {
  for (const tr of Object.values(seq.transitions)) if (tr.toClipId === clipId) tr.toClipId = null;
}

/** Shift all clips (and transitions) starting at or after `at` by delta on the given tracks. */
export function shiftAfter(seq: Sequence, trackIds: string[], at: Time, delta: Time, except: Set<string> = new Set()): void {
  if (!delta) return;
  for (const c of Object.values(seq.clips)) {
    if (except.has(c.id) || !trackIds.includes(c.trackId)) continue;
    if (c.start >= at) c.start += delta;
  }
  for (const tr of Object.values(seq.transitions)) if (trackIds.includes(tr.trackId) && tr.at >= at) tr.at += delta;
}

/** Tracks that follow ripple edits: sync-locked, unlocked tracks plus the explicitly affected ones. */
export function rippleTracks(seq: Sequence, affected: Iterable<string>): string[] {
  const set = new Set(affected);
  for (const t of allTracks(seq)) if (t.syncLock && !t.locked) set.add(t.id);
  return [...set].filter((id) => !isLocked(seq, id));
}

function trackIsClear(seq: Sequence, trackId: string, start: Time, end: Time, except: Set<string> = new Set()): boolean {
  return !Object.values(seq.clips).some((c) => c.trackId === trackId && !except.has(c.id) && c.start < end && clipEnd(c) > start);
}

export type EditMode = 'overwrite' | 'insert' | 'replace' | 'placeOnTop';

export interface EditItem {
  clip: Clip;
}

/**
 * Place new clips on the timeline at their `start` (all items share the same edit point).
 * insert: ripples downstream material on the target and sync-locked tracks.
 * overwrite: replaces whatever is under the new clips.
 */
export function placeClips(seq: Sequence, clips: Clip[], mode: EditMode = 'overwrite'): void {
  if (!clips.length) return;
  for (const c of clips) if (isLocked(seq, c.trackId)) throw new EditError(`Track ${findTrack(seq, c.trackId)?.name ?? ''} is locked`);
  if (mode === 'insert') {
    const at = Math.min(...clips.map((c) => c.start));
    const dur = Math.max(...clips.map((c) => clipEnd(c))) - at;
    const tracks = rippleTracks(seq, clips.map((c) => c.trackId));
    razor(seq, at, tracks);
    shiftAfter(seq, tracks, at, dur);
  } else if (mode === 'overwrite' || mode === 'replace') {
    for (const c of clips) clearRange(seq, c.trackId, c.start, clipEnd(c));
  }
  for (const c of clips) seq.clips[c.id] = c;
}

export class EditError extends Error {}

/** Delete clips, optionally closing the gaps they leave (ripple delete). */
export function deleteClips(seq: Sequence, clipIds: string[], ripple = false): void {
  const clips = clipIds.map((id) => seq.clips[id]).filter((c): c is Clip => !!c && !isLocked(seq, c.trackId));
  if (!clips.length) return;
  const removed = new Set(clips.map((c) => c.id));
  for (const c of clips) removeClip(seq, c.id);
  if (!ripple) return;
  // Merge removed ranges; process from latest to earliest so shifts don't interfere.
  const ranges = clips.map((c) => ({ s: c.start, e: clipEnd(c), track: c.trackId })).sort((a, b) => a.s - b.s);
  const merged: { s: number; e: number; tracks: Set<string> }[] = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r.s <= last.e) {
      last.e = Math.max(last.e, r.e);
      last.tracks.add(r.track);
    } else merged.push({ s: r.s, e: r.e, tracks: new Set([r.track]) });
  }
  for (const m of merged.reverse()) {
    const len = m.e - m.s;
    const targets = rippleTracks(seq, m.tracks).filter((id) => m.tracks.has(id) || trackIsClear(seq, id, m.s, m.e, removed));
    shiftAfter(seq, targets, m.e, -len);
  }
  fixTransitions(seq);
}

/** Close the gap on a track that contains time `at`. Returns the removed gap length. */
export function closeGapAt(seq: Sequence, trackId: string, at: Time): Time {
  const clips = clipsOnTrack(seq, trackId);
  let gapStart = 0;
  let gapEnd = Infinity;
  for (const c of clips) {
    if (clipEnd(c) <= at) gapStart = Math.max(gapStart, clipEnd(c));
    else if (c.start > at) {
      gapEnd = Math.min(gapEnd, c.start);
    } else return 0; // at is inside a clip
  }
  if (!Number.isFinite(gapEnd)) return 0;
  const len = gapEnd - gapStart;
  if (len <= 0) return 0;
  const targets = rippleTracks(seq, [trackId]).filter((id) => id === trackId || trackIsClear(seq, id, gapStart, gapEnd));
  shiftAfter(seq, targets, gapEnd, -len);
  fixTransitions(seq);
  return len;
}

/** Remove all gaps on a track (and sync-locked tracks that are free in the same ranges). */
export function closeAllGaps(seq: Sequence, trackId: string): void {
  for (let guard = 0; guard < 10000; guard++) {
    const clips = clipsOnTrack(seq, trackId);
    let cursor = 0;
    let found = false;
    for (const c of clips) {
      if (c.start > cursor) {
        closeGapAt(seq, trackId, cursor);
        found = true;
        break;
      }
      cursor = clipEnd(c);
    }
    if (!found) return;
  }
}

export interface MoveRequest {
  clipIds: string[];
  delta: Time;
  /** Map of source trackId → destination trackId (same kind). Missing = same track. */
  trackMap?: Record<string, string>;
  mode?: 'overwrite' | 'insert';
}

/** Move clips in time and/or across tracks. */
export function moveClips(seq: Sequence, req: MoveRequest): void {
  const ids = new Set(req.clipIds.filter((id) => seq.clips[id]));
  if (!ids.size) return;
  const moving = [...ids].map((id) => seq.clips[id]);
  for (const c of moving) {
    if (isLocked(seq, c.trackId)) throw new EditError('Cannot move clips on a locked track');
    const dest = req.trackMap?.[c.trackId] ?? c.trackId;
    if (isLocked(seq, dest)) throw new EditError('Destination track is locked');
    if (trackKind(seq, dest) !== trackKind(seq, c.trackId)) throw new EditError('Clips can only move to tracks of the same kind');
  }
  const minStart = Math.min(...moving.map((c) => c.start));
  const delta = Math.max(req.delta, -minStart);
  // Detach transitions that would no longer sit on a valid edit point.
  for (const c of moving) {
    for (const tr of Object.values(seq.transitions)) {
      const partner = tr.fromClipId === c.id ? tr.toClipId : tr.toClipId === c.id ? tr.fromClipId : undefined;
      if (partner === undefined) continue;
      if (partner && ids.has(partner)) continue; // both sides move together; re-anchored below
      if (partner === null) continue; // single-sided transition travels with its clip
      // A two-sided transition loses its meaning when the clips separate.
      delete seq.transitions[tr.id];
    }
  }
  // Lift moving clips off the timeline first so they don't collide with themselves.
  const snapshot = moving.map((c) => ({ c, dest: req.trackMap?.[c.trackId] ?? c.trackId }));
  for (const { c } of snapshot) delete seq.clips[c.id];
  if (req.mode === 'insert') {
    const at = minStart + delta;
    const end = Math.max(...snapshot.map(({ c }) => clipEnd(c))) + delta;
    const tracks = rippleTracks(seq, snapshot.map((s) => s.dest));
    razor(seq, at, tracks);
    shiftAfter(seq, tracks, at, end - at);
  } else {
    for (const { c, dest } of snapshot) clearRange(seq, dest, c.start + delta, clipEnd(c) + delta);
  }
  for (const { c, dest } of snapshot) {
    c.start += delta;
    c.trackId = dest;
    seq.clips[c.id] = c;
  }
  for (const tr of Object.values(seq.transitions)) {
    const from = tr.fromClipId ? seq.clips[tr.fromClipId] : null;
    const to = tr.toClipId ? seq.clips[tr.toClipId] : null;
    const ref = from ?? to;
    if (ref) tr.trackId = ref.trackId;
  }
  fixTransitions(seq);
}

function neighbours(seq: Sequence, c: Clip): { prev: Clip | null; next: Clip | null } {
  const list = clipsOnTrack(seq, c.trackId);
  const i = list.findIndex((x) => x.id === c.id);
  return { prev: i > 0 ? list[i - 1] : null, next: i >= 0 && i < list.length - 1 ? list[i + 1] : null };
}

export type TrimMode = 'normal' | 'ripple' | 'roll';

/**
 * Trim a clip edge by delta (positive = later). Returns the delta actually applied
 * after clamping to available media, neighbours and minimum duration.
 */
export function trimClip(seq: Sequence, ctx: EditContext, clipId: string, edge: 'start' | 'end', delta: Time, mode: TrimMode = 'normal'): Time {
  const c = seq.clips[clipId];
  if (!c || isLocked(seq, c.trackId) || !delta) return 0;
  const { prev, next } = neighbours(seq, c);
  const srcMax = ctx.sourceDuration(c);
  const speed = Math.abs(c.speed) || 1;
  let d = delta;
  if (mode === 'roll') {
    const other = edge === 'end' ? next : prev;
    const adjacent = other && (edge === 'end' ? other.start === clipEnd(c) : clipEnd(other) === c.start);
    if (!other || !adjacent) return trimClip(seq, ctx, clipId, edge, delta, 'normal');
    const left = edge === 'end' ? c : other;
    const right = edge === 'end' ? other : c;
    const leftMax = ctx.sourceDuration(left);
    const rightSpeed = Math.abs(right.speed) || 1;
    const leftSpeed = Math.abs(left.speed) || 1;
    // left grows by d, right head moves by d
    const maxD = Math.min(right.duration - ctx.minDuration, Number.isFinite(leftMax) ? (leftMax - left.in) / leftSpeed - left.duration : Infinity);
    const minD = Math.max(-(left.duration - ctx.minDuration), -right.in / rightSpeed);
    d = clamp(d, minD, maxD);
    left.duration += d;
    trimHead(right, d);
    for (const tr of Object.values(seq.transitions)) if (tr.fromClipId === left.id && tr.toClipId === right.id) tr.at += d;
    return d + 0;
  }
  if (edge === 'end') {
    const maxBySource = Number.isFinite(srcMax) ? Math.floor((srcMax - c.in) / speed) - c.duration : Infinity;
    const maxByNext = mode === 'ripple' || !next ? Infinity : next.start - clipEnd(c);
    d = clamp(d, -(c.duration - ctx.minDuration), Math.min(maxBySource, maxByNext));
    const oldEnd = clipEnd(c);
    c.duration += d;
    if (mode === 'ripple') {
      const tracks = rippleTracks(seq, [c.trackId]);
      const okTracks = d < 0 ? tracks.filter((id) => id === c.trackId || trackIsClear(seq, id, oldEnd + d, oldEnd)) : tracks;
      shiftAfter(seq, okTracks, oldEnd, d, new Set([c.id]));
    }
  } else {
    const minBySource = -c.in / speed;
    const minByPrev = mode === 'ripple' || !prev ? -Infinity : clipEnd(prev) - c.start;
    d = clamp(d, Math.max(minBySource, minByPrev, -c.start), c.duration - ctx.minDuration);
    if (mode === 'ripple') {
      // Keep the clip's position; remove/add material at its head and pull/push downstream.
      const oldEnd = clipEnd(c);
      c.in += Math.round(d * c.speed);
      c.duration -= d;
      shiftClipKeys(c, -d);
      const tracks = rippleTracks(seq, [c.trackId]);
      const okTracks = d > 0 ? tracks.filter((id) => id === c.trackId || trackIsClear(seq, id, oldEnd - d, oldEnd)) : tracks;
      shiftAfter(seq, okTracks, oldEnd, -d, new Set([c.id]));
    } else {
      trimHead(c, d);
    }
  }
  fixTransitions(seq);
  return d + 0;
}

/** Slip: change which part of the source is shown without moving the clip. */
export function slipClip(seq: Sequence, ctx: EditContext, clipId: string, delta: Time): Time {
  const c = seq.clips[clipId];
  if (!c || isLocked(seq, c.trackId)) return 0;
  const srcMax = ctx.sourceDuration(c);
  const span = sourceSpan(c);
  const sd = Math.round(delta * c.speed);
  const newIn = clamp(c.in + sd, 0, Number.isFinite(srcMax) ? srcMax - span : Infinity);
  const applied = newIn - c.in;
  c.in = newIn;
  return applied;
}

/** Slide: move a clip between its neighbours, trimming them to compensate. */
export function slideClip(seq: Sequence, ctx: EditContext, clipId: string, delta: Time): Time {
  const c = seq.clips[clipId];
  if (!c || isLocked(seq, c.trackId)) return 0;
  const { prev, next } = neighbours(seq, c);
  let d = delta;
  const prevAdj = prev && clipEnd(prev) === c.start ? prev : null;
  const nextAdj = next && next.start === clipEnd(c) ? next : null;
  if (prevAdj) {
    const pMax = ctx.sourceDuration(prevAdj);
    const ps = Math.abs(prevAdj.speed) || 1;
    d = Math.max(d, -(prevAdj.duration - ctx.minDuration));
    if (Number.isFinite(pMax)) d = Math.min(d, (pMax - prevAdj.in) / ps - prevAdj.duration);
  } else if (prev) d = Math.max(d, clipEnd(prev) - c.start);
  else d = Math.max(d, -c.start);
  if (nextAdj) {
    const ns = Math.abs(nextAdj.speed) || 1;
    d = Math.min(d, nextAdj.duration - ctx.minDuration);
    d = Math.max(d, -nextAdj.in / ns);
  } else if (next) d = Math.min(d, next.start - clipEnd(c));
  d = Math.round(d);
  if (!d) return 0;
  if (prevAdj) prevAdj.duration += d;
  if (nextAdj) trimHead(nextAdj, d);
  c.start += d;
  for (const tr of Object.values(seq.transitions)) if (tr.fromClipId === c.id || tr.toClipId === c.id) tr.at += d;
  fixTransitions(seq);
  return d;
}

/** Change playback speed; ripple=true moves downstream clips, otherwise the clip is clamped to the gap. */
export function setClipSpeed(seq: Sequence, ctx: EditContext, clipId: string, speed: number, ripple = false): void {
  const c = seq.clips[clipId];
  if (!c || !Number.isFinite(speed) || speed === 0) return;
  const span = sourceSpan(c);
  const oldEnd = clipEnd(c);
  c.speed = speed;
  let dur = Math.max(ctx.minDuration, Math.round(span / Math.abs(speed)));
  if (!ripple) {
    const { next } = neighbours(seq, c);
    if (next) dur = Math.min(dur, next.start - c.start);
  }
  // Reverse playback reads the source backwards from in + span.
  c.duration = dur;
  if (ripple) shiftAfter(seq, rippleTracks(seq, [c.trackId]), oldEnd, clipEnd(c) - oldEnd, new Set([c.id]));
  fixTransitions(seq);
}

/** Insert or remove space at `at` on all unlocked tracks (sync-preserving). */
export function insertSpace(seq: Sequence, at: Time, length: Time): void {
  const tracks = allTracks(seq).filter((t) => !t.locked).map((t) => t.id);
  if (length > 0) {
    razor(seq, at, tracks);
    shiftAfter(seq, tracks, at, length);
  }
}

/** Ripple-delete a time range across tracks (e.g. text-based editing, delete In→Out). */
export function rippleDeleteRange(seq: Sequence, start: Time, end: Time, trackIds?: string[]): void {
  if (end <= start) return;
  const tracks = (trackIds ?? allTracks(seq).map((t) => t.id)).filter((id) => !isLocked(seq, id));
  for (const id of tracks) clearRange(seq, id, start, end);
  shiftAfter(seq, tracks, end, -(end - start));
  for (const m of seq.markers) if (m.t >= end) m.t -= end - start;
  fixTransitions(seq);
}

/** Lift a time range (leave a gap). */
export function liftRange(seq: Sequence, start: Time, end: Time, trackIds?: string[]): void {
  const tracks = (trackIds ?? allTracks(seq).map((t) => t.id)).filter((id) => !isLocked(seq, id));
  for (const id of tracks) clearRange(seq, id, start, end);
  fixTransitions(seq);
}

export function linkClips(seq: Sequence, ids: string[]): void {
  const link = uid('lnk');
  for (const id of ids) if (seq.clips[id]) seq.clips[id].linkId = link;
}

export function unlinkClips(seq: Sequence, ids: string[]): void {
  for (const id of ids) if (seq.clips[id]) delete seq.clips[id].linkId;
}

// ─── Transitions ────────────────────────────────────────────────────────────

/** Find the edit point nearest to `at` on a track. */
export function editPointNear(seq: Sequence, trackId: string, at: Time, tolerance: Time): { at: Time; from: Clip | null; to: Clip | null } | null {
  const clips = clipsOnTrack(seq, trackId);
  let best: { at: Time; from: Clip | null; to: Clip | null } | null = null;
  let bestDist = tolerance;
  for (let i = 0; i < clips.length; i++) {
    const c = clips[i];
    const candidates: { at: Time; from: Clip | null; to: Clip | null }[] = [];
    const prev = i > 0 ? clips[i - 1] : null;
    const next = i < clips.length - 1 ? clips[i + 1] : null;
    candidates.push({ at: c.start, from: prev && clipEnd(prev) === c.start ? prev : null, to: c });
    candidates.push({ at: clipEnd(c), from: c, to: next && next.start === clipEnd(c) ? next : null });
    for (const cand of candidates) {
      const d = Math.abs(cand.at - at);
      if (d <= bestDist) {
        best = cand;
        bestDist = d;
      }
    }
  }
  return best;
}

export function addTransition(seq: Sequence, trackId: string, at: Time, kind: Transition['kind'], duration: Time, tolerance = 0): Transition | null {
  const ep = editPointNear(seq, trackId, at, tolerance);
  if (!ep) return null;
  // Replace an existing transition on this edit point.
  for (const tr of Object.values(seq.transitions)) if (tr.trackId === trackId && tr.at === ep.at) delete seq.transitions[tr.id];
  const align = ep.from && ep.to ? 0.5 : ep.from ? 1 : 0;
  let dur = duration;
  if (ep.from) dur = Math.min(dur, ep.from.duration * (align === 0.5 ? 2 : 1));
  if (ep.to) dur = Math.min(dur, ep.to.duration * (align === 0.5 ? 2 : 1));
  const tr: Transition = {
    id: uid('tr'),
    trackId,
    kind,
    at: ep.at,
    duration: Math.max(1, dur),
    align,
    fromClipId: ep.from?.id ?? null,
    toClipId: ep.to?.id ?? null,
    easing: 'linear',
  };
  seq.transitions[tr.id] = tr;
  return tr;
}

/** Transition time range on the sequence. */
export function transitionRange(tr: Transition): { start: Time; end: Time } {
  const start = tr.at - Math.round(tr.duration * tr.align);
  return { start, end: start + tr.duration };
}

/** Drop transitions whose clips no longer meet at the edit point; re-anchor the rest. */
export function fixTransitions(seq: Sequence): void {
  for (const tr of Object.values(seq.transitions)) {
    const from = tr.fromClipId ? seq.clips[tr.fromClipId] : null;
    const to = tr.toClipId ? seq.clips[tr.toClipId] : null;
    if (tr.fromClipId && !from) tr.fromClipId = null;
    if (tr.toClipId && !to) tr.toClipId = null;
    if (from && to && (clipEnd(from) !== to.start || from.trackId !== to.trackId)) {
      delete seq.transitions[tr.id];
      continue;
    }
    if (!from && !to) {
      delete seq.transitions[tr.id];
      continue;
    }
    tr.at = from ? clipEnd(from) : to!.start;
    tr.trackId = (from ?? to)!.trackId;
    if (!from) tr.align = 0;
    if (!to) tr.align = 1;
  }
}

// ─── Markers ───────────────────────────────────────────────────────────────

export function addMarker(list: Marker[], t: Time, name = '', color: Marker['color'] = 'teal'): Marker {
  const existing = list.find((m) => m.t === t);
  if (existing) return existing;
  const m: Marker = { id: uid('mk'), t, duration: 0, name, note: '', color };
  list.push(m);
  list.sort((a, b) => a.t - b.t);
  return m;
}

// ─── Tracks ────────────────────────────────────────────────────────────────

export function addTrack(seq: Sequence, track: Track, index?: number): void {
  const list = track.kind === 'video' ? seq.videoTracks : seq.audioTracks;
  list.splice(index ?? list.length, 0, track);
  renumberTracks(seq);
}

export function removeTrack(seq: Sequence, trackId: string): void {
  const list = seq.videoTracks.some((t) => t.id === trackId) ? seq.videoTracks : seq.audioTracks;
  if (list.length <= 1) throw new EditError('A sequence needs at least one track of each kind');
  for (const c of Object.values(seq.clips)) if (c.trackId === trackId) removeClip(seq, c.id);
  const i = list.findIndex((t) => t.id === trackId);
  if (i >= 0) list.splice(i, 1);
  renumberTracks(seq);
}

function renumberTracks(seq: Sequence) {
  seq.videoTracks.forEach((t, i) => {
    if (/^V\d+$/.test(t.name)) t.name = `V${i + 1}`;
  });
  seq.audioTracks.forEach((t, i) => {
    if (/^A\d+$/.test(t.name)) t.name = `A${i + 1}`;
  });
}

/** Debug/validation: returns a list of invariant violations (empty when healthy). */
export function validateSequence(seq: Sequence): string[] {
  const errors: string[] = [];
  const trackIds = new Set(allTracks(seq).map((t) => t.id));
  for (const c of Object.values(seq.clips)) {
    if (!trackIds.has(c.trackId)) errors.push(`clip ${c.id} on missing track ${c.trackId}`);
    if (c.duration <= 0) errors.push(`clip ${c.id} has non-positive duration`);
    if (c.start < 0) errors.push(`clip ${c.id} starts before 0`);
    if (c.in < 0) errors.push(`clip ${c.id} has negative in point`);
  }
  for (const id of trackIds) {
    const list = clipsOnTrack(seq, id);
    for (let i = 1; i < list.length; i++) if (list[i].start < clipEnd(list[i - 1])) errors.push(`overlap on track ${id}: ${list[i - 1].id} / ${list[i].id}`);
  }
  return errors;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi);
}

/**
 * A copy of `seq` with its own ids for the sequence, tracks, clips, transitions and link
 * groups, so the copy can be edited, or nested in the original, without sharing render
 * state keyed by those ids.
 */
export function duplicateSequence(seq: Sequence, name = `${seq.name} copy`): Sequence {
  const copy = structuredClone(seq) as Sequence;
  copy.id = uid('seq');
  copy.name = name;
  copy.createdAt = Date.now();
  const tracks = new Map<string, string>();
  for (const t of [...copy.videoTracks, ...copy.audioTracks]) {
    const id = uid('trk');
    tracks.set(t.id, id);
    t.id = id;
  }
  const clips = new Map<string, string>();
  const links = new Map<string, string>();
  const nextClips: Record<string, Clip> = {};
  for (const c of Object.values(copy.clips)) {
    const id = uid('clip');
    clips.set(c.id, id);
    c.id = id;
    c.trackId = tracks.get(c.trackId) ?? c.trackId;
    if (c.linkId) {
      if (!links.has(c.linkId)) links.set(c.linkId, uid('lnk'));
      c.linkId = links.get(c.linkId);
    }
    nextClips[id] = c;
  }
  copy.clips = nextClips;
  const nextTransitions: Record<string, Transition> = {};
  for (const tr of Object.values(copy.transitions)) {
    tr.id = uid('tr');
    tr.trackId = tracks.get(tr.trackId) ?? tr.trackId;
    tr.fromClipId = tr.fromClipId ? (clips.get(tr.fromClipId) ?? null) : null;
    tr.toClipId = tr.toClipId ? (clips.get(tr.toClipId) ?? null) : null;
    nextTransitions[tr.id] = tr;
  }
  copy.transitions = nextTransitions;
  return copy;
}

/** 0.1 ms in flicks: see sourceSeconds. */
const REVERSE_NUDGE = Math.round(FLICKS * 1e-4);

/** The source time (seconds) a clip shows at sequence time `t`, as the renderer reads it. */
export function sourceSeconds(clip: Clip, t: Time, mediaDuration?: Time): number {
  if (clip.freezeAt !== undefined && clip.freezeAt !== null) return clip.freezeAt / FLICKS;
  const lt = t - clip.start;
  let st: number;
  if (clip.speed >= 0) st = clip.in + lt * clip.speed;
  // Reversed, a frame interval maps to (in + (duration - lt - fd)·s, in + (duration - lt)·s].
  // Sample just inside its upper end, so the first frame is the last one in the range and
  // the last frame is `in`. 0.1 ms is well clear of the 1 µs boundary tolerance (EDGE).
  else st = clip.in + (clip.duration - lt) * -clip.speed - REVERSE_NUDGE;
  const dur = mediaDuration ?? Infinity;
  return Math.max(0, Math.min(st, dur - 1)) / FLICKS;
}
