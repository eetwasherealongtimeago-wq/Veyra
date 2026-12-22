import type { Patch } from 'immer';
import type { Project } from '@core/model';
import type { Time } from '@core/time';

export type Quality = 'auto' | 'full' | 'half' | 'quarter';
export type ScopeKind = 'waveform' | 'parade' | 'vectorscope' | 'histogram';

export interface ViewState {
  zoom: number;
  panX: number;
  panY: number;
  checker: boolean;
  channel: number;
  zebra: boolean;
  quality: Quality;
}

/**
 * Render only some layers (clip ids) over a transparent background. `neutral` renders them at
 * full opacity, normal blending and without masks: what a layer's own pixels look like.
 */
export interface GrabOnly {
  clips: string[];
  neutral?: boolean;
  /** With neutral: keep layer masks (applying a mask to the pixels). */
  keepMasks?: boolean;
}

export type ToWorker =
  | { type: 'init'; canvas: OffscreenCanvas; id: string }
  | { type: 'project'; project: Project }
  | { type: 'patches'; patches: Patch[] }
  | { type: 'sequence'; id: string | null }
  | { type: 'resize'; width: number; height: number }
  | { type: 'view'; view: Partial<ViewState> }
  | { type: 'seek'; t: Time }
  | { type: 'play'; t: Time; rate: number; epoch: number }
  | { type: 'pause'; t: Time }
  | { type: 'scopes'; kinds: ScopeKind[] }
  | { type: 'proxies'; prefer: boolean }
  | { type: 'resetMedia'; path?: string }
  | { type: 'grab'; id: number; t: Time; width: number; sequenceId?: string; only?: GrabOnly }
  | { type: 'maskPreview'; clipId: string | null; nodeId: string | null }
  /** Show one composition node's image instead of the program (Composite page). */
  | { type: 'compView'; clipId: string | null; nodeId: string | null }
  | { type: 'raster'; id: string; width: number; height: number; bitmap: ImageBitmap | null }
  | { type: 'rasterPatch'; id: string; x: number; y: number; bitmap: ImageBitmap }
  | { type: 'rasterDrop'; id: string };

export interface WorkerStats {
  t: Time;
  fps: number;
  dropped: number;
  renderMs: number;
  scale: number;
  layers: number;
  playing: boolean;
  /** Timeline times of recent frames shown while playing with a clip's picture missing or from elsewhere in it. */
  missedAt: Time[];
  /** Timeline times of recent frames not shown for that reason (the last good frame stayed up). */
  heldAt: Time[];
}

export type FromWorker =
  | { type: 'ready'; renderer: string }
  | { type: 'error'; message: string }
  | { type: 'stats'; stats: WorkerStats }
  | { type: 'scope'; kind: ScopeKind; width: number; height: number; data: Uint8Array }
  | { type: 'frameRect'; rect: { x: number; y: number; w: number; h: number } }
  | { type: 'offline'; mediaId: string }
  | { type: 'grab'; id: number; bitmap: ImageBitmap | null; error?: string };
