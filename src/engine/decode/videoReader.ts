/**
 * Frame provider for one video stream.
 *
 * Playback: a forward iterator decodes ahead into a small queue (frames are closed as
 * soon as they're superseded, so hardware decoders never starve).
 * Scrubbing/seeking: the iterator restarts at the new position; requests coalesce so
 * only the newest position is decoded ("latest wins").
 */
import { VideoSampleSink, type InputVideoTrack, type VideoSample } from 'mediabunny';

export interface FrameInfo {
  sample: VideoSample;
  /** media seconds */
  start: number;
  end: number;
}

const AHEAD = 6;

/**
 * Tolerance at frame boundaries, in seconds: a time this close below a frame's start
 * belongs to that frame (absorbs float rounding of timestamps). Everything that asks
 * "does this frame cover t" must use the same rule, or a waiter can disagree with the
 * reader about the current frame and wait forever.
 */
const EDGE = 1e-6;

/** Whether frame f is the one to show at media time t. */
export function covers(f: FrameInfo, t: number): boolean {
  return t >= f.start - EDGE && t < f.end - EDGE;
}

export class VideoReader {
  private sink: VideoSampleSink;
  private iter: AsyncGenerator<VideoSample, void, unknown> | null = null;
  private queue: FrameInfo[] = [];
  private current: FrameInfo | null = null;
  private iterStart = -1;
  get startedAt() {
    return this.iterStart;
  }
  private filling = false;
  private generation = 0;
  private pendingRestart: number | null = null;
  private ended = false;
  private disposed = false;
  lastUsed = performance.now();
  /** Called when a new frame becomes available (to trigger a redraw while paused). */
  onFrame: (() => void) | null = null;

  constructor(
    readonly track: InputVideoTrack,
    readonly duration: number,
  ) {
    this.sink = new VideoSampleSink(track, { hardwareAcceleration: 'no-preference' } as never);
  }

  /**
   * Best frame for media time t (seconds), synchronously. Returns the closest decoded
   * frame (possibly stale) and schedules decoding as needed.
   */
  frameAt(t: number, playing: boolean): FrameInfo | null {
    this.lastUsed = performance.now();
    if (this.disposed) return null;
    t = Math.max(0, Math.min(t, Math.max(0, this.duration - 1e-4)));
    // 1. Promote queued frames whose start has been reached.
    while (this.queue.length && this.queue[0].start <= t + EDGE) this.setCurrent(this.queue.shift()!);
    const cur = this.current;
    // 2. Current frame covers t: done.
    if (cur && covers(cur, t)) {
      this.ensureFill();
      return cur;
    }
    // 3. Decide whether the running iterator will reach t soon, or we must seek.
    const lookahead = playing ? 1.0 : 0.25;
    // A seek already on its way to (about) t: wait for it instead of restarting, or
    // rapid polling (export, fast scrubbing) would restart forever and never decode.
    if (this.seeking && this.iter) {
      const target = this.pendingRestart ?? this.iterStart;
      if (Math.abs(t - target) < 1e-6 || (t >= target && t - target < lookahead)) {
        this.ensureFill();
        return this.current;
      }
    }
    if (!this.iter || !cur || t < cur.start - EDGE) {
      this.restart(t);
    } else if (this.queue.length) {
      // queue[0].start > t: a gap between frames (VFR) — hold current frame.
      this.ensureFill();
    } else if (this.ended || t > cur.end + lookahead || (!this.filling && t >= cur.end)) {
      if (!this.ended || t < this.duration - 1e-3) this.restart(t);
    } else {
      this.ensureFill();
    }
    return this.current;
  }

  /** The stream has no frame after the current one (it was decoded to the end). */
  get exhausted(): boolean {
    return this.ended && !this.seeking && this.pendingRestart === null && this.queue.length === 0;
  }

  private setCurrent(f: FrameInfo) {
    if (this.current && this.current !== f) this.current.sample.close();
    this.current = f;
  }

  private restart(t: number) {
    if (this.filling) {
      // Coalesce: remember only the newest target; the running fill picks it up.
      this.pendingRestart = t;
      this.generation++;
      return;
    }
    this.doRestart(t);
  }

  private doRestart(t: number) {
    this.generation++;
    this.pendingRestart = null;
    for (const f of this.queue) f.sample.close();
    this.queue = [];
    void this.iter?.return(undefined).catch(() => undefined);
    this.iter = this.sink.samples(t);
    this.iterStart = t;
    this.ended = false;
    this.seeking = true;
    this.ensureFill();
  }

  private seeking = false;

  private ensureFill() {
    if (this.filling || this.ended || !this.iter || this.disposed) return;
    if (this.queue.length >= AHEAD) return;
    this.filling = true;
    const gen = this.generation;
    const iter = this.iter;
    void (async () => {
      try {
        while (!this.disposed && gen === this.generation && this.queue.length < AHEAD) {
          const r = await iter.next();
          if (r.done) {
            this.ended = true;
            break;
          }
          const s = r.value;
          if (gen !== this.generation) {
            s.close();
            break;
          }
          const f: FrameInfo = { sample: s, start: s.timestamp, end: s.timestamp + (s.duration > 0 ? s.duration : 1 / 30) };
          if (this.seeking) {
            // First frame after a seek replaces whatever was shown.
            this.seeking = false;
            this.setCurrent(f);
          } else this.queue.push(f);
          this.onFrame?.();
        }
      } catch (err) {
        if (!this.disposed) console.warn('decode error', err);
        this.ended = true;
      } finally {
        this.filling = false;
        if (this.pendingRestart !== null) this.doRestart(this.pendingRestart);
        else if (!this.ended && gen === this.generation && this.queue.length < AHEAD) this.ensureFill();
      }
    })();
  }

  /** Exact frame for export / thumbnails (awaits decode). Caller must close the returned sample. */
  async exactFrame(t: number): Promise<VideoSample | null> {
    return this.sink.getSample(Math.max(0, Math.min(t, this.duration - 1e-4)));
  }

  dispose() {
    this.disposed = true;
    this.generation++;
    void this.iter?.return(undefined).catch(() => undefined);
    for (const f of this.queue) f.sample.close();
    this.queue = [];
    this.current?.sample.close();
    this.current = null;
  }
}
