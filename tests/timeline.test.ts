import { describe, expect, it } from 'vitest';
import {
  addTransition,
  clearRange,
  closeGapAt,
  deleteClips,
  makeContext,
  moveClips,
  placeClips,
  razor,
  rippleDeleteRange,
  setClipSpeed,
  slideClip,
  slipClip,
  splitClip,
  trimClip,
  validateSequence,
  withLinked,
  linkClips,
} from '@core/timeline';
import { createMediaClip } from '@core/factory';
import { S, layout, put, setup } from './helpers';

describe('timeline edits', () => {
  it('splits a clip keeping source continuity', () => {
    const { project, seq, v1 } = setup();
    const c = put(project, seq, 'm10', v1, 0, 10);
    const r = splitClip(seq, c.id, 4 * S)!;
    expect(layout(seq, v1)).toEqual([
      [0, 4, 0],
      [4, 6, 4],
    ]);
    expect(r.id).not.toBe(c.id);
    expect(validateSequence(seq)).toEqual([]);
  });

  it('razor gives linked right halves a shared new link', () => {
    const { project, seq, v1, a1 } = setup();
    const v = put(project, seq, 'm10', v1, 0, 10);
    const a = put(project, seq, 'm10', a1, 0, 10);
    linkClips(seq, [v.id, a.id]);
    const created = razor(seq, 5 * S);
    expect(created).toHaveLength(2);
    const [r1, r2] = created.map((id) => seq.clips[id]);
    expect(r1.linkId).toBeDefined();
    expect(r1.linkId).toBe(r2.linkId);
    expect(r1.linkId).not.toBe(v.linkId);
    expect(withLinked(seq, [v.id]).sort()).toEqual([v.id, a.id].sort());
  });

  it('clearRange trims, splits and removes', () => {
    const { project, seq, v1 } = setup();
    put(project, seq, 'm10', v1, 0, 10);
    put(project, seq, 'm5', v1, 10, 5);
    clearRange(seq, v1, 3 * S, 12 * S);
    expect(layout(seq, v1)).toEqual([
      [0, 3, 0],
      [12, 3, 2],
    ]);
  });

  it('overwrite edit replaces material underneath', () => {
    const { project, seq, v1 } = setup();
    put(project, seq, 'm20', v1, 0, 20);
    const c = createMediaClip(project.media['m5'], v1, 'video', 5 * S);
    placeClips(seq, [c], 'overwrite');
    expect(layout(seq, v1)).toEqual([
      [0, 5, 0],
      [5, 5, 0],
      [10, 10, 10],
    ]);
    expect(validateSequence(seq)).toEqual([]);
  });

  it('insert edit ripples target and sync-locked tracks', () => {
    const { project, seq, v1, a1 } = setup();
    put(project, seq, 'm20', v1, 0, 20);
    put(project, seq, 'm20', a1, 0, 20);
    const c = createMediaClip(project.media['m5'], v1, 'video', 5 * S);
    placeClips(seq, [c], 'insert');
    expect(layout(seq, v1)).toEqual([
      [0, 5, 0],
      [5, 5, 0],
      [10, 15, 5],
    ]);
    // audio track is sync-locked: split and pushed
    expect(layout(seq, a1)).toEqual([
      [0, 5, 0],
      [10, 15, 5],
    ]);
  });

  it('respects locked tracks', () => {
    const { project, seq, v1, a1 } = setup();
    put(project, seq, 'm20', a1, 0, 20);
    seq.audioTracks[0].locked = true;
    const c = createMediaClip(project.media['m5'], v1, 'video', 5 * S);
    placeClips(seq, [c], 'insert');
    expect(layout(seq, a1)).toEqual([[0, 20, 0]]);
    expect(() => placeClips(seq, [createMediaClip(project.media['m5'], a1, 'audio', 0)], 'overwrite')).toThrow();
  });

  it('ripple delete closes the gap', () => {
    const { project, seq, v1 } = setup();
    put(project, seq, 'm5', v1, 0, 5);
    const b = put(project, seq, 'm5', v1, 5, 5);
    put(project, seq, 'm10', v1, 10, 10);
    deleteClips(seq, [b.id], true);
    expect(layout(seq, v1)).toEqual([
      [0, 5, 0],
      [5, 10, 0],
    ]);
  });

  it('ripple delete does not shift sync-locked tracks that have material in the gap', () => {
    const { project, seq, v1, a1 } = setup();
    const b = put(project, seq, 'm5', v1, 5, 5);
    put(project, seq, 'm10', v1, 10, 10);
    put(project, seq, 'm20', a1, 0, 20);
    deleteClips(seq, [b.id], true);
    expect(layout(seq, v1)).toEqual([[5, 10, 0]]);
    expect(layout(seq, a1)).toEqual([[0, 20, 0]]);
  });

  it('lift leaves a gap; closeGapAt closes it', () => {
    const { project, seq, v1 } = setup();
    put(project, seq, 'm5', v1, 0, 5);
    const b = put(project, seq, 'm5', v1, 5, 5);
    put(project, seq, 'm10', v1, 10, 10);
    deleteClips(seq, [b.id], false);
    expect(layout(seq, v1)).toEqual([
      [0, 5, 0],
      [10, 10, 0],
    ]);
    expect(closeGapAt(seq, v1, 7 * S)).toBe(5 * S);
    expect(layout(seq, v1)).toEqual([
      [0, 5, 0],
      [5, 10, 0],
    ]);
  });

  it('trims respect media limits and neighbours', () => {
    const { project, seq, v1 } = setup();
    const ctx = makeContext(project, seq);
    const a = put(project, seq, 'm10', v1, 0, 5, 2);
    const b = put(project, seq, 'm10', v1, 8, 2);
    // extend end: limited by next clip at 8 → +3
    expect(trimClip(seq, ctx, a.id, 'end', 10 * S)).toBe(3 * S);
    // extend head: limited by source in (2s)
    expect(trimClip(seq, ctx, b.id, 'start', -10 * S)).toBe(0);
    // b.in = 0 so cannot extend head
    expect(trimClip(seq, ctx, a.id, 'start', -10 * S)).toBe(0); // a at 0, can't go before 0
    expect(validateSequence(seq)).toEqual([]);
  });

  it('ripple trim end pushes downstream', () => {
    const { project, seq, v1 } = setup();
    const ctx = makeContext(project, seq);
    const a = put(project, seq, 'm10', v1, 0, 5);
    put(project, seq, 'm5', v1, 5, 5);
    trimClip(seq, ctx, a.id, 'end', -2 * S, 'ripple');
    expect(layout(seq, v1)).toEqual([
      [0, 3, 0],
      [3, 5, 0],
    ]);
    trimClip(seq, ctx, a.id, 'end', 4 * S, 'ripple');
    expect(layout(seq, v1)).toEqual([
      [0, 7, 0],
      [7, 5, 0],
    ]);
  });

  it('ripple trim start keeps position and pulls downstream', () => {
    const { project, seq, v1 } = setup();
    const ctx = makeContext(project, seq);
    const a = put(project, seq, 'm10', v1, 0, 10);
    put(project, seq, 'm5', v1, 10, 5);
    trimClip(seq, ctx, a.id, 'start', 3 * S, 'ripple');
    expect(layout(seq, v1)).toEqual([
      [0, 7, 3],
      [7, 5, 0],
    ]);
  });

  it('roll edit moves the edit point between adjacent clips', () => {
    const { project, seq, v1 } = setup();
    const ctx = makeContext(project, seq);
    const a = put(project, seq, 'm10', v1, 0, 5);
    put(project, seq, 'm10', v1, 5, 5, 2);
    expect(trimClip(seq, ctx, a.id, 'end', 1 * S, 'roll')).toBe(1 * S);
    expect(layout(seq, v1)).toEqual([
      [0, 6, 0],
      [6, 4, 3],
    ]);
    // roll left limited by b's source head (in=3)
    expect(trimClip(seq, ctx, a.id, 'end', -10 * S, 'roll')).toBe(-3 * S);
  });

  it('slip changes source in only, clamped to media', () => {
    const { project, seq, v1 } = setup();
    const ctx = makeContext(project, seq);
    const a = put(project, seq, 'm10', v1, 2, 4, 1);
    expect(slipClip(seq, ctx, a.id, 10 * S)).toBe(5 * S);
    expect(layout(seq, v1)).toEqual([[2, 4, 6]]);
  });

  it('slide moves a clip between neighbours', () => {
    const { project, seq, v1 } = setup();
    const ctx = makeContext(project, seq);
    put(project, seq, 'm10', v1, 0, 4);
    const b = put(project, seq, 'm5', v1, 4, 2);
    put(project, seq, 'm10', v1, 6, 4, 2);
    expect(slideClip(seq, ctx, b.id, 1 * S)).toBe(1 * S);
    expect(layout(seq, v1)).toEqual([
      [0, 5, 0],
      [5, 2, 0],
      [7, 3, 3],
    ]);
  });

  it('move clips overwrites at destination and keeps transitions valid', () => {
    const { project, seq, v1, v2 } = setup();
    const a = put(project, seq, 'm5', v1, 0, 5);
    put(project, seq, 'm10', v2, 0, 10);
    moveClips(seq, { clipIds: [a.id], delta: 2 * S, trackMap: { [v1]: v2 } });
    expect(layout(seq, v1)).toEqual([]);
    expect(layout(seq, v2)).toEqual([
      [0, 2, 0],
      [2, 5, 0],
      [7, 3, 7],
    ]);
    expect(validateSequence(seq)).toEqual([]);
  });

  it('insert move ripples destination', () => {
    const { project, seq, v1 } = setup();
    const a = put(project, seq, 'm5', v1, 0, 5);
    put(project, seq, 'm10', v1, 5, 10);
    moveClips(seq, { clipIds: [a.id], delta: 10 * S, mode: 'insert' });
    expect(validateSequence(seq)).toEqual([]);
    expect(layout(seq, v1)).toEqual([
      [5, 5, 0],
      [10, 5, 0],
      [15, 5, 5],
    ]);
  });

  it('speed change recalculates duration and clamps to the gap', () => {
    const { project, seq, v1 } = setup();
    const ctx = makeContext(project, seq);
    const a = put(project, seq, 'm10', v1, 0, 10);
    put(project, seq, 'm5', v1, 12, 5);
    setClipSpeed(seq, ctx, a.id, 2);
    expect(seq.clips[a.id].duration).toBe(5 * S);
    setClipSpeed(seq, ctx, a.id, 0.5);
    expect(seq.clips[a.id].duration).toBe(12 * S); // clamped by next clip
    setClipSpeed(seq, ctx, a.id, 0.5, true);
    expect(validateSequence(seq)).toEqual([]);
  });

  it('transitions sit on edit points and are removed when clips separate', () => {
    const { project, seq, v1 } = setup();
    const a = put(project, seq, 'm10', v1, 0, 5);
    const b = put(project, seq, 'm10', v1, 5, 5, 5);
    const tr = addTransition(seq, v1, 5 * S, 'dissolve', 1 * S)!;
    expect(tr.fromClipId).toBe(a.id);
    expect(tr.toClipId).toBe(b.id);
    expect(tr.align).toBe(0.5);
    moveClips(seq, { clipIds: [b.id], delta: 1 * S });
    expect(Object.keys(seq.transitions)).toHaveLength(0);
  });

  it('rippleDeleteRange removes a range across tracks', () => {
    const { project, seq, v1, a1 } = setup();
    put(project, seq, 'm20', v1, 0, 20);
    put(project, seq, 'm20', a1, 0, 20);
    rippleDeleteRange(seq, 5 * S, 8 * S);
    expect(layout(seq, v1)).toEqual([
      [0, 5, 0],
      [5, 12, 8],
    ]);
    expect(layout(seq, a1)).toEqual([
      [0, 5, 0],
      [5, 12, 8],
    ]);
  });
});

