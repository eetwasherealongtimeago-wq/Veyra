/**
 * Scene cut detection for video: find where a clip (or a whole file in the media pool) changes
 * to another shot, then cut the clip there or mark the changes. The analysis runs in the
 * analysis workers on small frames, so it's quick and needs no model; results are kept for the
 * session so the dialog reopens at once.
 */
import type { MediaItem, Sequence } from '@core/model';
import { clipFrames, mediaFps } from '@core/maskfile';
import { cutScores, type FrameChanges } from '@core/scenes';
import { FLICKS, frameDuration, type Time } from '@core/time';
import { addMarker, clipEnd, razorClips } from '@core/timeline';
import { analyzeSceneChanges } from '@engine/analysis';
import { act, activeSequence, store } from '../state/project';
import { editor, removeJob, toast, upsertJob, useEditor } from '../state/editor';

export type SceneTarget = { kind: 'clip'; seqId: string; clipId: string } | { kind: 'media'; mediaId: string };

export interface SceneAnalysis {
  path: string;
  fps: number;
  /** First source frame analyzed; frame indices below are relative to it. */
  first: number;
  changes: FrameChanges;
  scores: Float32Array;
}

/** The file the picture is decoded from, as the viewer reads it. */
const readable = (m: MediaItem) => (m.decodable ? m.path : (m.optimized?.path ?? m.proxy?.path ?? null));

export function targetMedia(t: SceneTarget): MediaItem | null {
  if (t.kind === 'media') return store.state.media[t.mediaId] ?? null;
  const c = store.state.sequences[t.seqId]?.clips[t.clipId];
  return c?.mediaId ? (store.state.media[c.mediaId] ?? null) : null;
}

export function targetName(t: SceneTarget): string {
  if (t.kind === 'clip') return store.state.sequences[t.seqId]?.clips[t.clipId]?.name ?? 'the clip';
  return store.state.media[t.mediaId]?.name ?? 'the file';
}

/** Why a target can't be analyzed, or null when it can. */
export function cantDetect(t: SceneTarget): string | null {
  const m = targetMedia(t);
  if (!m || m.kind !== 'video' || !m.video) return 'Scene detection works on video clips.';
  if (!readable(m)) return `${m.name} needs optimized media first. It's created on import, or from the media pool.`;
  if (t.kind === 'clip') {
    const c = store.state.sequences[t.seqId]?.clips[t.clipId];
    if (!c) return 'The clip is no longer in the sequence.';
    if (c.freezeAt != null) return `${c.name} is a freeze frame, so it has no cuts.`;
    if (c.speed < 0) return `${c.name} plays in reverse. Detect scenes on the media in the media pool, or play it forward first.`;
  }
  return null;
}

function framesOf(t: SceneTarget, m: MediaItem): { first: number; count: number } {
  if (t.kind === 'clip') return clipFrames(store.state.sequences[t.seqId].clips[t.clipId], m);
  return { first: 0, count: Math.max(1, Math.floor((m.duration / FLICKS) * mediaFps(m) + 1e-4)) };
}

const cache = new Map<string, SceneAnalysis>();

