/**
 * Photo mode UI state: the current tool and its options, colors, the canvas view and docks.
 * Not part of the document or its undo history. Tool options persist between sessions.
 */
import { create } from 'zustand';

export type PhotoTool =
  | 'move'
  | 'marquee'
  | 'ellipse'
  | 'lasso'
  | 'polygon'
  | 'wand'
  | 'object'
  | 'brush'
  | 'eraser'
  | 'fill'
  | 'gradient'
  | 'eyedropper'
  | 'clone'
  | 'heal'
  | 'remove'
  | 'crop'
  | 'text'
  | 'hand'
  | 'zoom';

export type SelectOp = 'new' | 'add' | 'subtract' | 'intersect';
export type PhotoWorkspace = 'edit' | 'develop';
export type DockTab = 'properties' | 'history';

export interface BrushOptions {
  /** Diameter in canvas pixels. */
  size: number;
  /** 0 to 100: how sharp the edge is. */
  hardness: number;
  /** 0 to 100: the most a single stroke covers. */
  opacity: number;
  /** 0 to 100: how much each dab adds. */
  flow: number;
  /** Dab spacing as a percentage of the diameter. */
  spacing: number;
  /** Pen pressure changes the size. */
  pressureSize: boolean;
}

export interface ToolOptions {
  brush: BrushOptions;
  eraser: BrushOptions;
  clone: BrushOptions;
  heal: BrushOptions;
  /** Clone and heal: take pixels from every visible layer, not only the current one. */
  sampleAll: boolean;
  /** Clone and heal: the source moves with each stroke (aligned) or restarts at the same point. */
  aligned: boolean;
  selectOp: SelectOp;
  /** Softens new selections, in canvas pixels. */
  feather: number;
  antiAlias: boolean;
  /** Marquee: fixed ratio ("free", "1:1", "4:3", "16:9", ...). */
  marqueeRatio: string;
  wandTolerance: number;
  wandContiguous: boolean;
  wandSampleAll: boolean;
  fillTolerance: number;
  fillContiguous: boolean;
  fillSampleAll: boolean;
  gradientKind: 'linear' | 'radial';
  gradientTo: 'background' | 'transparent';
  /** Eyedropper: average over a square this many pixels wide. */
  sampleSize: 1 | 3 | 5 | 11;
  cropRatio: string;
  cropDelete: boolean;
  /** Object select: outline the object under the pointer before clicking. */
  objectHover: boolean;
  /**
   * Select subject and Remove background: any subject in detail (BiRefNet, needs a GPU), people
   * (MODNet, small and quick), or automatic: BiRefNet with a GPU, MODNet without.
   */
  subjectModel: 'auto' | 'birefnet-lite' | 'modnet';
  /** Remove tool: brush diameter in canvas pixels. */
  removeSize: number;
  /** Remove tool and Remove selected area: MI-GAN (fast) or LaMa (larger areas, slower). */
  removeModel: 'migan' | 'lama';
  /** Remove: fill from every visible layer, not only the current one. */
  removeSampleAll: boolean;
  /** The bar of next steps under the canvas. */
  taskBar: boolean;
}

export const DEFAULT_BRUSH: BrushOptions = { size: 40, hardness: 70, opacity: 100, flow: 100, spacing: 12, pressureSize: true };

const DEFAULT_OPTIONS: ToolOptions = {
  brush: { ...DEFAULT_BRUSH },
  eraser: { ...DEFAULT_BRUSH, hardness: 90 },
  clone: { ...DEFAULT_BRUSH, hardness: 50 },
  heal: { ...DEFAULT_BRUSH, hardness: 50 },
  sampleAll: true,
  aligned: true,
  selectOp: 'new',
  feather: 0,
  antiAlias: true,
  marqueeRatio: 'free',
  wandTolerance: 32,
  wandContiguous: true,
  wandSampleAll: true,
  fillTolerance: 32,
  fillContiguous: true,
  fillSampleAll: false,
  gradientKind: 'linear',
  gradientTo: 'background',
  sampleSize: 1,
  cropRatio: 'free',
  cropDelete: true,
  objectHover: true,
  subjectModel: 'auto',
  removeSize: 60,
  removeModel: 'migan',
  removeSampleAll: true,
  taskBar: true,
};

export interface CanvasView {
  /** Device pixels per canvas pixel; 0 = fit the window. */
  zoom: number;
  /** Offset of the canvas centre from the window centre, in device pixels. */
  panX: number;
  panY: number;
}

