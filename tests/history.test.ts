import { describe, expect, it } from 'vitest';
import { ProjectStore, applyPatches } from '@core/history';
import { createProject } from '@core/factory';
import { serializeProject, parseProject } from '@core/serialize';
import { put, setup, S, layout } from './helpers';
import { splitClip } from '@core/timeline';

describe('history', () => {
  it('undoes and redoes changes', () => {
    const store = new ProjectStore(createProject('A'));
    store.apply('Rename', (d) => {
      d.name = 'B';
    });
    expect(store.state.name).toBe('B');
    expect(store.undo()).toBe('Rename');
    expect(store.state.name).toBe('A');
    store.redo();
    expect(store.state.name).toBe('B');
  });

  it('coalesces gestures into one undo step', () => {
    const store = new ProjectStore(createProject('A'));
    store.beginGesture('drag');
    for (let i = 0; i < 10; i++)
      store.apply('Scrub', (d) => {
        d.name = `N${i}`;
      });
    store.endGesture();
    expect(store.entries()).toHaveLength(1);
    store.undo();
    expect(store.state.name).toBe('A');
  });

  it('aborts changes when the recipe throws', () => {
    const store = new ProjectStore(createProject('A'));
    expect(() =>
      store.apply('Bad', (d) => {
        d.name = 'X';
        throw new Error('nope');
      }),
    ).toThrow();
    expect(store.state.name).toBe('A');
    expect(store.canUndo()).toBe(false);
  });

  it('view changes are not undo steps but mark the project dirty', () => {
    const store = new ProjectStore(createProject('A'));
    store.markSaved();
    store.apply('Zoom', (d) => {
      d.view.zoom = 3;
    });
    expect(store.canUndo()).toBe(false);
    expect(store.isDirty()).toBe(true);
    expect(store.hasContentChanges()).toBe(false);
  });

  it('journal replay reproduces state exactly', () => {
    const { project, seq, v1 } = setup();
    put(project, seq, 'm10', v1, 0, 10);
    const base = JSON.parse(JSON.stringify(project));
    const store = new ProjectStore(project);
    const journal: unknown[] = [];
    store.onPatches = (patches) => journal.push(JSON.parse(JSON.stringify(patches)));
    const seqId = seq.id;
    store.apply('Split', (d) => {
      const c = Object.values(d.sequences[seqId].clips)[0];
      splitClip(d.sequences[seqId], c.id, 3 * S);
    });
    store.apply('Rename', (d) => {
      d.name = 'Replayed';
    });
    store.undo();
    store.redo();
    let replay = base;
    for (const p of journal) replay = applyPatches(replay, p as never);
    expect(replay).toEqual(JSON.parse(JSON.stringify(store.state)));
    expect(layout(replay.sequences[seqId], v1)).toEqual([
      [0, 3, 0],
      [3, 7, 3],
    ]);
  });
});

describe('serialization', () => {
  it('round-trips a project', () => {
    const { project, seq, v1 } = setup();
    put(project, seq, 'm10', v1, 0, 10);
    const text = serializeProject(project);
    const { project: back, repairs } = parseProject(text);
    expect(repairs).toEqual([]);
    expect(back).toEqual(project);
  });

  it('refuses projects from newer versions without touching them', () => {
    const p = createProject();
    p.schema = 999;
    expect(() => parseProject(serializeProject(p).replace('"schema":1', '"schema":999'))).toThrow(/newer version/);
  });

  it('repairs overlapping clips and orphaned references', () => {
    const { project, seq, v1 } = setup();
    put(project, seq, 'm10', v1, 0, 10);
    put(project, seq, 'm10', v1, 5, 10);
    const bad = put(project, seq, 'm10', v1, 30, 5);
    bad.trackId = 'missing';
    const { project: back, repairs } = parseProject(serializeProject(project));
    expect(repairs.length).toBeGreaterThanOrEqual(2);
    expect(layout(back.sequences[seq.id], v1)).toEqual([
      [0, 10, 0],
      [10, 5, 5],
    ]);
  });

  it('gives a helpful error for truncated files', () => {
    const text = serializeProject(createProject());
    expect(() => parseProject(text.slice(0, text.length / 2))).toThrow(/truncated/);
  });
});