export async function analyzeScenes(t: SceneTarget, onProgress: (p: number, detail: string) => void, signal: AbortSignal): Promise<SceneAnalysis> {
  const why = cantDetect(t);
  if (why) throw new Error(why);
  const m = targetMedia(t)!;
  const path = readable(m)!;
  const fps = mediaFps(m);
  const { first, count } = framesOf(t, m);
  const key = `${path}|${m.fingerprint}|${fps}|${first}|${count}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const id = `scenes-${t.kind === 'clip' ? t.clipId : t.mediaId}`;
  const ac = new AbortController();
  signal.addEventListener('abort', () => ac.abort(), { once: true });
  upsertJob({ id, label: `Detect scenes in ${targetName(t)}`, progress: 0, state: 'running', cancel: () => ac.abort() });
  try {
    const changes = await analyzeSceneChanges(
      path,
      fps,
      first,
      count,
      (p) => {
        const detail = `${Math.round(p * count)} of ${count} frames`;
        upsertJob({ id, progress: p, detail });
        onProgress(p, detail);
      },
      ac.signal,
    );
    const a: SceneAnalysis = { path, fps, first, changes, scores: cutScores(changes) };
    if (cache.size > 16) cache.delete(cache.keys().next().value!);
    cache.set(key, a);
    return a;
  } finally {
    removeJob(id);
  }
}

/** Sequence time where source frame `frame` starts showing in the clip, on the sequence's frame grid. */
function seqTimeOf(seq: Sequence, clipId: string, fps: number, frame: number): Time {
  const c = seq.clips[clipId];
  const fr = frameDuration(seq.settings.frameRate);
  const t = c.start + ((frame / fps) * FLICKS - c.in) / c.speed;
  return Math.round(t / fr) * fr;
}

/** Source frames where a new scene starts, as times in the target (sequence time for a clip). */
export function cutTimes(t: SceneTarget, a: SceneAnalysis, cuts: number[]): Time[] {
  if (t.kind === 'media') return cuts.map((i) => Math.round(((a.first + i) / a.fps) * FLICKS));
  const seq = store.state.sequences[t.seqId];
  const c = seq?.clips[t.clipId];
  if (!c) return [];
  const times = cuts.map((i) => seqTimeOf(seq, t.clipId, a.fps, a.first + i)).filter((x) => x > c.start && x < clipEnd(c));
  return [...new Set(times)].sort((x, y) => x - y);
}

/** Cut the clip (and the clips linked to it) where each scene starts, as one undo step. */
export function cutAtScenes(t: Extract<SceneTarget, { kind: 'clip' }>, times: Time[]): number {
  const name = targetName(t);
  let n = 0;
  act('Cut at scene changes', (p) => {
    const s = p.sequences[t.seqId] as Sequence;
    // Right to left, so the original clip is always the piece that holds the next cut.
    for (const at of [...times].sort((x, y) => y - x)) if (razorClips(s, at, [t.clipId]).length) n++;
  });
  if (n) toast(`${name} is cut into ${n + 1} clips, one per scene.`, 'ok');
  return n;
}

/** Mark each scene change: on the clip, or on the media for a file in the media pool. */
export function markScenes(t: SceneTarget, times: Time[]): number {
  if (!times.length) return 0;
  if (t.kind === 'media') {
    act('Mark scene changes', (p) => {
      times.forEach((x, i) => addMarker(p.media[t.mediaId].markers, x, `Scene ${i + 2}`, 'yellow'));
    });
  } else {
    const start = store.state.sequences[t.seqId].clips[t.clipId].start;
    act('Mark scene changes', (p) => {
      times.forEach((x, i) => addMarker(p.sequences[t.seqId].clips[t.clipId].markers, x - start, `Scene ${i + 2}`, 'yellow'));
    });
  }
  toast(`${times.length} scene ${times.length === 1 ? 'change is' : 'changes are'} marked on ${targetName(t)}.`, 'ok');
  return times.length;
}

/** The selected video clip, or the top video clip under the playhead. */
export function sceneTargetAtPlayhead(): SceneTarget | null {
  const seq = activeSequence();
  if (!seq) return null;
  const isVideo = (id: string) => {
    const c = seq.clips[id];
    return !!c?.mediaId && store.state.media[c.mediaId]?.kind === 'video' && seq.videoTracks.some((tr) => tr.id === c.trackId);
  };
  const sel = editor().selection.find(isVideo);
  if (sel) return { kind: 'clip', seqId: seq.id, clipId: sel };
  const t = editor().playhead;
  for (const tr of [...seq.videoTracks].reverse()) {
    const c = Object.values(seq.clips).find((x) => x.trackId === tr.id && x.start <= t && clipEnd(x) > t && isVideo(x.id));
    if (c) return { kind: 'clip', seqId: seq.id, clipId: c.id };
  }
  return null;
}

export function openSceneDialog(t: SceneTarget | null = sceneTargetAtPlayhead()) {
  if (!t) {
    toast('Select a video clip, or put the playhead over one, to detect its scenes.', 'info');
    return;
  }
  const why = cantDetect(t);
  if (why) {
    toast(why, 'info');
    return;
  }
  useEditor.setState({ dialog: { kind: 'scenes', target: t } });
}
