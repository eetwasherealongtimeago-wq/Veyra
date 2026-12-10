/**
 * Object trackers on video clips: draw a box on the program viewer, track it forward or backward
 * through the clip (in an analysis worker), then make a title, graphic or another clip follow it,
 * or have a Color window follow it. Track data lives on the clip, in the project.
 */
import { create } from 'zustand';
import type { Draft } from 'immer';
import type { Clip, MediaItem, Param, Project, Sequence } from '@core/model';
import { clipFrames, mediaFps } from '@core/maskfile';
import { evalParam } from '@core/params';
import { FLICKS, formatTimecode, frameDuration, type Time } from '@core/time';
import { clipEnd, sourceSeconds } from '@core/timeline';
import { sourceFrame, trackedFrames, trackerSample } from '@core/tracking';
import { uid } from '@core/ids';
import { trackRegion } from '@engine/analysis';
import { act, actSeq, store } from '../state/project';
import { removeJob, toast, upsertJob, useEditor } from '../state/editor';
import { transports } from './transport';
import { layerMapping, type Pt } from '../panels/TransformOverlay';

/** The tracker whose box the program viewer shows. */
export const useTrackerUi = create<{ active: { clipId: string; id: string } | null }>(() => ({ active: null }));

export const setActiveTracker = (clipId: string | null, id?: string) => useTrackerUi.setState({ active: clipId && id ? { clipId, id } : null });

const clipOf = (seqId: string, clipId: string) => store.state.sequences[seqId]?.clips[clipId];
const mediaOf = (clip: Clip | undefined): MediaItem | undefined => (clip?.mediaId ? store.state.media[clip.mediaId] : undefined);

/** The source frame a clip shows at sequence time `t`. */
export function frameAt(clip: Clip, m: MediaItem, t: Time): number {
  return sourceFrame(sourceSeconds(clip, t, m.duration), mediaFps(m));
}

/** Sequence time showing a source frame, for clips playing forward at any speed. */
function timeOfFrame(clip: Clip, m: MediaItem, frame: number): Time | null {
  if (clip.freezeAt != null || clip.speed <= 0) return null;
  const src = ((frame + 0.5) / mediaFps(m)) * FLICKS;
  const t = clip.start + (src - clip.in) / clip.speed;
  return t >= clip.start && t < clipEnd(clip) ? t : null;
}

function findTracker(c: Draft<Clip> | Clip | undefined, id: string) {
  return c?.video?.trackers?.find((t) => t.id === id);
}

/** A new tracker: a square box in the middle of the frame at the playhead. */
export function addTracker(seqId: string, clipId: string): void {
  const clip = clipOf(seqId, clipId);
  const m = mediaOf(clip);
  if (!clip || !m?.video || m.kind !== 'video') {
    toast('Trackers follow things in video clips.', 'info');
    return;
  }
  const t = useEditor.getState().playhead;
  const at = t >= clip.start && t < clipEnd(clip) ? t : clip.start;
  const f = frameAt(clip, m, at);
  const id = uid('trk');
  const n = (clip.video?.trackers?.length ?? 0) + 1;
  const side = 0.14;
  actSeq('Add tracker', (s) => {
    const c = s.clips[clipId];
    if (!c?.video) return;
    (c.video.trackers ??= []).push({ id, name: `Tracker ${n}`, w: (side * m.video!.height) / m.video!.width, h: side, fps: mediaFps(m), samples: { [f]: [0, 0, 1, 0] } });
  });
  setActiveTracker(clipId, id);
}

export function deleteTracker(seqId: string, clipId: string, id: string): void {
  actSeq('Delete tracker', (s) => {
    const c = s.clips[clipId];
    if (!c?.video?.trackers) return;
    c.video.trackers = c.video.trackers.filter((t) => t.id !== id);
    // Windows that followed it stay where they are now drawn.
    for (const node of c.video.grade.nodes) if (node.window.follow?.tracker === id) delete node.window.follow;
  });
  if (useTrackerUi.getState().active?.id === id) setActiveTracker(null);
}

export function renameTracker(clipId: string, id: string, name: string): void {
  actSeq('Rename tracker', (s) => {
    const t = findTracker(s.clips[clipId], id);
    if (t && name.trim()) t.name = name.trim();
  });
}

/** Place the box at the frame shown (x, y are fractions of the frame from its centre). */
export function placeTracker(clipId: string, id: string, frame: number, x: number, y: number, gesture: string): void {
  actSeq(
    'Move tracker',
    (s) => {
      const t = findTracker(s.clips[clipId], id);
      if (!t) return;
      const cur = trackerSample(t, frame);
      t.samples[frame] = [x, y, cur?.scale ?? 1, cur?.angle ?? 0];
    },
    { gesture },
  );
}

