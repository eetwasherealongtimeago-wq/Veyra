/** The clip the Color and Composite pages work on. */
import { create } from 'zustand';
import type { Clip, Sequence } from '@core/model';
import { clipsAt } from '@core/timeline';
import { useEditor } from './editor';

/**
 * The Composite page's selected nodes, and the node whose own image the program viewer shows
 * (null: the program). `shown` is that node while the viewer really shows it.
 */
export const useCompUi = create<{ selected: string[]; viewed: string | null; shown: string | null }>(() => ({ selected: [], viewed: null, shown: null }));

/**
 * The clip you are looking at: a selected clip under the playhead, else the top visible clip
 * under the playhead, else a selected video clip.
 */
export function useFocusClip(seq: Sequence | null): Clip | null {
  const sel = useEditor((s) => s.selection);
  const playhead = useEditor((s) => s.playhead);
  if (!seq) return null;
  const selected = sel.map((id) => seq.clips[id]).filter((c): c is Clip => !!c?.video);
  const underPlayhead = selected.find((c) => c.start <= playhead && playhead < c.start + c.duration);
  if (underPlayhead) return underPlayhead;
  for (let i = seq.videoTracks.length - 1; i >= 0; i--) {
    const t = seq.videoTracks[i];
    if (t.muted) continue;
    const c = clipsAt(seq, playhead, [t.id]).find((x) => x.video && x.enabled);
    if (c) return c;
  }
  return selected[0] ?? null;
}
