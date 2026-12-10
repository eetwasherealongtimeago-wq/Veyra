/**
 * Realtime audio: owns the AudioContext (the master clock for playback), schedules
 * decoded chunks slightly ahead of the playhead and exposes meters.
 */
import type { MediaItem, Project, Sequence } from '@core/model';
import { FLICKS, type Time } from '@core/time';
import { sequenceDuration } from '@core/timeline';
import { CHUNK_SEC } from './decoder';
import { MixGraph, ensureWorklets, getChunk, peekChunk, piecesFor, planAudio, schedulePiece, type Chain } from './graph';

export interface MeterReading {
  master: { peak: [number, number]; rms: [number, number] };
  tracks: Record<string, number>;
  loudness: { momentary: number; short: number; integrated: number; peak: number } | null;
}

const LOOKAHEAD = 0.6; // seconds scheduled ahead
const DECODE_AHEAD = 4; // seconds decoded ahead

export class AudioEngine {
  readonly ctx: AudioContext;
  private graph: MixGraph | null = null;
  private graphSeqId: string | null = null;
  private project: Project | null = null;
  private seqId: string | null = null;
  private hasWorklets = false;
  /** Whether the current graph was built with the worklets. */
  private graphWorklets = false;
  private playing = false;
  private rate = 1;
  private t0: Time = 0;
  private ctxStart = 0;
  private scheduled = new Map<string, AudioBufferSourceNode>();
  private clipNodes = new Map<string, { input: AudioNode; chain: Chain; pan: StereoPannerNode }>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private loudness: MeterReading['loudness'] = null;
  preferProxies = true;
  /** called when playback reaches the end of the sequence */
  onEnded: (() => void) | null = null;
  ready: Promise<void>;
  private bufL = new Float32Array(2048);
  private bufR = new Float32Array(2048);
  private bufT = new Float32Array(1024);

