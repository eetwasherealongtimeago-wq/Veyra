/**
 * Remove pauses and filler words: measure the audio level of the clips in a sequence (from the
 * waveform peaks the timeline already caches), find stretches where nobody speaks and, in
 * transcribed clips, filler words, then close them up on every unlocked track in one undo step.
 */
import type { Clip, Sequence } from '@core/model';
import { FLICKS, frameDuration, type Time } from '@core/time';
import { autoThreshold, isFiller, levelsDb, mergeRanges, quietRuns, type PauseOptions } from '@core/pauses';
import { allTracks, clipEnd, rippleDeleteRange, withLinked } from '@core/timeline';
import { act, activeSequence, store } from '../state/project';
import { editor, toast, useEditor } from '../state/editor';
import { peaksFor } from './media';

/** Grid the pauses are found on: 10 ms. */
export const BINS = 100;

export interface PauseAnalysis {
  seqId: string;
  /** Sequence time of bin 0. */
  start: Time;
  /** Where a checked clip plays. */
  covered: Uint8Array;
  /** Loudest checked clip per bin, dBFS. */
  level: Float32Array;
  auto: number;
  /** Filler words of transcribed clips, in sequence time. */
  fillers: { start: Time; end: Time; text: string }[];
  /** Whether any checked clip has a transcript. */
  transcribed: boolean;
  clips: number;
  /** The selected clips were checked, rather than every audio clip. */
  selection: boolean;
}

export interface PauseCut {
  start: Time;
  end: Time;
  pause: boolean;
  fillers: string[];
}

/** Audio clips to check: the selection (with linked clips), else every audible audio clip, inside In and Out if set. */
export function pauseScope(seq: Sequence): { clips: Clip[]; start: Time; end: Time; selection: boolean } | null {
  const audioTracks = new Set(seq.audioTracks.filter((t) => !t.muted).map((t) => t.id));
  const isAudio = (c: Clip | undefined): c is Clip => !!c && audioTracks.has(c.trackId) && !!c.mediaId && !!store.state.media[c.mediaId]?.audio && c.enabled !== false && c.freezeAt == null && c.speed > 0;
  const sel = withLinked(seq, editor().selection.filter((id) => seq.clips[id]));
  let clips = sel.map((id) => seq.clips[id]).filter(isAudio);
  let lo = -Infinity;
  let hi = Infinity;
  const selection = clips.length > 0;
  if (!selection) {
    clips = Object.values(seq.clips).filter(isAudio);
    if (seq.inPoint != null && seq.outPoint != null && seq.outPoint > seq.inPoint) {
      lo = seq.inPoint;
      hi = seq.outPoint;
    }
  }
  if (!clips.length) return null;
  const start = Math.max(lo, Math.min(...clips.map((c) => c.start)));
  const end = Math.min(hi, Math.max(...clips.map(clipEnd)));
  return end > start ? { clips, start, end, selection } : null;
}

/** Level of a set of clips on a sequence-time grid (BINS a second from `start`): the loudest clip per bin, and where any plays. */
export async function levelGrid(clips: Clip[], start: Time, end: Time): Promise<{ covered: Uint8Array; level: Float32Array; auto: number }> {
  const n = Math.max(1, Math.ceil(((end - start) / FLICKS) * BINS));
  const covered = new Uint8Array(n);
  const level = new Float32Array(n).fill(-90);
  const peaks = await Promise.all(clips.map((c) => peaksFor(store.state.media[c.mediaId!], c.audio?.stream ?? 0)));
  if (clips.length && !peaks.some(Boolean)) throw new Error('The audio of these clips can’t be read yet. Wait for their waveforms to appear, then try again.');
  clips.forEach((c, k) => {
    const pk = peaks[k];
    if (!pk) return;
    const a = Math.max(0, Math.floor(((c.start - start) / FLICKS) * BINS));
    const b = Math.min(n, Math.ceil(((clipEnd(c) - start) / FLICKS) * BINS));
    const lv = levelsDb(pk.data);
    const per = pk.binsPerSec / BINS;
    for (let i = a; i < b; i++) {
      covered[i] = 1;
      const src = (c.in + (start + (i / BINS) * FLICKS - c.start) * c.speed) / FLICKS;
      const j0 = Math.floor(src * pk.binsPerSec);
      const j1 = Math.max(j0 + 1, Math.floor(j0 + per * c.speed));
      let v = -90;
      for (let j = j0; j < j1 && j < lv.length; j++) if (j >= 0) v = Math.max(v, lv[j]);
      level[i] = Math.max(level[i], v);
    }
  });
  const lv: number[] = [];
  for (let i = 0; i < n; i++) if (covered[i]) lv.push(level[i]);
  return { covered, level, auto: Math.round(autoThreshold(lv)) };
}

