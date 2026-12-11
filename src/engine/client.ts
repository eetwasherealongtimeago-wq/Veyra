/** Main-thread facade for a render worker bound to a viewer canvas. */
import type { Patch } from 'immer';
import type { Project } from '@core/model';
import type { Time } from '@core/time';
import type { FromWorker, GrabOnly, ScopeKind, ToWorker, ViewState, WorkerStats } from './protocol';

export class EngineClient {
  private worker: Worker;
  private grabs = new Map<number, (b: ImageBitmap | null) => void>();
  private nextGrab = 1;
  ready: Promise<string>;
  stats: WorkerStats | null = null;
  frameRect = { x: 0, y: 0, w: 0, h: 0 };
  onStats: ((s: WorkerStats) => void) | null = null;
  onScope: ((kind: ScopeKind, w: number, h: number, data: Uint8Array) => void) | null = null;
  onFrameRect: ((r: { x: number; y: number; w: number; h: number }) => void) | null = null;
  onError: ((msg: string) => void) | null = null;
  onOffline: ((mediaId: string) => void) | null = null;

  constructor(canvas: HTMLCanvasElement, readonly id: string) {
    this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: `render-${id}` });
    let resolveReady!: (r: string) => void;
    let rejectReady!: (e: Error) => void;
    this.ready = new Promise((res, rej) => {
      resolveReady = res;
      rejectReady = rej;
    });
    this.worker.onmessage = (e: MessageEvent<FromWorker>) => {
      const m = e.data;
      switch (m.type) {
        case 'ready':
          resolveReady(m.renderer);
          break;
        case 'error':
          console.error(`[engine:${id}]`, m.message);
          this.onError?.(m.message);
          break;
        case 'stats':
          this.stats = m.stats;
          this.onStats?.(m.stats);
          break;
        case 'scope':
          this.onScope?.(m.kind, m.width, m.height, m.data);
          break;
        case 'frameRect':
          if (m.rect.x !== this.frameRect.x || m.rect.y !== this.frameRect.y || m.rect.w !== this.frameRect.w || m.rect.h !== this.frameRect.h) {
            this.frameRect = m.rect;
            this.onFrameRect?.(m.rect);
          }
          break;
        case 'offline':
          this.onOffline?.(m.mediaId);
          break;
        case 'grab': {
          const cb = this.grabs.get(m.id);
          this.grabs.delete(m.id);
          if (!m.bitmap && m.error) console.warn(`Frame grab failed: ${m.error}`);
          cb?.(m.bitmap);
          break;
        }
      }
    };
    this.worker.onerror = (e) => {
      console.error('render worker crashed', e.message);
      rejectReady(new Error(e.message));
      this.onError?.(e.message);
    };
    const off = canvas.transferControlToOffscreen();
    this.send({ type: 'init', canvas: off, id }, [off]);
  }

  private send(msg: ToWorker, transfer: Transferable[] = []) {
    this.worker.postMessage(msg, transfer);
  }

  setProject(p: Project) {
    this.send({ type: 'project', project: p });
  }
  applyPatches(patches: Patch[]) {
    this.send({ type: 'patches', patches });
  }
  setSequence(id: string | null) {
    this.send({ type: 'sequence', id });
  }
  resize(w: number, h: number) {
    this.send({ type: 'resize', width: w, height: h });
  }
  setView(v: Partial<ViewState>) {
    this.send({ type: 'view', view: v });
  }
  seek(t: Time) {
    this.send({ type: 'seek', t });
  }
  play(t: Time, rate: number, epoch: number) {
    this.send({ type: 'play', t, rate, epoch });
  }
  pause(t: Time) {
    this.send({ type: 'pause', t });
  }
  setScopes(kinds: ScopeKind[]) {
    this.send({ type: 'scopes', kinds });
  }
  preferProxies(p: boolean) {
    this.send({ type: 'proxies', prefer: p });
  }
  resetMedia(path?: string) {
    this.send({ type: 'resetMedia', path });
  }
  maskPreview(clipId: string | null, nodeId: string | null) {
    this.send({ type: 'maskPreview', clipId, nodeId });
  }
  compView(clipId: string | null, nodeId: string | null) {
    this.send({ type: 'compView', clipId, nodeId });
  }
  grab(t: Time, width: number, sequenceId?: string, only?: GrabOnly): Promise<ImageBitmap | null> {
    const id = this.nextGrab++;
    return new Promise((resolve) => {
      this.grabs.set(id, resolve);
      this.send({ type: 'grab', id, t, width, sequenceId, only });
    });
  }
  /** Photo rasters: the whole raster (null to just allocate), a changed rectangle, or removal. */
  setRaster(id: string, width: number, height: number, bitmap: ImageBitmap | null) {
    this.send({ type: 'raster', id, width, height, bitmap }, bitmap ? [bitmap] : []);
  }
  patchRaster(id: string, x: number, y: number, bitmap: ImageBitmap) {
    this.send({ type: 'rasterPatch', id, x, y, bitmap }, [bitmap]);
  }
  dropRaster(id: string) {
    this.send({ type: 'rasterDrop', id });
  }
  dispose() {
    this.worker.terminate();
    this.onDispose?.();
  }
  onDispose: (() => void) | null = null;
}