  constructor() {
    this.ctx = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 });
    this.ready = ensureWorklets(this.ctx).then((ok) => {
      this.hasWorklets = ok;
      // A graph built before the worklets loaded lacks them (loudness meter, gate,
      // de-esser): rebuild it now, or at the next play if it's playing.
      if (!this.playing) this.rebuildIfStale();
    });
  }

  private mediaPath = (m: MediaItem) => {
    if (this.preferProxies && this.project?.settings.useProxies && m.proxy) return m.proxy.path;
    if (!m.decodable && m.optimized) return m.optimized.path;
    if (!m.decodable && m.proxy) return m.proxy.path;
    return m.path;
  };

  private seq(): Sequence | null {
    if (!this.project) return null;
    const id = this.seqId ?? this.project.activeSequenceId;
    return id ? (this.project.sequences[id] ?? null) : null;
  }

  setProject(project: Project, seqId: string | null = this.seqId) {
    this.project = project;
    this.seqId = seqId;
    const seq = this.seq();
    if (!seq) return;
    if (!this.graph || this.graphSeqId !== seq.id) {
      this.graph?.dispose();
      this.graph = new MixGraph(this.ctx, seq, this.hasWorklets, true, this.ctx.destination);
      this.graphSeqId = seq.id;
      this.graphWorklets = this.hasWorklets;
      this.graph.master.loudness?.port.addEventListener('message', (e) => (this.loudness = e.data));
      this.graph.master.loudness?.port.start();
    } else this.graph.sync(seq);
    // Clip-level parameter changes during playback: simplest correct approach is to
    // reschedule everything from the current position.
    if (this.playing) this.reschedule();
  }

  /** Current timeline time according to the audio clock. */
  time(): Time {
    if (!this.playing) return this.t0;
    return Math.round(this.t0 + (this.ctx.currentTime - this.ctxStart) * this.rate * FLICKS);
  }

  isPlaying() {
    return this.playing;
  }

  /** Absolute (performance.timeOrigin-based) ms at which timeline time t0 is heard. */
  epochFor(): number {
    const ts = this.ctx.getOutputTimestamp();
    const ctxTime = ts.contextTime ?? this.ctx.currentTime;
    const perf = ts.performanceTime ?? performance.now();
    return performance.timeOrigin + perf + (this.ctxStart - ctxTime) * 1000;
  }

  /** Start playback at t. Waits briefly for the first audio to decode (pre-roll). */
  private rebuildIfStale() {
    if (!this.graph || this.graphWorklets === this.hasWorklets || !this.project) return;
    this.graph.dispose();
    this.graph = null;
    this.graphSeqId = null;
    this.setProject(this.project, this.seqId);
  }

  async play(t: Time, rate = 1): Promise<number> {
    await this.ready;
    if (this.ctx.state !== 'running') await this.ctx.resume();
    this.stopSources();
    this.rebuildIfStale();
    this.rate = rate;
    this.t0 = t;
    const seq = this.seq();
    if (seq && this.project && rate > 0 && rate <= 4) {
      const plans = planAudio(this.project, seq, t, t + 0.5 * FLICKS, this.mediaPath);
      const needed = plans.flatMap((p) => piecesFor(p, t, t + Math.round(0.5 * FLICKS)));
      await Promise.race([Promise.all(needed.map((p) => getChunk(this.ctx, p.plan.path, p.chunk))), sleep(400)]);
    }
    this.ctxStart = this.ctx.currentTime + 0.03;
    this.playing = true;
    this.tick();
    this.timer ??= setInterval(() => this.tick(), 25);
    this.graph?.master.loudness?.port.postMessage('reset');
    return this.epochFor();
  }

  pause(): Time {
    const t = this.time();
    this.playing = false;
    this.t0 = t;
    this.stopSources();
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    return t;
  }

  seek(t: Time) {
    if (this.playing) {
      this.t0 = t;
      this.ctxStart = this.ctx.currentTime + 0.02;
      this.reschedule();
    } else this.t0 = t;
  }

  private reschedule() {
    const t = this.time();
    this.stopSources();
    this.t0 = t;
    this.ctxStart = this.ctx.currentTime + 0.02;
    this.tick();
  }

  private stopSources() {
    for (const n of this.scheduled.values()) {
      try {
        n.stop();
      } catch {
        /* not started */
      }
      n.disconnect();
    }
    this.scheduled.clear();
    for (const cn of this.clipNodes.values()) {
      cn.pan.disconnect();
      cn.chain.output.disconnect();
    }
    this.clipNodes.clear();
  }

  private tick() {
    if (!this.playing || !this.project) return;
    const seq = this.seq();
    if (!seq || !this.graph) return;
    const now = this.time();
    const dur = sequenceDuration(seq);
    if (now >= dur && this.rate > 0) {
      this.onEnded?.();
      return;
    }
    if (this.rate <= 0 || this.rate > 4) return; // reverse / very fast shuttle: silent
    const winEnd = now + Math.round(LOOKAHEAD * this.rate * FLICKS);
    const decodeEnd = now + Math.round(DECODE_AHEAD * this.rate * FLICKS);
    const plans = planAudio(this.project, seq, now, decodeEnd, this.mediaPath);
    const when = (t: Time) => this.ctxStart + (t - this.t0) / FLICKS / this.rate;
    for (const plan of plans) {
      for (const piece of piecesFor(plan, now, decodeEnd)) {
        if (this.scheduled.has(piece.key)) continue;
        const buf = peekChunk(this.ctx, piece.plan.path, piece.chunk);
        if (buf === undefined || buf === null) continue; // decoding (or silent)
        if (piece.t0 >= winEnd) continue; // decoded, schedule later
        const node = schedulePiece(this.ctx, this.graph, piece, buf, when, this.rate, this.clipNodes, this.hasWorklets, this.ctx.currentTime + 0.005);
        if (node) {
          this.scheduled.set(piece.key, node);
          node.onended = () => {
            if (this.scheduled.get(piece.key) === node) {
              // keep key to avoid rescheduling the same piece in this session
            }
            node.disconnect();
          };
        }
      }
    }
    void CHUNK_SEC;
  }

  /** Short audio blip at t while scrubbing (like tape scrub). */
  async scrub(t: Time) {
    if (this.playing || !this.project || !this.graph) return;
    const seq = this.seq();
    if (!seq) return;
    if (this.ctx.state !== 'running') await this.ctx.resume();
    const len = Math.round(0.07 * FLICKS);
    const plans = planAudio(this.project, seq, t, t + len, this.mediaPath);
    const start = this.ctx.currentTime + 0.01;
    const nodes = new Map();
    for (const plan of plans)
      for (const piece of piecesFor(plan, t, t + len)) {
        const buf = peekChunk(this.ctx, piece.plan.path, piece.chunk);
        if (!buf) continue;
        const n = schedulePiece(this.ctx, this.graph, piece, buf, (x) => start + (x - t) / FLICKS, 1, nodes, this.hasWorklets);
        n?.addEventListener('ended', () => {
          for (const cn of nodes.values()) {
            cn.pan.disconnect();
          }
        });
      }
  }

  meters(): MeterReading {
    const g = this.graph;
    const res: MeterReading = { master: { peak: [0, 0], rms: [0, 0] }, tracks: {}, loudness: this.loudness };
    if (!g) return res;
    const read = (a: AnalyserNode | null, buf: Float32Array): [number, number] => {
      if (!a) return [0, 0];
      const b = buf.length === a.fftSize ? buf : new Float32Array(a.fftSize);
      a.getFloatTimeDomainData(b as Float32Array<ArrayBuffer>);
      let peak = 0;
      let sum = 0;
      for (let i = 0; i < b.length; i++) {
        const v = Math.abs(b[i]);
        if (v > peak) peak = v;
        sum += v * v;
      }
      return [peak, Math.sqrt(sum / b.length)];
    };
    const [pl, rl] = read(g.master.analyserL, this.bufL);
    const [pr, rr] = read(g.master.analyserR, this.bufR);
    res.master = { peak: [pl, pr], rms: [rl, rr] };
    for (const [id, tn] of g.tracks) res.tracks[id] = read(tn.analyser, this.bufT)[0];
    if (!this.playing) res.loudness = this.loudness;
    return res;
  }

  dispose() {
    this.pause();
    this.graph?.dispose();
    void this.ctx.close();
  }
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
