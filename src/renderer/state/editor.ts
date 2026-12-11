/**
 * Editor (non-document) state: selection, tools, playheads, layout, toasts, jobs.
 * Lives outside undo and outside the project file.
 */
import { create } from 'zustand';
import type { Time } from '@core/time';
import type { RecoveryCandidate } from '@shared/ipc';

export type Layout = 'edit' | 'composite' | 'color' | 'audio' | 'deliver';
export type Tool = 'select' | 'trackForward' | 'ripple' | 'roll' | 'slip' | 'slide' | 'razor' | 'hand' | 'zoom';
export type ViewerId = 'source' | 'program';
export type Focus = 'media' | 'source' | 'program' | 'timeline' | 'inspector' | 'other';

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'ok' | 'warn' | 'error';
  action?: { label: string; run: () => void };
  at: number;
}

export interface Job {
  id: string;
  label: string;
  progress: number; // 0..1, -1 unknown
  state: 'running' | 'done' | 'error' | 'cancelled';
  detail?: string;
  cancel?: () => void;
  startedAt: number;
}

export interface SourceState {
  mediaId: string | null;
  t: Time;
}

export type Dialog =
  | { kind: 'settings'; tab?: string }
  | { kind: 'export' }
  | { kind: 'newSequence' }
  | { kind: 'sequenceSettings'; sequenceId: string }
  | { kind: 'history'; projectId?: string; projectPath?: string | null }
  | { kind: 'relink' }
  | { kind: 'recovery'; candidates: RecoveryCandidate[] }
  | { kind: 'share' }
  | { kind: 'uninstall' }
  | { kind: 'canvas' }
  | { kind: 'exportImage' }
  | { kind: 'imageSize' }
  | { kind: 'selectModify'; op: 'expand' | 'contract' | 'feather' | 'border' }
  | { kind: 'aiUpscale' }
  | { kind: 'raw'; path: string; mode: 'new' | 'layer' }
  | { kind: 'lensBlur' }
  | { kind: 'scenes'; target: import('../services/scenes').SceneTarget }
  | { kind: 'pauses'; seqId: string }
  | { kind: 'duck'; seqId: string }
  | { kind: 'reframe'; seqId: string; clipIds?: string[] }
  | { kind: 'projects' }
  | { kind: 'shortcuts' }
  | { kind: 'about' }
  | null;

interface EditorState {
  layout: Layout;
  /** Tab shown in the Edit layout's left panel. */
  leftTab: 'media' | 'transcript';
  tool: Tool;
  snapping: boolean;
  linkedSelection: boolean;
  focus: Focus;
  activeViewer: ViewerId;
  selection: string[];
  selectedTransition: string | null;
  mediaSelection: string[];
  inspectorMediaId: string | null;
  playhead: Time;
  source: SourceState;
  playing: Record<ViewerId, number>; // playback rate, 0 = stopped
  loop: boolean;
  dialog: Dialog;
  toasts: Toast[];
  jobs: Record<string, Job>;
  /** The start screen is showing instead of the editor. */
  home: boolean;
  projectPath: string | null;
  saveState: 'saved' | 'unsaved' | 'saving' | 'error' | 'autosaved';
  lastSavedAt: number | null;
  scopes: boolean;
  /** Media ids whose files can't be found. */
  offline: string[];
  set: (p: Partial<EditorState>) => void;
}

export const useEditor = create<EditorState>()((set) => ({
  layout: 'edit',
  leftTab: 'media',
  tool: 'select',
  snapping: true,
  linkedSelection: true,
  focus: 'timeline',
  activeViewer: 'program',
  selection: [],
  selectedTransition: null,
  mediaSelection: [],
  inspectorMediaId: null,
  playhead: 0,
  source: { mediaId: null, t: 0 },
  playing: { source: 0, program: 0 },
  loop: false,
  dialog: null,
  home: true,
  toasts: [],
  jobs: {},
  projectPath: null,
  saveState: 'saved',
  lastSavedAt: null,
  scopes: false,
  offline: [],
  set: (p) => set(p),
}));

export const editor = () => useEditor.getState();

let toastId = 1;
export function toast(text: string, kind: Toast['kind'] = 'info', action?: Toast['action']) {
  const t: Toast = { id: toastId++, text, kind, action, at: Date.now() };
  useEditor.setState((s) => ({ toasts: [...s.toasts.slice(-3), t] }));
  const ttl = kind === 'error' ? 9000 : action ? 7000 : 3500;
  setTimeout(() => dismissToast(t.id), ttl);
}
export function dismissToast(id: number) {
  useEditor.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
}

export function upsertJob(job: Partial<Job> & { id: string }) {
  useEditor.setState((s) => {
    const prev = s.jobs[job.id];
    const base: Job = prev ?? { id: job.id, label: '', progress: -1, state: 'running', startedAt: Date.now() };
    const next: Job = { ...base, ...job };
    return { jobs: { ...s.jobs, [job.id]: next } };
  });
}
export function removeJob(id: string) {
  useEditor.setState((s) => {
    const { [id]: _, ...rest } = s.jobs;
    return { jobs: rest };
  });
}

export function select(ids: string[]) {
  useEditor.setState({ selection: ids, selectedTransition: null });
}
