/** Main-thread client for the analysis workers (a small pool). */
import type { AnalysisRequest, MbProbe, MotionResult, TrackPose, TrackResult } from './analysis.worker';
import type { SourceColor } from '@core/hdr';
import { joinChanges, type FrameChanges } from '@core/scenes';
export type { TrackPose, TrackResult };
type DistOmit<T, K extends keyof any> = T extends unknown ? Omit<T, K> : never;

type Pending = { onPartial?: (m: any) => void; resolve: (v: any) => void; reject: (e: Error) => void };

class Pool {
  private workers: Worker[] = [];
  private pending = new Map<number, Pending>();
  private next = 1;
  private rr = 0;
  get size() {
    return this.workers.length;
  }
  constructor(size: number) {
    for (let i = 0; i < size; i++) {
      const w = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module', name: `analysis-${i}` });
      w.onmessage = (e) => {
        const m = e.data;
        const p = this.pending.get(m.id);
        if (!p) return;
        if (m.partial) p.onPartial?.(m);
        if (m.done) {
          this.pending.delete(m.id);
          if (m.error) p.reject(new Error(m.error));
          else p.resolve(m.result);
        }
      };
      this.workers.push(w);
    }
  }
  dispose() {
    for (const w of this.workers) w.terminate();
    for (const p of this.pending.values()) p.reject(new Error('disposed'));
    this.pending.clear();
  }
  run<T>(req: DistOmit<AnalysisRequest, "id">, onPartial?: (m: any) => void, worker?: number, signal?: AbortSignal): Promise<T> {
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onPartial });
      const w = this.workers[(worker ?? this.rr++) % this.workers.length];
      w.postMessage({ ...req, id });
      signal?.addEventListener('abort', () => w.postMessage({ type: 'cancel', target: id }), { once: true });
    });
  }
}

let pool: Pool | null = null;
const P = () => (pool ??= new Pool(Math.max(2, Math.min(4, (navigator.hardwareConcurrency || 4) >> 1))));

export function mbProbe(path: string): Promise<MbProbe> {
  return P().run({ type: 'probe', path });
}

/** Thumbnails at media times (seconds). Calls back per frame as they decode. */
export function thumbnails(path: string, times: number[], height: number, onThumb: (t: number, bmp: ImageBitmap) => void, color?: SourceColor): Promise<void> {
  // pin by path so one worker reuses its decoder for the same file
  let h = 0;
  for (let i = 0; i < path.length; i++) h = (h * 31 + path.charCodeAt(i)) | 0;
  return P().run({ type: 'thumbs', path, times, height, color }, (m) => onThumb(m.t, m.bitmap), Math.abs(h));
}

export interface Peaks {
  binsPerSec: number;
  data: Float32Array;
}

export function computePeaks(path: string, binsPerSec = 200, onProgress?: (p: number) => void): Promise<Peaks | null> {
  return P().run({ type: 'peaks', path, binsPerSec }, (m) => onProgress?.(m.progress));
}

export type { MbProbe };

/**
 * Probe a file and decode frames at the given times in a fresh worker, so no cached
 * demuxer/decoder state from an earlier file at the same path can mask a bad file.
 */
export async function verifyDecode(path: string, times: number[]): Promise<{ probe: MbProbe; decoded: number }> {
  const pool = new Pool(1);
  try {
    const probe = await pool.run<MbProbe>({ type: 'probe', path });
    let decoded = 0;
    if (probe.video?.canDecode && times.length) {
      await pool.run({ type: 'thumbs', path, times, height: 90 }, (m) => {
        decoded++;
        (m.bitmap as ImageBitmap | undefined)?.close();
      });
    }
    return { probe, decoded };
  } finally {
    pool.dispose();
  }
}

/**
 * Camera motion between consecutive frames of a clip, for stabilization. `first` and `count` are
 * source frames at `fps`. Long clips are split across the workers, each chunk sharing its first
 * frame with the previous chunk's last. Rejects with "cancelled" when the signal aborts.
 */
export async function analyzeMotion(path: string, fps: number, first: number, count: number, onProgress: (p: number) => void, signal?: AbortSignal): Promise<MotionResult> {
  const pool = P();
  const parts = Math.max(1, Math.min(pool.size, Math.floor(count / 90)));
  const per = Math.ceil((count - 1) / parts);
  const done = new Array(parts).fill(0);
  const chunks = await Promise.all(
    Array.from({ length: parts }, (_, i) => {
      const a = i * per;
      const n = Math.min(count - 1 - a, per) + 1;
      return pool.run<MotionResult>(
        { type: 'motion', path, fps, first: first + a, count: n },
        (m) => {
          done[i] = m.progress * n;
          onProgress(done.reduce((s, v) => s + v, 0) / (count + parts - 1));
        },
        i,
        signal,
      ).then((r) => ({ r, n }));
    }),
  );
  const steps = chunks.flatMap((c) => c.r.steps);
  const measured = chunks.reduce((s, c) => s + c.r.measured * c.r.steps.length, 0) / Math.max(1, steps.length);
  return { steps, aspect: chunks[0].r.aspect, measured };
}

/**
 * Follow a box through a clip's source frames, from `from` to `to` (backward when `to` is
 * smaller). Samples ([frame, x, y, scale, angle]) arrive in batches as they're found; stopping
 * keeps what was tracked.
 */
export function trackRegion(path: string, fps: number, from: number, to: number, start: TrackPose, onSamples: (samples: number[][], progress: number) => void, signal?: AbortSignal): Promise<TrackResult> {
  return P().run({ type: 'track', path, fps, from, to, start }, (m) => onSamples(m.samples ?? [], m.progress), undefined, signal);
}

/**
 * How much each source frame (`first` to `first + count - 1`, at `fps`) changes from the three
 * before it, for scene cut detection. Long clips are split across the workers; each part starts
 * three frames into the one before so every frame is compared with its predecessors.
 */
export async function analyzeSceneChanges(path: string, fps: number, first: number, count: number, onProgress: (p: number) => void, signal?: AbortSignal): Promise<FrameChanges> {
  const pool = P();
  const OVER = 3;
  const parts = Math.max(1, Math.min(pool.size, Math.floor(count / 240)));
  const per = Math.ceil(count / parts);
  const done = new Array(parts).fill(0);
  const total = count + (parts - 1) * OVER;
  const chunks = await Promise.all(
    Array.from({ length: parts }, (_, i) => {
      const a = Math.max(0, i * per - (i ? OVER : 0));
      const n = Math.min(count, (i + 1) * per) - a;
      return pool.run<FrameChanges>(
        { type: 'scenes', path, fps, first: first + a, count: n },
        (m) => {
          done[i] = m.progress * n;
          onProgress(done.reduce((s, v) => s + v, 0) / total);
        },
        i,
        signal,
      );
    }),
  );
  return joinChanges(chunks, OVER);
}
