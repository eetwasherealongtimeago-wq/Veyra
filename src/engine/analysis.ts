/** Main-thread client for the analysis workers (a small pool). */
import type { AnalysisRequest, MbProbe } from './analysis.worker';
type DistOmit<T, K extends keyof any> = T extends unknown ? Omit<T, K> : never;

type Pending = { onPartial?: (m: any) => void; resolve: (v: any) => void; reject: (e: Error) => void };

class Pool {
  private workers: Worker[] = [];
  private pending = new Map<number, Pending>();
  private next = 1;
  private rr = 0;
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
  run<T>(req: DistOmit<AnalysisRequest, "id">, onPartial?: (m: any) => void, worker?: number): Promise<T> {
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onPartial });
      const w = this.workers[(worker ?? this.rr++) % this.workers.length];
      w.postMessage({ ...req, id });
    });
  }
}

let pool: Pool | null = null;
const P = () => (pool ??= new Pool(Math.max(2, Math.min(4, (navigator.hardwareConcurrency || 4) >> 1))));

export function mbProbe(path: string): Promise<MbProbe> {
  return P().run({ type: 'probe', path });
}

/** Thumbnails at media times (seconds). Calls back per frame as they decode. */
export function thumbnails(path: string, times: number[], height: number, onThumb: (t: number, bmp: ImageBitmap) => void): Promise<void> {
  // pin by path so one worker reuses its decoder for the same file
  let h = 0;
  for (let i = 0; i < path.length; i++) h = (h * 31 + path.charCodeAt(i)) | 0;
  return P().run({ type: 'thumbs', path, times, height }, (m) => onThumb(m.t, m.bitmap), Math.abs(h));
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
