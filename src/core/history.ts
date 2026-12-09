/**
 * Undoable project store built on Immer patches.
 *
 * - Every change is a named transaction producing forward + inverse patches.
 * - Continuous gestures (slider drags, trims) coalesce into a single undo step.
 * - Every applied patch set is reported to `onPatches` so it can be appended to the
 *   crash-recovery journal *before* the user could lose it.
 * - Changes under `/view` (UI state) are persisted but never become undo steps.
 */
import { applyPatches, enablePatches, produceWithPatches, setAutoFreeze, type Draft, type Patch } from 'immer';
import type { Project } from './model';

enablePatches();
setAutoFreeze(true);

export interface HistoryEntry {
  label: string;
  patches: Patch[];
  inverse: Patch[];
  at: number;
  gesture?: string;
}

export interface ChangeEvent {
  label: string;
  kind: 'apply' | 'undo' | 'redo' | 'replace' | 'view';
  patches: Patch[];
}

type Listener = (state: Project, event: ChangeEvent) => void;

export class ProjectStore {
  private _state: Project;
  private past: HistoryEntry[] = [];
  private future: HistoryEntry[] = [];
  private listeners = new Set<Listener>();
  private openGesture: string | null = null;
  private savedMarker: HistoryEntry | null | undefined = null;
  private viewDirty = false;
  limit = 500;
  /** Hook for the crash-recovery journal. */
  onPatches: ((patches: Patch[], event: ChangeEvent) => void) | null = null;

  constructor(initial: Project) {
    this._state = initial;
  }

  get state(): Project {
    return this._state;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(event: ChangeEvent) {
    this.onPatches?.(event.patches, event);
    for (const l of this.listeners) l(this._state, event);
  }

  /**
   * Apply a named change. Throwing inside the recipe aborts the change entirely
   * (no partial edits). Returns false when nothing changed.
   */
  apply(label: string, recipe: (draft: Draft<Project>) => void, opts: { gesture?: string; history?: boolean } = {}): boolean {
    const [next, patches, inverse] = produceWithPatches(this._state, (d) => {
      recipe(d);
    });
    if (!patches.length) return false;
    const isViewOnly = patches.every((p) => p.path[0] === 'view');
    this._state = next;
    if (isViewOnly) {
      this.viewDirty = true;
      this.emit({ label, kind: 'view', patches });
      return true;
    }
    if (opts.history === false) {
      // Background bookkeeping (e.g. a proxy finished): saved and journaled, not undoable.
      this.viewDirty = true;
      this.emit({ label, kind: 'apply', patches });
      return true;
    }
    const gesture = opts.gesture ?? this.openGesture ?? undefined;
    const last = this.past[this.past.length - 1];
    if (gesture && last && last.gesture === gesture) {
      last.patches.push(...patches);
      last.inverse.unshift(...inverse);
      last.at = Date.now();
    } else {
      this.past.push({ label, patches, inverse, at: Date.now(), gesture });
      if (this.past.length > this.limit) {
        const dropped = this.past.shift();
        if (dropped === this.savedMarker) this.savedMarker = undefined;
      }
    }
    this.future = [];
    this.emit({ label, kind: 'apply', patches });
    return true;
  }

  /** Group subsequent applies into one undo step until endGesture(). */
  beginGesture(id: string = `g${Date.now()}${Math.random()}`): string {
    this.openGesture = id;
    return id;
  }

  endGesture(): void {
    this.openGesture = null;
  }

  canUndo(): boolean {
    return this.past.length > 0;
  }

  canRedo(): boolean {
    return this.future.length > 0;
  }

  undoLabel(): string | null {
    return this.past[this.past.length - 1]?.label ?? null;
  }

  redoLabel(): string | null {
    return this.future[this.future.length - 1]?.label ?? null;
  }

  undo(): string | null {
    const entry = this.past.pop();
    if (!entry) return null;
    this.openGesture = null;
    this._state = applyPatches(this._state, entry.inverse);
    this.future.push(entry);
    this.emit({ label: entry.label, kind: 'undo', patches: entry.inverse });
    return entry.label;
  }

  redo(): string | null {
    const entry = this.future.pop();
    if (!entry) return null;
    this._state = applyPatches(this._state, entry.patches);
    this.past.push(entry);
    this.emit({ label: entry.label, kind: 'redo', patches: entry.patches });
    return entry.label;
  }

  /** History list for the History panel (oldest first). */
  entries(): { label: string; at: number; index: number }[] {
    return this.past.map((e, i) => ({ label: e.label, at: e.at, index: i }));
  }

  redoEntries(): { label: string; at: number }[] {
    return [...this.future].reverse().map((e) => ({ label: e.label, at: e.at }));
  }

  /** Jump to a point in history (index into entries(); -1 = before first change). */
  jumpTo(index: number): void {
    while (this.past.length - 1 > index && this.canUndo()) this.undo();
    while (this.past.length - 1 < index && this.canRedo()) this.redo();
  }

  /** Replace the whole document (open/recover). Clears history. */
  replace(project: Project, label = 'Open'): void {
    this._state = project;
    this.past = [];
    this.future = [];
    this.savedMarker = null;
    this.viewDirty = false;
    this.emit({ label, kind: 'replace', patches: [{ op: 'replace', path: [], value: project }] });
  }

  markSaved(): void {
    this.savedMarker = this.past[this.past.length - 1] ?? null;
    this.viewDirty = false;
  }

  /** True when there are changes since the last save (including UI view state). */
  isDirty(): boolean {
    const top = this.past[this.past.length - 1] ?? null;
    return top !== this.savedMarker || this.viewDirty;
  }

  /** True when there are *content* changes since the last save. */
  hasContentChanges(): boolean {
    const top = this.past[this.past.length - 1] ?? null;
    return top !== this.savedMarker;
  }
}

export { applyPatches, type Patch };
