/**
 * AI in the renderer: asks before downloading a model, runs jobs in the AI worker with
 * progress in the status bar, and shuts the worker down when AI has been idle so its
 * memory goes back to the system. Video and photo mode both go through here.
 */
import { aiModel, AI_RUNTIME, type AiModelId, type AiStatus } from '@shared/ai';
import type { AiResults, AiTask, FromAiWorker } from '@engine/ai/protocol';
import { modelsFor } from '@engine/ai/protocol';
import { settings } from '../state/settings';
import { removeJob, toast, upsertJob } from '../state/editor';

export const mb = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(0.1, bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB`);

let status: AiStatus | null = null;
const listeners = new Set<(s: AiStatus) => void>();
let subscribed = false;

export async function aiStatus(refresh = false): Promise<AiStatus> {
  if (!subscribed) {
    subscribed = true;
    window.veyra.ai.onStatus((s) => {
      status = s;
      for (const l of listeners) l(s);
    });
  }
  if (!status || refresh) status = await window.veyra.ai.status();
  return status;
}

export function onAiStatus(cb: (s: AiStatus) => void): () => void {
  listeners.add(cb);
  void aiStatus();
  return () => listeners.delete(cb);
}

/**
 * Make sure the models exist, asking once before any download. Returns false when the user
 * declines or a download fails (with a toast explaining why).
 */
export async function ensureModels(ids: AiModelId[], purpose: string, cached = false): Promise<boolean> {
  // Quick repeated jobs (a preview under the pointer) trust the last status instead of asking main.
  if (cached && status?.runtime.installed && ids.every((id) => status!.models.find((m) => m.id === id)?.installed)) return true;
  const s = await aiStatus(true);
  const missing = ids.filter((id) => !s.models.find((m) => m.id === id)?.installed);
  const needRuntime = !s.runtime.installed;
  if (!missing.length && !needRuntime) return true;
  const parts = missing.map((id) => `${aiModel(id).name} (${mb(aiModel(id).size)})`);
  if (needRuntime) parts.push(`the AI engine (${mb(AI_RUNTIME.downloadSize)}, once for all AI features)`);
  const total = missing.reduce((a, id) => a + aiModel(id).size, 0) + (needRuntime ? AI_RUNTIME.downloadSize : 0);
  const answer = await window.veyra.dialog.message({
    type: 'question',
    message: `${purpose} needs ${parts.join(' and ')}. Download ${mb(total)} now?`,
    detail: 'Models come from Hugging Face, are checked against fixed checksums and run on this computer. Nothing you work on is uploaded. Manage or delete them in Settings, AI.',
    buttons: ['Download', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
  });
  if (answer !== 0) return false;
  const jobId = `ai-download-${ids.join('-')}`;
  const all: (AiModelId | 'runtime')[] = needRuntime ? ['runtime', ...missing] : missing;
  const off = window.veyra.ai.onStatus((st) => {
    let got = 0;
    for (const id of all) {
      const m = id === 'runtime' ? st.runtime : st.models.find((x) => x.id === id);
      got += m?.downloading ? m.downloading.received : m?.installed ? (id === 'runtime' ? AI_RUNTIME.downloadSize : aiModel(id).size) : 0;
    }
    upsertJob({ id: jobId, progress: Math.min(1, got / total) });
  });
  upsertJob({ id: jobId, label: `Downloading ${missing.length ? aiModel(missing[0]).name : 'the AI engine'}`, progress: 0, state: 'running', cancel: () => all.forEach((id) => void window.veyra.ai.cancel(id)) });
  try {
    for (const id of all) {
      const r = await window.veyra.ai.download(id);
      if (!r.installed) {
        toast(`Couldn't download ${id === 'runtime' ? 'the AI engine' : aiModel(id).name}: ${r.error ?? 'unknown error'}. Check the connection and try again.`, 'error');
        upsertJob({ id: jobId, state: r.error === 'Download cancelled' ? 'cancelled' : 'error', detail: r.error });
        return false;
      }
    }
    removeJob(jobId);
    return true;
  } finally {
    off();
  }
}

// ---- worker -------------------------------------------------------------------------------

let worker: Worker | null = null;
let ready: Promise<{ device: 'webgpu' | 'wasm'; adapter?: string }> | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; progress?: (p: number, label?: string) => void }>();
let idleTimer: ReturnType<typeof setTimeout> | null = null;
export let aiDevice: { device: 'webgpu' | 'wasm'; adapter?: string } | null = null;

function startWorker() {
  const w = new Worker(new URL('../../engine/ai/ai.worker.ts', import.meta.url), { type: 'module', name: 'ai' });
  worker = w;
  ready = (async () => {
    const p = await window.veyra.ai.paths();
    const modelsUrl = `${window.veyra.fs.mediaUrl(p.models)}/`;
    return new Promise<{ device: 'webgpu' | 'wasm'; adapter?: string }>((resolve, reject) => {
      w.onmessage = (e: MessageEvent<FromAiWorker>) => {
        const m = e.data;
        if (m.type === 'ready') {
          const d = { device: m.device, adapter: m.adapter };
          aiDevice = d;
          resolve(d);
        } else if (m.type === 'progress') pending.get(m.id)?.progress?.(m.progress, m.label);
        else if (m.type === 'result' || m.type === 'error') {
          const q = pending.get(m.id);
          pending.delete(m.id);
          if (m.type === 'result') q?.resolve(m.result);
          else q?.reject(new Error(m.message));
          armIdle();
        }
      };
      w.onerror = (e) => {
        reject(new Error(e.message || 'The AI worker failed to start'));
        for (const q of pending.values()) q.reject(new Error(e.message || 'The AI worker stopped'));
        pending.clear();
        stopWorker();
      };
      w.postMessage({ type: 'init', modelsUrl, runtimeUrl: window.veyra.fs.mediaUrl(p.runtime), device: settings().aiDevice, threads: Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 1)) });
    });
  })();
}

