/**
 * The open project. One ProjectStore instance for the lifetime of the window; opening
 * another project replaces its state (and history) rather than the instance, so
 * subscriptions never go stale.
 */
import { useRef, useSyncExternalStore } from 'react';
import type { Draft } from 'immer';
import { ProjectStore } from '@core/history';
import { createProject } from '@core/factory';
import type { Project, Sequence } from '@core/model';
import { EditError } from '@core/timeline';
import { toast } from './editor';

export const store = new ProjectStore(createProject('Untitled Project'));

function shallowEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (!Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
  return true;
}

/** Subscribe to a slice of the project. Re-renders only when the slice changes (shallow). */
export function useProject<T>(select: (p: Project) => T): T {
  const ref = useRef<{ state: Project | null; value: T; select: typeof select } | null>(null);
  const get = () => {
    const s = store.state;
    const r = ref.current;
    if (r && r.state === s && r.select === select) return r.value;
    const v = select(s);
    if (r && shallowEqual(v, r.value)) {
      r.state = s;
      r.select = select;
      return r.value;
    }
    ref.current = { state: s, value: v, select };
    return v;
  };
  return useSyncExternalStore((cb) => store.subscribe(cb), get, get);
}

export const getProject = () => store.state;

export function activeSequence(p: Project = store.state): Sequence | null {
  return p.activeSequenceId ? (p.sequences[p.activeSequenceId] ?? null) : null;
}

export function useSequence(): Sequence | null {
  return useProject((p) => (p.activeSequenceId ? (p.sequences[p.activeSequenceId] ?? null) : null));
}

/**
 * Apply an undoable change. Edit errors (e.g. a trim past the media) surface as a toast
 * instead of throwing into React.
 */
export function act(label: string, recipe: (draft: Draft<Project>) => void, opts: { gesture?: string; history?: boolean } = {}): boolean {
  try {
    return store.apply(label, recipe, opts);
  } catch (e) {
    if (e instanceof EditError) {
      toast(e.message, 'warn');
      return false;
    }
    toast(`${label} failed: ${(e as Error).message}`, 'error');
    console.error(e);
    return false;
  }
}

/** Apply a change to the active sequence. */
export function actSeq(label: string, recipe: (seq: Draft<Sequence>, p: Draft<Project>) => void, opts: { gesture?: string } = {}): boolean {
  const id = store.state.activeSequenceId;
  if (!id) {
    toast('Open or create a sequence first', 'info');
    return false;
  }
  return act(
    label,
    (p) => {
      const s = p.sequences[id];
      if (s) recipe(s, p);
    },
    opts,
  );
}

/** UI state saved with the project but kept out of undo. */
export function setView(key: string, value: unknown) {
  store.apply('View', (p) => {
    p.view[key] = value as never;
  });
}
