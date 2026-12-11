/**
 * Smart reframe: make a version of a sequence in another shape (vertical for phones, square,
 * 4:5) whose clips follow their subject, or reframe chosen clips in the sequence they're in.
 * The subject is found on a few frames a second with the subject model the photo tools use,
 * hard cuts inside a clip come from scene detection, and the result is position keyframes on
 * clips set to fill the frame, so it stays editable.
 */
import type { Clip, MediaItem, Param, Sequence } from '@core/model';
import { clipFrames, mediaFps } from '@core/maskfile';
import { positionKeys, reframePath, type ReframeOptions, type Sample } from '@core/reframe';
import { cutScores, detectCuts } from '@core/scenes';
import { FLICKS } from '@core/time';
import { duplicateSequence } from '@core/timeline';
import { analyzeSceneChanges } from '@engine/analysis';
import { act, activeSequence, store } from '../state/project';
import { editor, toast, useEditor } from '../state/editor';
import { aiHasGpu, runAi } from './ai';
import { program } from './transport';

export const ASPECTS = [
  { id: '9:16', w: 9, h: 16, label: '9:16', note: 'Vertical, for phones' },
  { id: '4:5', w: 4, h: 5, label: '4:5', note: 'Portrait posts' },
  { id: '1:1', w: 1, h: 1, label: '1:1', note: 'Square' },
  { id: '16:9', w: 16, h: 9, label: '16:9', note: 'Widescreen' },
] as const;
export type AspectId = (typeof ASPECTS)[number]['id'];

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** The new frame size: the short side stays, the long side follows the shape. */
export function reframedSize(W: number, H: number, aspect: AspectId): { width: number; height: number } {
  const a = ASPECTS.find((x) => x.id === aspect)!;
  const short = Math.min(W, H);
  return a.w <= a.h ? { width: even(short), height: even((short * a.h) / a.w) } : { width: even((short * a.w) / a.h), height: even(short) };
}

const readable = (m: MediaItem) => (m.decodable ? m.path : (m.optimized?.path ?? m.proxy?.path ?? null));

/** Video clips that can be reframed: the given ones, or every one on the video tracks. */
export function reframable(seq: Sequence, ids?: string[]): Clip[] {
  const tracks = new Set(seq.videoTracks.map((t) => t.id));
  return (ids ? ids.map((id) => seq.clips[id]) : Object.values(seq.clips)).filter((c): c is Clip => !!c && tracks.has(c.trackId) && c.type === 'media' && !!c.mediaId && store.state.media[c.mediaId]?.kind === 'video' && !!c.video && c.speed > 0 && c.freezeAt == null);
}

export interface ClipSubject {
  clipId: string;
  samples: Sample[];
  cuts: number[];
}

/** Find the subject through a clip (a few frames a second) and the cuts inside it. Null when stopped. */
export async function clipSubject(seq: Sequence, c: Clip, onProgress: (p: number) => void, signal: AbortSignal): Promise<ClipSubject | null> {
  const m = store.state.media[c.mediaId!];
  const path = readable(m);
  if (!path) throw new Error(`${m.name} needs optimized media first`);
  const fps = mediaFps(m);
  const { first, count } = clipFrames(c, m);
  const step = Math.max(1, Math.round(fps / 4));
  const frames: number[] = [];
  for (let f = first; f < first + count; f += step) frames.push(f);
  if (frames[frames.length - 1] !== first + count - 1 && count > 1) frames.push(first + count - 1);
  const clipT = (f: number) => Math.max(0, ((f + 0.5) / fps) * FLICKS - c.in) / c.speed / FLICKS;
  const model = (await aiHasGpu()) ? 'birefnet-lite' : 'modnet';
  const changes = await analyzeSceneChanges(path, fps, first, count, (p) => onProgress(p * 0.1), signal);
  if (signal.aborted) return null;
  const cuts = detectCuts(changes, cutScores(changes), 1, Math.max(4, Math.round(fps / 2))).map((i) => clipT(first + i));
  const r = await runAi(
    { task: 'subjectBoxes', model, path, times: frames.map((f) => (f + 0.5) / fps), maxSide: model === 'modnet' ? 512 : 768 },
    { purpose: 'Smart reframe', label: `Finding the subject in ${c.name}`, onProgress: (p) => onProgress(0.1 + p * 0.9), signal },
  );
  if (!r) return null;
  return { clipId: c.id, samples: frames.map((f, i) => ({ t: clipT(f), box: r.boxes[i] })), cuts };
}