describe('duplicateSequence', () => {
  it('copies everything under new ids and keeps references consistent', async () => {
    const { duplicateSequence } = await import('@core/timeline');
    const { project, seq, v1, a1 } = setup();
    const a = put(project, seq, 'm10', v1, 0, 4);
    const b = put(project, seq, 'm10', v1, 4, 4);
    const aa = put(project, seq, 'm10', a1, 0, 4);
    linkClips(seq, [a.id, aa.id]);
    const tr = addTransition(seq, v1, 4 * S, 'dissolve', S)!;
    const copy = duplicateSequence(seq);
    expect(copy.id).not.toBe(seq.id);
    expect(copy.name).toBe(`${seq.name} copy`);
    const oldIds = new Set([...Object.keys(seq.clips), ...Object.keys(seq.transitions), ...[...seq.videoTracks, ...seq.audioTracks].map((t) => t.id), a.linkId]);
    const newTracks = new Set([...copy.videoTracks, ...copy.audioTracks].map((t) => t.id));
    const clips = Object.values(copy.clips);
    expect(clips).toHaveLength(3);
    for (const c of clips) {
      expect(oldIds.has(c.id)).toBe(false);
      expect(copy.clips[c.id]).toBe(c);
      expect(newTracks.has(c.trackId)).toBe(true);
    }
    const linked = clips.filter((c) => c.linkId);
    expect(linked).toHaveLength(2);
    expect(linked[0].linkId).toBe(linked[1].linkId);
    expect(oldIds.has(linked[0].linkId)).toBe(false);
    const [t] = Object.values(copy.transitions);
    expect(oldIds.has(t.id)).toBe(false);
    expect(copy.clips[t.fromClipId!].start).toBe(a.start);
    expect(copy.clips[t.toClipId!].start).toBe(b.start);
    expect(newTracks.has(t.trackId)).toBe(true);
    expect(validateSequence(copy)).toEqual([]);
    // The original is untouched.
    expect(seq.transitions[tr.id].fromClipId).toBe(a.id);
  });
});