export async function analyzePauses(seqId: string): Promise<PauseAnalysis> {
  const seq = store.state.sequences[seqId];
  const scope = seq && pauseScope(seq);
  if (!scope) throw new Error('There are no audio clips to check. Select clips with sound, or add some to an audio track.');
  const { covered, level, auto } = await levelGrid(scope.clips, scope.start, scope.end);
  const fillers: PauseAnalysis['fillers'] = [];
  let transcribed = false;
  for (const c of scope.clips) {
    // Filler words, where the clip shows them.
    const words = store.state.media[c.mediaId!].transcript?.words;
    if (!words?.length) continue;
    transcribed = true;
    const s0 = c.in;
    const s1 = c.in + c.duration * c.speed;
    for (const w of words) if (w.t >= s0 && w.end <= s1 && isFiller(w)) fillers.push({ start: c.start + (w.t - s0) / c.speed, end: c.start + (w.end - s0) / c.speed, text: w.text.trim() });
  }
  return { seqId, start: scope.start, covered, level, auto, fillers, transcribed, clips: scope.clips.length, selection: scope.selection };
}

/** What would be removed with these settings, frame-aligned, never more than the pause itself. */
export function pauseCuts(a: PauseAnalysis, o: PauseOptions & { threshold: number; fillers: boolean }): PauseCut[] {
  const seq = store.state.sequences[a.seqId];
  if (!seq) return [];
  const loud = new Uint8Array(a.level.length);
  for (let i = 0; i < loud.length; i++) loud[i] = a.level[i] > o.threshold ? 1 : 0;
  const toT = (bin: number) => a.start + Math.round((bin / BINS) * FLICKS);
  const pauses = quietRuns(a.covered, loud, BINS, o).map(([x, y]) => [toT(x), toT(y)] as [number, number]);
  const fl = o.fillers ? a.fillers : [];
  const merged = mergeRanges([...pauses.map((r) => [...r] as [number, number]), ...fl.map((f) => [f.start, f.end] as [number, number])]);
  const fr = frameDuration(seq.settings.frameRate);
  const out: PauseCut[] = [];
  for (const [x, y] of merged) {
    const s = Math.ceil(x / fr) * fr;
    const e = Math.floor(y / fr) * fr;
    if (e - s < fr) continue;
    out.push({
      start: s,
      end: e,
      pause: pauses.some(([p, q]) => p < y && q > x),
      fillers: fl.filter((f) => f.start < y && f.end > x).map((f) => f.text),
    });
  }
  return out;
}

/** Close up the ranges on every unlocked track, as one undo step. */
export function removePauses(seqId: string, cuts: PauseCut[]): void {
  if (!cuts.length) return;
  const total = cuts.reduce((s, c) => s + c.end - c.start, 0);
  act('Remove pauses', (p) => {
    const s = p.sequences[seqId] as Sequence;
    for (const c of [...cuts].sort((x, y) => y.start - x.start)) rippleDeleteRange(s, c.start, c.end);
  });
  // Keep the playhead on the picture it was on, or inside the shorter sequence.
  const ph = editor().playhead;
  const before = cuts.filter((c) => c.end <= ph).reduce((s, c) => s + c.end - c.start, 0);
  const inside = cuts.find((c) => c.start < ph && c.end > ph);
  const shift = before + (inside ? ph - inside.start : 0);
  if (shift && store.state.activeSequenceId === seqId) void import('./transport').then(({ program }) => program.seek(ph - shift));
  const pauses = cuts.filter((c) => c.pause).length;
  const words = cuts.reduce((s, c) => s + c.fillers.length, 0);
  const parts = [pauses && `${pauses} ${pauses === 1 ? 'pause' : 'pauses'}`, words && `${words} filler ${words === 1 ? 'word' : 'words'}`].filter(Boolean);
  const locked = allTracks(store.state.sequences[seqId]).filter((t) => t.locked).length;
  toast(`Removed ${parts.join(' and ')}: ${(total / FLICKS).toFixed(1)} s shorter.${locked ? ' Locked tracks were left as they were.' : ''}`, 'ok');
}

export function openPauseDialog() {
  const seq = activeSequence();
  if (!seq) {
    toast('Open a sequence first.', 'info');
    return;
  }
  if (!pauseScope(seq)) {
    toast('There are no audio clips to check. Select clips with sound, or add some to an audio track.', 'info');
    return;
  }
  useEditor.setState({ dialog: { kind: 'pauses', seqId: seq.id } });
}