/** Resize the box (fractions of the frame width and height, at the scale shown). */
export function resizeTracker(clipId: string, id: string, frame: number, w: number, h: number, gesture: string): void {
  actSeq(
    'Resize tracker',
    (s) => {
      const t = findTracker(s.clips[clipId], id);
      if (!t) return;
      const k = trackerSample(t, frame)?.scale ?? 1;
      t.w = Math.max(0.01, Math.min(1, w / k));
      t.h = Math.max(0.01, Math.min(1, h / k));
    },
    { gesture },
  );
}

/** Forget the track on one side of the frame shown, keeping that frame. */
export function clearTrack(clipId: string, id: string, frame: number, side: 'before' | 'after'): void {
  actSeq(side === 'after' ? 'Clear track after playhead' : 'Clear track before playhead', (s) => {
    const t = findTracker(s.clips[clipId], id);
    if (!t) return;
    const keep = trackerSample(t, frame);
    for (const k of Object.keys(t.samples)) if (side === 'after' ? Number(k) > frame : Number(k) < frame) delete t.samples[k];
    if (keep && !t.samples[frame]) t.samples[frame] = [keep.x, keep.y, keep.scale, keep.angle];
  });
}

const jobId = (id: string) => `track-${id}`;
const running = new Map<string, AbortController>();
export const isTracking = (id: string) => running.has(id);
export const stopTracking = (id: string) => running.get(id)?.abort();

/** Progress of a running track (0 to 1), or null. */
export function useTrackProgress(id: string): number | null {
  return useEditor((s) => {
    const j = s.jobs[jobId(id)];
    return j && j.state === 'running' ? Math.max(0, j.progress) : null;
  });
}

/** Track the box from the frame at the playhead to the clip's end (1) or start (−1). */
export async function track(seqId: string, clipId: string, id: string, dir: 1 | -1): Promise<boolean> {
  const seq = store.state.sequences[seqId];
  const clip = clipOf(seqId, clipId);
  const m = mediaOf(clip);
  const tr = findTracker(clip, id);
  if (!seq || !clip || !m || !tr) return false;
  const path = m.decodable ? m.path : (m.optimized?.path ?? m.proxy?.path);
  if (!path) {
    toast(`${m.name} needs optimized media before it can be tracked. It's created automatically on import, or from the media pool.`, 'info');
    return false;
  }
  if (running.has(id)) return false;
  const playhead = useEditor.getState().playhead;
  if (playhead < clip.start || playhead >= clipEnd(clip)) {
    toast('Move the playhead onto the clip, to the frame where the box is on what you want to track.', 'info');
    return false;
  }
  const from = frameAt(clip, m, playhead);
  const range = clipFrames(clip, m);
  const to = dir > 0 ? range.first + range.count - 1 : range.first;
  if ((dir > 0 && from >= to) || (dir < 0 && from <= to)) {
    toast(dir > 0 ? 'The playhead is on the clip’s last frame. Track backward instead.' : 'The playhead is on the clip’s first frame. Track forward instead.', 'info');
    return false;
  }
  const s0 = trackerSample(tr, from)!;
  const ac = new AbortController();
  running.set(id, ac);
  const job = jobId(id);
  const label = dir > 0 ? 'Track forward' : 'Track backward';
  const gesture = `track-${id}-${Date.now()}`;
  upsertJob({ id: job, label: `${label}: ${tr.name}`, progress: 0, state: 'running', cancel: () => ac.abort() });
  // The frame it starts from is part of the track.
  actSeq(label, (s) => void (findTracker(s.clips[clipId], id)!.samples[from] = [s0.x, s0.y, s0.scale, s0.angle]), { gesture });
  try {
    const r = await trackRegion(
      path,
      mediaFps(m),
      from,
      to,
      { x: s0.x, y: s0.y, w: tr.w, h: tr.h, scale: s0.scale, angle: s0.angle },
      (samples, progress) => {
        upsertJob({ id: job, progress });
        if (!samples.length) return;
        actSeq(
          label,
          (s) => {
            const t = findTracker(s.clips[clipId], id);
            if (t) for (const [f, x, y, k, a] of samples) t.samples[f] = [x, y, k, a];
          },
          { gesture },
        );
        // Show where it got to.
        const at = timeOfFrame(clip, m, samples[samples.length - 1][0]);
        if (at != null) transports.program.seek(at);
      },
      ac.signal,
    );
    removeJob(job);
    const at = timeOfFrame(clip, m, r.last);
    const tc = at != null ? formatTimecode(at - (at % frameDuration(seq.settings.frameRate)), seq.settings.frameRate) : `frame ${r.last}`;
    if (ac.signal.aborted) toast(`Stopped at ${tc}.`, 'info');
    else if (r.lost) toast(`Lost the tracked area after ${tc}. Move the box onto it and track again from there.`, 'warn');
    else toast(`Tracked ${Math.abs(r.last - from) + 1} frames.`, 'ok');
    return true;
  } catch (e) {
    removeJob(job);
    toast(`Couldn't track ${clip.name}: ${(e as Error).message}`, 'error');
    return false;
  } finally {
    running.delete(id);
  }
}