interface PhotoState {
  tool: PhotoTool;
  /** The tool to return to when a held key (space, Alt for the eyedropper) is released. */
  springFrom: PhotoTool | null;
  fg: string;
  bg: string;
  options: ToolOptions;
  view: CanvasView;
  workspace: PhotoWorkspace;
  dockTab: DockTab;
  /** Paint on the selected layer's pixels or on its mask. */
  target: 'pixels' | 'mask';
  /** Canvas pixel under the pointer, or null when it's outside the canvas. */
  cursor: { x: number; y: number } | null;
  /** Bumped whenever the selection changes (the selection itself lives in selection.ts). */
  selectionVersion: number;
  /** Pixels per screen pixel at the current zoom, reported by the canvas. */
  scale: number;
  /** What an AI tool is doing right now ("Analyzing the picture"), for the options bar. */
  aiHint: string | null;
}

const STORE_KEY = 'veyra.photo.tools';

function loaded(): Partial<Pick<PhotoState, 'tool' | 'fg' | 'bg' | 'options'>> {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}');
    const options = { ...DEFAULT_OPTIONS, ...(raw.options ?? {}) };
    for (const k of ['brush', 'eraser', 'clone', 'heal'] as const) options[k] = { ...DEFAULT_OPTIONS[k], ...(raw.options?.[k] ?? {}) };
    return { tool: typeof raw.tool === 'string' ? raw.tool : undefined, fg: raw.fg, bg: raw.bg, options };
  } catch {
    return {};
  }
}

const saved = loaded();

export const usePhoto = create<PhotoState>()(() => ({
  tool: saved.tool && saved.tool !== 'hand' && saved.tool !== 'zoom' ? saved.tool : 'move',
  springFrom: null,
  fg: saved.fg ?? '#000000',
  bg: saved.bg ?? '#ffffff',
  options: saved.options ?? DEFAULT_OPTIONS,
  view: { zoom: 0, panX: 0, panY: 0 },
  workspace: 'edit',
  dockTab: 'properties',
  target: 'pixels',
  cursor: null,
  selectionVersion: 0,
  scale: 1,
  aiHint: null,
}));

export const photoState = () => usePhoto.getState();

let saveTimer: ReturnType<typeof setTimeout> | null = null;
usePhoto.subscribe((s, prev) => {
  if (s.tool === prev.tool && s.fg === prev.fg && s.bg === prev.bg && s.options === prev.options) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => localStorage.setItem(STORE_KEY, JSON.stringify({ tool: s.tool, fg: s.fg, bg: s.bg, options: s.options })), 300);
});

export function setTool(tool: PhotoTool) {
  usePhoto.setState({ tool, springFrom: null });
}

export function setOptions(patch: Partial<ToolOptions>) {
  usePhoto.setState((s) => ({ options: { ...s.options, ...patch } }));
}

export type BrushTool = 'brush' | 'eraser' | 'clone' | 'heal';
export const isBrushTool = (t: PhotoTool): t is BrushTool => t === 'brush' || t === 'eraser' || t === 'clone' || t === 'heal';

export function setBrush(tool: BrushTool, patch: Partial<BrushOptions>) {
  usePhoto.setState((s) => ({ options: { ...s.options, [tool]: { ...s.options[tool], ...patch } } }));
}

/** Brush size steps for [ and ]: finer when small. */
export function stepBrushSize(dir: 1 | -1) {
  const t = photoState().tool;
  if (!isBrushTool(t) && t !== 'remove') return;
  const s = t === 'remove' ? photoState().options.removeSize : photoState().options[t].size;
  const step = s < 10 ? 1 : s < 50 ? 5 : s < 100 ? 10 : s < 300 ? 25 : 50;
  const size = Math.max(1, Math.min(2500, s + dir * step));
  if (t === 'remove') setOptions({ removeSize: size });
  else setBrush(t, { size });
}

export function stepHardness(dir: 1 | -1) {
  const t = photoState().tool;
  if (!isBrushTool(t)) return;
  setBrush(t, { hardness: Math.max(0, Math.min(100, photoState().options[t].hardness + dir * 25)) });
}

export function swapColors() {
  const { fg, bg } = photoState();
  usePhoto.setState({ fg: bg, bg: fg });
}

export function resetColors() {
  usePhoto.setState({ fg: '#000000', bg: '#ffffff' });
}

export function bumpSelection() {
  usePhoto.setState((s) => ({ selectionVersion: s.selectionVersion + 1 }));
}