/** Fill and position keyframes that frame a clip's subject in a W × H frame. */
export function framing(c: Clip, s: ClipSubject, W: number, H: number, o: ReframeOptions): { x: Param; y: Param } {
  const m = store.state.media[c.mediaId!];
  const v = m.video!;
  const rot90 = Math.abs(v.rotation) % 180 === 90;
  const nw = (rot90 ? v.height : v.width) * (v.pixelAspect || 1);
  const nh = rot90 ? v.width : v.height;
  const sc = c.video!.transform.scale;
  const extra = sc.keys?.length ? 1 : Math.max(1, sc.value / 100);
  const k = Math.max(W / nw, H / nh) * extra;
  const picW = nw * k;
  const picH = nh * k;
  const path = reframePath(s.samples, s.cuts, c.duration / FLICKS, { halfW: Math.min(0.5, W / picW / 2), halfH: Math.min(0.5, H / picH / 2) }, o);
  const keys = positionKeys(path, picW, picH, FLICKS);
  const param = (ks: typeof keys.x): Param => (ks.length > 1 && ks.some((q) => q.v !== ks[0].v) ? { value: ks[0].v, keys: ks } : { value: ks[0]?.v ?? 0 });
  return { x: param(keys.x), y: param(keys.y) };
}

export interface ReframeJob {
  seqId: string;
  /** A new sequence in this shape, or the clips in place. */
  aspect: AspectId | null;
  clipIds?: string[];
  name?: string;
  options: ReframeOptions;
}

/** Analyze and apply as one undo step. Returns the sequence reframed, or null if stopped. */
export async function runReframe(job: ReframeJob, onProgress: (done: number, total: number, p: number, name: string) => void, signal: AbortSignal): Promise<string | null> {
  const seq = store.state.sequences[job.seqId];
  const clips = reframable(seq, job.clipIds);
  const subjects: ClipSubject[] = [];
  // Each media range once: the same shot used twice is analyzed once.
  const seen = new Map<string, ClipSubject>();
  for (let i = 0; i < clips.length; i++) {
    const c = clips[i];
    const key = `${c.mediaId}|${c.in}|${c.duration}|${c.speed}`;
    let s = seen.get(key);
    if (!s) {
      const r = await clipSubject(seq, c, (p) => onProgress(i, clips.length, p, c.name), signal);
      if (!r) return null;
      s = r;
      seen.set(key, s);
    }
    subjects.push({ ...s, clipId: c.id });
  }
  const size = job.aspect ? reframedSize(seq.settings.width, seq.settings.height, job.aspect) : { width: seq.settings.width, height: seq.settings.height };
  let target = job.seqId;
  if (job.aspect) {
    // Opened in the same undo step, so undoing it goes back to this sequence.
    program.pause();
    store.apply('View', (d) => void (d.view[`playhead:${seq.id}`] = editor().playhead as never));
  }
  act(job.aspect ? 'Reframe sequence' : 'Smart reframe', (p) => {
    let s = p.sequences[job.seqId] as Sequence;
    // A duplicate gives clips new ids, in the same order.
    const idOf = new Map<string, string>();
    if (job.aspect) {
      const copy = duplicateSequence(seq, job.name || `${seq.name} ${job.aspect}`);
      copy.settings.width = size.width;
      copy.settings.height = size.height;
      const before = Object.keys(seq.clips);
      Object.keys(copy.clips).forEach((id, i) => idOf.set(before[i], id));
      p.sequences[copy.id] = copy;
      p.activeSequenceId = copy.id;
      target = copy.id;
      s = p.sequences[copy.id] as Sequence;
    }
    for (const sub of subjects) {
      const orig = seq.clips[sub.clipId];
      const c = s.clips[job.aspect ? (idOf.get(sub.clipId) ?? '') : sub.clipId];
      if (!c?.video) continue;
      const f = framing(orig, sub, size.width, size.height, job.options);
      c.video.fit = 'fill';
      c.video.transform.x = f.x;
      c.video.transform.y = f.y;
    }
  });
  if (job.aspect) {
    useEditor.setState({ playhead: 0, selection: [], selectedTransition: null });
    program.seek(0);
  }
  const name = store.state.sequences[target]?.name ?? '';
  toast(job.aspect ? `${name} is ready: ${subjects.length} ${subjects.length === 1 ? 'clip follows its' : 'clips follow their'} subject in ${size.width} × ${size.height}.` : `${subjects.length === 1 ? store.state.sequences[target].clips[subjects[0].clipId]?.name ?? 'The clip' : `${subjects.length} clips`} now ${subjects.length === 1 ? 'follows its' : 'follow their'} subject.`, 'ok');
  return target;
}

/** Sequence, Reframe for another shape. */
export function openReframeSequence() {
  const seq = activeSequence();
  if (!seq) return toast('Open a sequence first.', 'info');
  if (!reframable(seq).length) return toast('There are no video clips in this sequence to reframe.', 'info');
  useEditor.setState({ dialog: { kind: 'reframe', seqId: seq.id } });
}

/** Clip, Smart reframe: the selected video clips, in place. */
export function openReframeClips() {
  const seq = activeSequence();
  if (!seq) return toast('Open a sequence first.', 'info');
  const ids = reframable(seq, editor().selection).map((c) => c.id);
  if (!ids.length) return toast('Select video clips to reframe them around their subject.', 'info');
  useEditor.setState({ dialog: { kind: 'reframe', seqId: seq.id, clipIds: ids } });
}
