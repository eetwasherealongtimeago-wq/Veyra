/** Background FFmpeg jobs (proxies, optimized media) with a small concurrency limit. */
import type { JobProgress } from '@shared/ipc';
import { removeJob, upsertJob } from '../state/editor';

type Waiter = { resolve: (out: string) => void; reject: (e: Error) => void; uiId: string };
const waiters = new Map<string, Waiter>();
const early = new Map<string, JobProgress>();
let listening = false;

function listen() {
  if (listening) return;
  listening = true;
  window.veyra.media.onJobProgress((p) => {
    const w = waiters.get(p.jobId);
    if (!w) {
      if (p.done) early.set(p.jobId, p);
      return;
    }
    handle(p.jobId, w, p);
  });
}

function handle(jobId: string, w: Waiter, p: JobProgress) {
  if (p.done) {
    waiters.delete(jobId);
    if (p.error) {
      upsertJob({ id: w.uiId, state: p.error === 'Cancelled' ? 'cancelled' : 'error', detail: p.error.split('\n').slice(-2).join(' '), progress: 0 });
      setTimeout(() => removeJob(w.uiId), p.error === 'Cancelled' ? 1500 : 30000);
      w.reject(new Error(p.error));
    } else {
      upsertJob({ id: w.uiId, state: 'done', progress: 1 });
      setTimeout(() => removeJob(w.uiId), 4000);
      w.resolve(p.outputPath ?? '');
    }
  } else upsertJob({ id: w.uiId, progress: p.progress });
}

const MAX = 2;
let running = 0;
const queue: (() => void)[] = [];

export function transcode(opts: Parameters<typeof window.veyra.media.transcode>[0], label: string): Promise<string> {
  listen();
  const uiId = `t${Math.random().toString(36).slice(2, 9)}`;
  upsertJob({ id: uiId, label, progress: -1, state: 'running', detail: 'Waiting' });
  let cancelled = false;
  let jobId: string | null = null;
  upsertJob({
    id: uiId,
    cancel: () => {
      cancelled = true;
      if (jobId) void window.veyra.media.cancelJob(jobId);
      else {
        upsertJob({ id: uiId, state: 'cancelled' });
        setTimeout(() => removeJob(uiId), 1500);
      }
    },
  });
  return new Promise<string>((resolve, reject) => {
    const start = async () => {
      if (cancelled) {
        reject(new Error('Cancelled'));
        return next();
      }
      running++;
      upsertJob({ id: uiId, detail: undefined, progress: 0 });
      const done = (fn: () => void) => {
        running--;
        fn();
        next();
      };
      try {
        jobId = await window.veyra.media.transcode(opts);
        const w: Waiter = { uiId, resolve: (o) => done(() => resolve(o)), reject: (e) => done(() => reject(e)) };
        waiters.set(jobId, w);
        const e = early.get(jobId);
        if (e) {
          early.delete(jobId);
          handle(jobId, w, e);
        }
      } catch (e) {
        upsertJob({ id: uiId, state: 'error', detail: (e as Error).message });
        setTimeout(() => removeJob(uiId), 30000);
        done(() => reject(e as Error));
      }
    };
    queue.push(() => void start());
    next();
  });
}

function next() {
  while (running < MAX && queue.length) queue.shift()!();
}