/** Clips a tracker can drive: other clips with a picture that overlap the tracked one. */
export function followCandidates(seq: Sequence, clip: Clip): Clip[] {
  return Object.values(seq.clips).filter((c) => c.id !== clip.id && c.video && c.type !== 'adjustment' && c.start < clipEnd(clip) && clipEnd(c) > clip.start);
}

/**
 * Make another clip follow the tracked area: keyframes its position (and optionally scale and
 * rotation) on every frame where both clips play and the area is tracked, keeping where it sits
 * relative to the area at the playhead. One undo step.
 */
export function followTracker(seqId: string, clipId: string, id: string, targetId: string, opts: { scale: boolean; rotation: boolean }): number {
  const p = store.state;
  const seq = p.sequences[seqId];
  const clip = seq?.clips[clipId];
  const target = seq?.clips[targetId];
  const m = mediaOf(clip);
  const tr = findTracker(clip, id);
  if (!seq || !clip || !target?.video || !m || !tr) return 0;
  const frames = trackedFrames(tr);
  if (frames.length < 2) {
    toast('Track the area first, then make something follow it.', 'info');
    return 0;
  }
  const fd = frameDuration(seq.settings.frameRate);
  const lo = Math.max(clip.start, target.start);
  const hi = Math.min(clipEnd(clip), clipEnd(target));
  const point = (t: Time): { q: Pt; scale: number; angle: number } | null => {
    const f = frameAt(clip, m, t);
    if (f < frames[0] || f > frames[frames.length - 1]) return null;
    const s = trackerSample(tr, f)!;
    const map = layerMapping(p, seq, clip, t - clip.start);
    if (!map) return null;
    return { q: map.fwd([s.x * map.n.w, s.y * map.n.h]), scale: s.scale, angle: s.angle };
  };
  // Where the target sits relative to the area: at the playhead, or the first tracked frame they share.
  const ph = useEditor.getState().playhead;
  let t0 = ph >= lo && ph < hi && point(ph) ? ph : null;
  for (let t = lo; t0 == null && t < hi; t += fd) if (point(t)) t0 = t;
  if (t0 == null) {
    toast(`${target.name} and the tracked part of ${clip.name} don’t play at the same time.`, 'info');
    return 0;
  }
  const ref = point(t0)!;
  const tl0 = t0 - target.start;
  const tf = target.video.transform;
  const base = { x: evalParam(tf.x, tl0, 0), y: evalParam(tf.y, tl0, 0), scale: evalParam(tf.scale, tl0, 100), rotation: evalParam(tf.rotation, tl0, 0) };
  const keys: { t: Time; x: number; y: number; scale: number; rotation: number }[] = [];
  // One key per sequence frame, at the frame's start, as edits elsewhere place them.
  for (let t = Math.ceil(lo / fd) * fd; t < hi; t += fd) {
    const cur = point(t);
    if (!cur) continue;
    keys.push({
      t: t - target.start,
      x: base.x + cur.q[0] - ref.q[0],
      y: base.y + cur.q[1] - ref.q[1],
      scale: base.scale * (cur.scale / ref.scale),
      rotation: base.rotation + ((cur.angle - ref.angle) * 180) / Math.PI,
    });
  }
  if (!keys.length) return 0;
  const put = (param: Draft<Param>, values: { t: Time; v: number }[]) => {
    const first = values[0].t;
    const last = values[values.length - 1].t;
    const kept = (param.keys ?? []).filter((k) => k.t < first - fd / 2 || k.t > last + fd / 2);
    param.keys = [...kept, ...values.map((k) => ({ t: k.t, v: Math.round(k.v * 1000) / 1000, interp: 'linear' as const }))].sort((a, b) => a.t - b.t);
  };
  act(`Follow ${tr.name}`, (d: Draft<Project>) => {
    const v = d.sequences[seqId]?.clips[targetId]?.video;
    if (!v) return;
    put(v.transform.x, keys.map((k) => ({ t: k.t, v: k.x })));
    put(v.transform.y, keys.map((k) => ({ t: k.t, v: k.y })));
    if (opts.scale) put(v.transform.scale, keys.map((k) => ({ t: k.t, v: k.scale })));
    if (opts.rotation) put(v.transform.rotation, keys.map((k) => ({ t: k.t, v: k.rotation })));
  });
  toast(`${target.name} follows ${tr.name} for ${keys.length} ${keys.length === 1 ? 'frame' : 'frames'}.`, 'ok');
  return keys.length;
}