/** Free every loaded model now (the worker restarts on the next job). */
export function stopWorker() {
  worker?.terminate();
  worker = null;
  ready = null;
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
}

function armIdle() {
  if (idleTimer) clearTimeout(idleTimer);
  const min = settings().aiUnloadMin;
  if (pending.size || min <= 0) return;
  idleTimer = setTimeout(stopWorker, min * 60_000);
}

export interface RunOptions {
  /** Shown in the status bar while the job runs; omit for quick interactive jobs. */
  label?: string;
  /** What the models are for, in the download question ("Remove object"). */
  purpose: string;
  onProgress?: (p: number, label?: string) => void;
  /** Skip re-reading which models are installed when the last status says they all are. */
  cachedStatus?: boolean;
  /** Stops the job, as Cancel in the status bar does (the result is null). */
  signal?: AbortSignal;
}

/** Run an AI job. Rejects with a readable error; resolves null if the user declined a download or cancelled. */
export async function runAi<T extends AiTask>(job: T, opts: RunOptions): Promise<AiResults[T['task']] | null> {
  if (!(await ensureModels(modelsFor(job), opts.purpose, opts.cachedStatus))) return null;
  if (!worker) startWorker();
  if (idleTimer) clearTimeout(idleTimer);
  await ready;
  const id = nextId++;
  const jobId = opts.label ? `ai-${id}` : null;
  let cancelled = false;
  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    // Stopping the worker is the only way to interrupt a running model.
    for (const q of pending.values()) q.reject(new Error('cancelled'));
    pending.clear();
    stopWorker();
  };
  if (opts.signal?.aborted) return null;
  opts.signal?.addEventListener('abort', cancel, { once: true });
  if (jobId) upsertJob({ id: jobId, label: opts.label!, progress: -1, state: 'running', cancel });
  try {
    const transfer: Transferable[] = [];
    const result = await new Promise<unknown>((resolve, reject) => {
      pending.set(id, {
        resolve,
        reject,
        progress: (p, label) => {
          if (jobId) upsertJob({ id: jobId, progress: p, detail: label });
          opts.onProgress?.(p, label);
        },
      });
      worker!.postMessage({ type: 'run', id, job }, transfer);
    });
    if (jobId) removeJob(jobId);
    return result as AiResults[T['task']];
  } catch (e) {
    if (cancelled) {
      if (jobId) upsertJob({ id: jobId, state: 'cancelled' });
      return null;
    }
    let err = e as Error;
    if (/bad_alloc|out of memory|memory access out of bounds/i.test(err.message)) {
      // The runtime can't recover its memory after this: start it afresh for the next job.
      for (const q of pending.values()) q.reject(new Error('The AI worker restarted'));
      pending.clear();
      stopWorker();
      err = new Error(`${opts.purpose} ran out of memory on this computer. Close other apps or try a smaller picture, then try again`);
    }
    if (jobId) upsertJob({ id: jobId, state: 'error', detail: err.message });
    throw err;
  } finally {
    opts.signal?.removeEventListener('abort', cancel);
  }
}

/**
 * Whether AI runs on a real GPU here (WebGPU on hardware, not a software adapter), without
 * starting the worker when it hasn't run yet. Mirrors the worker's own choice.
 */
export async function aiHasGpu(): Promise<boolean> {
  if (aiDevice) return aiDevice.device === 'webgpu';
  if (settings().aiDevice === 'cpu' || !('gpu' in navigator)) return false;
  try {
    type Info = { vendor?: string; architecture?: string; description?: string; isFallbackAdapter?: boolean };
    const gpu = (navigator as unknown as { gpu: { requestAdapter(o?: object): Promise<unknown> } }).gpu;
    const a = (await gpu.requestAdapter({ powerPreference: 'high-performance' })) as { info?: Info; isFallbackAdapter?: boolean } | null;
    const name = [a?.info?.vendor, a?.info?.architecture || a?.info?.description].filter(Boolean).join(' ');
    return !!a && !(a.info?.isFallbackAdapter || a.isFallbackAdapter || /swiftshader|llvmpipe|software/i.test(name));
  } catch {
    return false;
  }
}

/** Probe which processor AI would use, starting the worker if needed (for Settings). */
export async function probeAiDevice(): Promise<{ device: 'webgpu' | 'wasm'; adapter?: string } | null> {
  const s = await aiStatus();
  if (!s.runtime.installed) return null;
  if (!worker) startWorker();
  const r = await ready!;
  armIdle();
  return r;
}
