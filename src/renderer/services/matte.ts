/**
 * Subject masks for video clips: analyze the frames a clip uses once, in the AI worker, and keep
 * the masks in the AI cache. The clip's Subject mask effect points at the file; the renderer
 * applies it in real time.
 */
import type { Clip, Sequence } from '@core/model';
import { clipFrames, maskInfo, mediaFps } from '@core/maskfile';
import { clipEnd, transitionRange } from '@core/timeline';
import { aiModel } from '@shared/ai';
import { actSeq, store } from '../state/project';
import { toast } from '../state/editor';
import { runAi } from './ai';

export type MatteModel = 'modnet' | 'birefnet-lite';

/** Frames a clip needs masks for, with the handles its transitions show. */
export function framesToAnalyze(seq: Sequence, clip: Clip): { first: number; count: number } | null {
  const m = clip.mediaId ? store.state.media[clip.mediaId] : undefined;
  if (!m) return null;
  let before = 0;
  let after = 0;
  for (const tr of Object.values(seq.transitions)) {
    const r = transitionRange(tr);
    if (tr.toClipId === clip.id) before = Math.max(before, clip.start - r.start);
    if (tr.fromClipId === clip.id) after = Math.max(after, r.end - clipEnd(clip));
  }
  return clipFrames(clip, m, before, after);
}

export type MaskState = { kind: 'none' } | { kind: 'ok'; frames: number } | { kind: 'stale'; short: string; reason: string } | { kind: 'missing' };

/** Whether a clip's mask is usable as is. */
export async function maskState(seq: Sequence, clip: Clip, path: string, model: string): Promise<MaskState> {
  if (!path) return { kind: 'none' };
  const need = framesToAnalyze(seq, clip);
  const info = maskInfo(path);
  if (!need || !info) return { kind: 'missing' };
  if (!(await window.veyra.fs.stat(path))) return { kind: 'missing' };
  if (info.model !== model) return { kind: 'stale', short: 'Other model', reason: `Analyzed with ${aiModel(info.model as MatteModel).name}. Analyze again to use ${aiModel(model as MatteModel).name}.` };
  if (need.first < info.first || need.first + need.count > info.first + info.count) return { kind: 'stale', short: 'Out of date', reason: 'The clip now shows frames that weren’t analyzed, and plays them without a mask. Analyze it again.' };
  return { kind: 'ok', frames: info.count };
}

const running = new Set<string>();
export const isAnalyzing = (clipId: string) => running.has(clipId);

export async function analyzeMask(seqId: string, clipId: string, fxId: string): Promise<boolean> {
  const seq = store.state.sequences[seqId];
  const clip = seq?.clips[clipId];
  const m = clip?.mediaId ? store.state.media[clip.mediaId] : undefined;
  const fx = clip?.video?.effects.find((e) => e.id === fxId);
  if (!clip || !m || !fx) return false;
  if (m.kind !== 'video') {
    toast('Subject masks work on video clips.', 'info');
    return false;
  }
  const path = m.decodable ? m.path : (m.optimized?.path ?? m.proxy?.path);
  if (!path) {
    toast(`${m.name} needs optimized media before it can be analyzed. It's created automatically on import, or from the media pool.`, 'info');
    return false;
  }
  if (running.has(clipId)) return false;
  running.add(clipId);
  try {
    const model = String(fx.params.model?.value ?? 'modnet') as MatteModel;
    const { first, count } = framesToAnalyze(seq, clip)!;
    const r = await runAi(
      { task: 'matteVideo', model, path, fps: mediaFps(m), first, count, maxSide: model === 'modnet' ? 512 : 768 },
      { label: `Subject mask for ${clip.name}`, purpose: 'Subject mask' },
    );
    if (!r) return false;
    const dir = `${await window.veyra.fs.cacheDir('ai')}/masks`;
    await window.veyra.fs.mkdir(dir);
    const out = `${dir}/${m.id}-${model}-${first}-${count}-${Date.now()}.vmask`;
    await window.veyra.fs.writeBinary(out, r.file);
    actSeq('Analyze subject mask', (s) => {
      const e = s.clips[clipId]?.video?.effects.find((x) => x.id === fxId);
      if (e) e.params.mask = { value: out };
    });
    toast(`Subject mask ready: ${count} ${count === 1 ? 'frame' : 'frames'}`, 'ok');
    return true;
  } catch (e) {
    toast(`Couldn't analyze ${clip.name}: ${(e as Error).message}`, 'error');
    return false;
  } finally {
    running.delete(clipId);
  }
}
