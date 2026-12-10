/**
 * Stabilization analysis for video clips: measure camera motion across the frames a clip shows
 * (in an analysis worker) and keep it in the clip's Stabilize effect, inside the project, so it
 * travels with packages and needs no cache. The renderer smooths and applies it in real time.
 */
import type { Clip, Effect, Sequence } from '@core/model';
import { clipFrames, mediaFps } from '@core/maskfile';
import { encodeMotion, stabilizeCorrection } from '@core/tracking';
import { analyzeMotion } from '@engine/analysis';
import { actSeq, store } from '../state/project';
import { removeJob, toast, upsertJob, useEditor } from '../state/editor';
import { framesToAnalyze } from './matte';

export type StabilizeState = { kind: 'none' } | { kind: 'ok'; frames: number; zoom: number; needed: number } | { kind: 'stale'; reason: string };

export function stabilizeState(seq: Sequence, clip: Clip, fx: Effect): StabilizeState {
  const r = stabilizeCorrection(fx.params);
  if (!r) return { kind: 'none' };
  const need = framesToAnalyze(seq, clip);
  if (need && (need.first < r.m.first || need.first + need.count > r.m.first + r.m.poses.length))
    return { kind: 'stale', reason: 'The clip now shows frames that weren’t analyzed, and they play without stabilization. Analyze it again.' };
  return { kind: 'ok', frames: r.m.poses.length, zoom: r.c.scale, needed: r.c.needed };
}

const jobId = (clipId: string) => `stabilize-${clipId}`;
const running = new Map<string, AbortController>();

/** Progress of a running analysis (0 to 1), or null. */
export function useStabilizeProgress(clipId: string): number | null {
  return useEditor((s) => {
    const j = s.jobs[jobId(clipId)];
    return j && j.state === 'running' ? Math.max(0, j.progress) : null;
  });
}

export async function analyzeStabilize(seqId: string, clipId: string, fxId: string): Promise<boolean> {
  const seq = store.state.sequences[seqId];
  const clip = seq?.clips[clipId];
  const m = clip?.mediaId ? store.state.media[clip.mediaId] : undefined;
  if (!clip || !m) return false;
  if (m.kind !== 'video') {
    toast('Stabilize works on video clips. Stills don’t move.', 'info');
    return false;
  }
  // The renderer reads this file for the clip, so its frames are the ones analyzed.
  const path = m.decodable ? m.path : (m.optimized?.path ?? m.proxy?.path);
  if (!path) {
    toast(`${m.name} needs optimized media before it can be analyzed. It's created automatically on import, or from the media pool.`, 'info');
    return false;
  }
  if (running.has(clipId)) return false;
  const ac = new AbortController();
  running.set(clipId, ac);
  const id = jobId(clipId);
  upsertJob({ id, label: `Stabilize ${clip.name}`, progress: 0, state: 'running', cancel: () => ac.abort() });
  try {
    const { first, count } = framesToAnalyze(seq, clip)!;
    const fps = mediaFps(m);
    const r = await analyzeMotion(path, fps, first, count, (p) => upsertJob({ id, progress: p, detail: `${Math.round(p * count)} of ${count} frames` }), ac.signal);
    const ref = Math.max(0, clipFrames(clip, m).first - first);
    actSeq('Analyze stabilization', (s) => {
      const e = s.clips[clipId]?.video?.effects.find((x) => x.id === fxId);
      if (e) e.params.motion = { value: encodeMotion(first, fps, r.aspect, r.steps, ref) };
    });
    removeJob(id);
    if (r.measured < 0.5) toast(`Stabilize found too little detail in ${Math.round((1 - r.measured) * 100)}% of ${clip.name} to measure its motion, and left those frames as they are.`, 'info');
    else toast(`Stabilization ready: ${count} ${count === 1 ? 'frame' : 'frames'}`, 'ok');
    return true;
  } catch (e) {
    if (ac.signal.aborted) {
      upsertJob({ id, state: 'cancelled' });
      setTimeout(() => removeJob(id), 1500);
      return false;
    }
    removeJob(id);
    toast(`Couldn't analyze ${clip.name}: ${(e as Error).message}`, 'error');
    return false;
  } finally {
    running.delete(clipId);
  }
}
