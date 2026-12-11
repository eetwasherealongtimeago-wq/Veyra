/**
 * Web Audio mixing graph shared by realtime playback and offline export, so what you
 * hear is exactly what gets rendered: clip pieces → clip gain/pan/fx → track fx →
 * track fader/pan → master fx → master fader.
 */
import { nodeMakeupDb } from './compressor';
import type { Clip, Effect, MediaItem, Project, Sequence, Track, Transition } from '@core/model';
import { dbToGain, evalParam } from '@core/params';
import { FLICKS, type Time } from '@core/time';
import { clipEnd, transitionRange } from '@core/timeline';
import { clipAudioKey, copyAt } from '@core/audiostreams';
import processorsUrl from './processors.ts?worker&url';
import rnnoiseUrl from '@jitsi/rnnoise-wasm/dist/rnnoise.wasm?url';
import { CHUNK_SEC, getChunk, peekChunk } from './decoder';

const workletReady = new WeakMap<BaseAudioContext, Promise<boolean>>();
/** RNNoise for the voice denoiser (112 KB, ships with the app), loaded with the worklets. */
let rnnoiseWasm: ArrayBuffer | null = null;
let rnnoiseLoad: Promise<void> | null = null;
export function ensureWorklets(ctx: BaseAudioContext): Promise<boolean> {
  let p = workletReady.get(ctx);
  if (!p) {
    rnnoiseLoad ??= fetch(rnnoiseUrl)
      .then((r) => r.arrayBuffer())
      .then((b) => void (rnnoiseWasm = b))
      .catch((err) => console.warn('voice denoiser unavailable', err));
    p = Promise.all([ctx.audioWorklet.addModule(processorsUrl), rnnoiseLoad])
      .then(() => true)
      .catch((err) => {
        console.warn('audio worklets unavailable', err);
        return false;
      });
    workletReady.set(ctx, p);
  }
  return p;
}

export interface Chain {
  input: AudioNode;
  output: AudioNode;
  nodes: AudioNode[];
  /** Update parameters in place; returns false when the chain must be rebuilt. */
  update(effects: Effect[]): boolean;
  signature: string;
}

const num = (fx: Effect, key: string, def: number) => {
  const p = fx.params[key];
  return p && typeof p.value === 'number' ? (p.value as number) : def;
};

function impulse(ctx: BaseAudioContext, seconds: number, damping: number): AudioBuffer {
  const len = Math.max(1, Math.round(seconds * ctx.sampleRate));
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  let seed = 1234567;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
  const a = Math.exp((-2 * Math.PI * damping) / ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const decay = Math.pow(1 - i / len, 2.2) * Math.exp((-3 * i) / len);
      lp = lp * a + rnd() * (1 - a);
      d[i] = lp * decay * 3;
    }
  }
  return buf;
}

/** WaveShaper curve that passes signal unchanged up to `ceiling` (linear) and holds it there. */
function clipCurve(ceiling: number): Float32Array<ArrayBuffer> {
  const n = 4097;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = Math.max(-ceiling, Math.min(ceiling, x));
  }
  return curve;
}

/** Build an effect chain (only audio effects; unknown/disabled ones are skipped). */
export function buildChain(ctx: BaseAudioContext, effects: Effect[], hasWorklets: boolean): Chain {
  const input = ctx.createGain();
  let last: AudioNode = input;
  const nodes: AudioNode[] = [input];
  const updaters: ((fx: Effect) => void)[] = [];
  const active = effects.filter((e) => e.enabled);
  for (const fx of active) {
    switch (fx.type) {
      case 'eq': {
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        const ls = ctx.createBiquadFilter();
        ls.type = 'lowshelf';
        const p1 = ctx.createBiquadFilter();
        p1.type = 'peaking';
        const p2 = ctx.createBiquadFilter();
        p2.type = 'peaking';
        const hs = ctx.createBiquadFilter();
        hs.type = 'highshelf';
        p1.Q.value = 1;
        p2.Q.value = 1;
        const set = (e: Effect) => {
          hp.frequency.value = num(e, 'hpf', 20);
          ls.frequency.value = num(e, 'lowFreq', 120);
          ls.gain.value = num(e, 'lowGain', 0);
          p1.frequency.value = num(e, 'mid1Freq', 400);
          p1.gain.value = num(e, 'mid1Gain', 0);
          p2.frequency.value = num(e, 'mid2Freq', 2500);
          p2.gain.value = num(e, 'mid2Gain', 0);
          hs.frequency.value = num(e, 'highFreq', 8000);
          hs.gain.value = num(e, 'highGain', 0);
        };
        set(fx);
        updaters.push(set);
        last.connect(hp);
        hp.connect(ls).connect(p1).connect(p2).connect(hs);
        nodes.push(hp, ls, p1, p2, hs);
        last = hs;
        break;
      }
      case 'compressor':
      case 'limiter': {
        const comp = ctx.createDynamicsCompressor();
        const makeup = ctx.createGain();
        // The compressor node isn't a true peak limiter: a clipper at the ceiling makes sure
        // no sample passes it. Below the ceiling the clipper leaves the signal untouched.
        const clipper = fx.type === 'limiter' ? ctx.createWaveShaper() : null;
        if (clipper) clipper.oversample = '4x';
        const set = (e: Effect) => {
          // The node adds its own makeup gain; cancel it so only the user's makeup applies.
          if (e.type === 'limiter') {
            comp.threshold.value = num(e, 'ceiling', -1) - 0.5;
            comp.ratio.value = 20;
            comp.attack.value = 0.001;
            comp.release.value = num(e, 'release', 80) / 1000;
            comp.knee.value = 0;
            makeup.gain.value = dbToGain(-nodeMakeupDb(comp.threshold.value, 0, 20));
            if (clipper) clipper.curve = clipCurve(dbToGain(num(e, 'ceiling', -1)));
          } else {
            comp.threshold.value = num(e, 'threshold', -18);
            comp.ratio.value = num(e, 'ratio', 3);
            comp.attack.value = num(e, 'attack', 10) / 1000;
            comp.release.value = num(e, 'release', 150) / 1000;
            comp.knee.value = num(e, 'knee', 6);
            makeup.gain.value = dbToGain(num(e, 'makeup', 0) - nodeMakeupDb(comp.threshold.value, comp.knee.value, comp.ratio.value));
          }
        };
        set(fx);
        updaters.push(set);
        last.connect(comp).connect(makeup);
        nodes.push(comp, makeup);
        last = makeup;
        if (clipper) {
          makeup.connect(clipper);
          nodes.push(clipper);
          last = clipper;
        }
        break;
      }
      case 'noiseGate':
      case 'deesser': {
        if (!hasWorklets) {
          updaters.push(() => undefined);
          break;
        }
        const node = new AudioWorkletNode(ctx, fx.type === 'noiseGate' ? 'veyra-gate' : 'veyra-deesser', { outputChannelCount: [2] });
        const set = (e: Effect) => {
          if (e.type === 'noiseGate') {
            node.parameters.get('threshold')!.value = num(e, 'threshold', -50);
            node.parameters.get('range')!.value = num(e, 'range', 30);
          } else {
            node.parameters.get('freq')!.value = num(e, 'freq', 6500);
            node.parameters.get('amount')!.value = num(e, 'amount', 6);
          }
        };
        set(fx);
        updaters.push(set);
        last.connect(node);
        nodes.push(node);
        last = node;
        break;
      }
      case 'denoise': {
        if (!hasWorklets || !rnnoiseWasm) {
          updaters.push(() => undefined);
          break;
        }
        const node = new AudioWorkletNode(ctx, 'veyra-denoise', { outputChannelCount: [2], processorOptions: { wasm: rnnoiseWasm } });
        const set = (e: Effect) => {
          node.parameters.get('amount')!.value = num(e, 'amount', 100);
          node.parameters.get('gate')!.value = num(e, 'gate', 0);
        };
        set(fx);
        updaters.push(set);
        last.connect(node);
        nodes.push(node);
        last = node;
        break;
      }
      case 'delay': {
        const out = ctx.createGain();
        const dry = ctx.createGain();
        const wet = ctx.createGain();
        const delay = ctx.createDelay(2.5);
        const fb = ctx.createGain();
        const set = (e: Effect) => {
          delay.delayTime.value = num(e, 'time', 250) / 1000;
          fb.gain.value = num(e, 'feedback', 30) / 100;
          const mix = num(e, 'mix', 25) / 100;
          wet.gain.value = mix;
          dry.gain.value = 1 - mix * 0.5;
        };
        set(fx);
        updaters.push(set);
        last.connect(dry).connect(out);
        last.connect(delay);
        delay.connect(fb).connect(delay);
        delay.connect(wet).connect(out);
        nodes.push(out, dry, wet, delay, fb);
        last = out;
        break;
      }
      case 'reverb': {
        const out = ctx.createGain();
        const dry = ctx.createGain();
        const wet = ctx.createGain();
        const conv = ctx.createConvolver();
        let irKey = '';
        const set = (e: Effect) => {
          const key = `${num(e, 'size', 1.8)}|${num(e, 'damping', 4000)}`;
          if (key !== irKey) {
            conv.buffer = impulse(ctx, num(e, 'size', 1.8), num(e, 'damping', 4000));
            irKey = key;
          }
          const mix = num(e, 'mix', 20) / 100;
          wet.gain.value = mix;
          dry.gain.value = 1 - mix * 0.6;
        };
        set(fx);
        updaters.push(set);
        last.connect(dry).connect(out);
        last.connect(conv).connect(wet).connect(out);
        nodes.push(out, dry, wet, conv);
        last = out;
        break;
      }
      default:
        updaters.push(() => undefined);
    }
  }
  const signature = active.map((e) => `${e.id}:${e.type}`).join(',') + `|w${hasWorklets ? 1 : 0}`;
  return {
    input,
    output: last,
    nodes,
    signature,
    update(next: Effect[]) {
      const act = next.filter((e) => e.enabled);
      const sig = act.map((e) => `${e.id}:${e.type}`).join(',') + `|w${hasWorklets ? 1 : 0}`;
      if (sig !== signature) return false;
      act.forEach((e, i) => updaters[i]?.(e));
      return true;
    },
  };
}

export interface TrackNode {
  track: Track;
  chain: Chain;
  fader: GainNode;
  pan: StereoPannerNode;
  analyser: AnalyserNode | null;
}

export interface MasterNode {
  chain: Chain;
  fader: GainNode;
  analyserL: AnalyserNode | null;
  analyserR: AnalyserNode | null;
  loudness: AudioWorkletNode | null;
  output: AudioNode;
}

export class MixGraph {
  tracks = new Map<string, TrackNode>();
  master: MasterNode;
  private hasWorklets: boolean;

  constructor(
    readonly ctx: BaseAudioContext,
    seq: Sequence,
    hasWorklets: boolean,
    private meters: boolean,
    destination: AudioNode,
  ) {
    this.hasWorklets = hasWorklets;
    const chain = buildChain(ctx, seq.master.effects, hasWorklets);
    const fader = ctx.createGain();
    chain.output.connect(fader);
    let analyserL: AnalyserNode | null = null;
    let analyserR: AnalyserNode | null = null;
    let loudness: AudioWorkletNode | null = null;
    fader.connect(destination);
    if (meters) {
      const split = ctx.createChannelSplitter(2);
      fader.connect(split);
      analyserL = ctx.createAnalyser();
      analyserR = ctx.createAnalyser();
      analyserL.fftSize = analyserR.fftSize = 2048;
      split.connect(analyserL, 0);
      split.connect(analyserR, 1);
      if (hasWorklets) {
        loudness = new AudioWorkletNode(ctx, 'veyra-loudness', { numberOfOutputs: 0 } as AudioWorkletNodeOptions);
        fader.connect(loudness);
      }
    }
    this.master = { chain, fader, analyserL, analyserR, loudness, output: fader };
    this.sync(seq);
  }

  /** Create/update track strips to match the sequence (params update live). */
  sync(seq: Sequence) {
    const ctx = this.ctx;
    const anySolo = seq.audioTracks.some((t) => t.solo);
    for (const track of seq.audioTracks) {
      let tn = this.tracks.get(track.id);
      if (tn && !tn.chain.update(track.effects)) {
        tn.chain.output.disconnect();
        tn.chain.input.disconnect();
        const old = tn.chain;
        tn.chain = buildChain(ctx, track.effects, this.hasWorklets);
        tn.chain.output.connect(tn.fader);
        // re-route sources feeding the old input
        old.input.connect(tn.chain.input);
      }
      if (!tn) {
        const chain = buildChain(ctx, track.effects, this.hasWorklets);
        const fader = ctx.createGain();
        const pan = ctx.createStereoPanner();
        chain.output.connect(fader).connect(pan).connect(this.master.chain.input);
        let analyser: AnalyserNode | null = null;
        if (this.meters) {
          analyser = ctx.createAnalyser();
          analyser.fftSize = 1024;
          pan.connect(analyser);
        }
        tn = { track, chain, fader, pan, analyser };
        this.tracks.set(track.id, tn);
      }
      tn.track = track;
      const audible = !track.muted && (!anySolo || track.solo);
      const g = audible ? dbToGain(track.volume) : 0;
      if (ctx instanceof AudioContext) {
        tn.fader.gain.setTargetAtTime(g, ctx.currentTime, 0.01);
        tn.pan.pan.setTargetAtTime(track.pan, ctx.currentTime, 0.01);
      } else {
        tn.fader.gain.value = g;
        tn.pan.pan.value = track.pan;
      }
    }
    if (!this.master.chain.update(seq.master.effects)) {
      const old = this.master.chain;
      this.master.chain = buildChain(ctx, seq.master.effects, this.hasWorklets);
      old.output.disconnect();
      this.master.chain.output.connect(this.master.fader);
      for (const tn of this.tracks.values()) {
        tn.pan.disconnect();
        tn.pan.connect(this.master.chain.input);
        if (tn.analyser) tn.pan.connect(tn.analyser);
      }
    }
    const mg = dbToGain(seq.master.volume);
    if (ctx instanceof AudioContext) this.master.fader.gain.setTargetAtTime(mg, ctx.currentTime, 0.01);
    else this.master.fader.gain.value = mg;
  }

  dispose() {
    for (const tn of this.tracks.values()) {
      tn.pan.disconnect();
      tn.fader.disconnect();
      tn.chain.output.disconnect();
    }
    this.master.fader.disconnect();
    this.master.loudness?.port.close();
  }
}

// ─── Clip pieces ───────────────────────────────────────────────────────────

export interface AudioClipPlan {
  clip: Clip;
  /** Decoder key: the file, or one stream of it (see `audioKey`). */
  path: string;
  /** Audible timeline range including transition overlap. */
  from: Time;
  to: Time;
  /** Fade envelope from transitions: [start, end, fromGain, toGain][] */
  fades: [Time, Time, number, number][];
}

/** Which clips are audible in [a, b) and how transitions extend/fade them. */
export function planAudio(project: Project, seq: Sequence, a: Time, b: Time, mediaPath: (m: MediaItem) => string): AudioClipPlan[] {
  const plans: AudioClipPlan[] = [];
  const trs = Object.values(seq.transitions);
  for (const c of Object.values(seq.clips)) {
    if (!c.audio || !c.enabled || c.type !== 'media' || !c.mediaId) continue;
    const m = project.media[c.mediaId];
    if (!m || m.kind === 'image' || (m.audio === undefined && m.kind !== 'audio')) continue;
    let from = c.start;
    let to = clipEnd(c);
    const fades: [Time, Time, number, number][] = [];
    for (const tr of trs as Transition[]) {
      const r = transitionRange(tr);
      if (tr.fromClipId === c.id) {
        to = Math.max(to, r.end);
        fades.push([r.start, r.end, 1, 0]);
      }
      if (tr.toClipId === c.id) {
        from = Math.min(from, r.start);
        fades.push([r.start, r.end, 0, 1]);
      }
    }
    if (to <= a || from >= b) continue;
    // each clip decodes the stream it points at, not the file's first one
    const path = mediaPath(m);
    const key = clipAudioKey(m, c.audio.stream ?? 0, path, copyAt(m, path));
    if (key === null) continue;
    plans.push({ clip: c, path: key, from, to, fades });
  }
  return plans;
}

function envelopeAt(plan: AudioClipPlan, t: Time): number {
  const c = plan.clip;
  let g = dbToGain(evalParam(c.audio!.gain, t - c.start, 0) + evalParam(c.audio!.duck, t - c.start, 0));
  for (const [s, e, g0, g1] of plan.fades) {
    if (t < s) {
      g *= g0 === 0 && g1 === 1 ? 0 : 1;
      continue;
    }
    if (t >= e) {
      g *= g1;
      continue;
    }
    const x = (t - s) / Math.max(1, e - s);
    // equal-power crossfade
    g *= g0 < g1 ? Math.sin((x * Math.PI) / 2) : Math.cos((x * Math.PI) / 2);
  }
  return g;
}

const reversedCache = new WeakMap<AudioBuffer, AudioBuffer>();
function reversed(ctx: BaseAudioContext, buf: AudioBuffer): AudioBuffer {
  let r = reversedCache.get(buf);
  if (!r) {
    r = ctx.createBuffer(buf.numberOfChannels, buf.length, buf.sampleRate);
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const s = buf.getChannelData(c);
      const d = r.getChannelData(c);
      for (let i = 0, n = s.length; i < n; i++) d[i] = s[n - 1 - i];
    }
    reversedCache.set(buf, r);
  }
  return r;
}

export interface Piece {
  key: string;
  plan: AudioClipPlan;
  chunk: number;
  /** timeline range of this piece */
  t0: Time;
  t1: Time;
}

/** Split a plan into chunk-aligned pieces intersecting [a, b). */
export function piecesFor(plan: AudioClipPlan, a: Time, b: Time): Piece[] {
  const c = plan.clip;
  const speed = c.speed;
  const lo = Math.max(plan.from, a);
  const hi = Math.min(plan.to, b);
  if (hi <= lo) return [];
  const src = (t: Time) => (speed >= 0 ? c.in + (t - c.start) * speed : c.in + (clipEnd(c) - t) * -speed) / FLICKS;
  const s0 = src(lo);
  const s1 = src(hi);
  const sLo = Math.max(0, Math.min(s0, s1));
  const sHi = Math.max(s0, s1);
  const k0 = Math.floor(sLo / CHUNK_SEC);
  const k1 = Math.floor(Math.max(sLo, sHi - 1e-9) / CHUNK_SEC);
  const out: Piece[] = [];
  for (let k = k0; k <= k1; k++) {
    // timeline range where the source is inside chunk k
    const cs = k * CHUNK_SEC * FLICKS;
    const ce = (k + 1) * CHUNK_SEC * FLICKS;
    let ta: number;
    let tb: number;
    if (speed >= 0) {
      ta = c.start + (cs - c.in) / (speed || 1);
      tb = c.start + (ce - c.in) / (speed || 1);
    } else {
      tb = clipEnd(c) - (cs - c.in) / -speed;
      ta = clipEnd(c) - (ce - c.in) / -speed;
    }
    const t0 = Math.round(Math.max(lo, ta));
    const t1 = Math.round(Math.min(hi, tb));
    if (t1 > t0) out.push({ key: `${c.id}:${k}`, plan, chunk: k, t0, t1 });
  }
  return out;
}

/**
 * Schedule one piece. `when(t)` maps timeline time to context time. Returns the source
 * node, or null when the chunk isn't decoded yet (realtime) / has no audio.
 */
export function schedulePiece(ctx: BaseAudioContext, graph: MixGraph, piece: Piece, buffer: AudioBuffer, when: (t: Time) => number, globalRate: number, clipNodes: Map<string, { input: AudioNode; chain: Chain; pan: StereoPannerNode }>, hasWorklets: boolean, minStart = 0): AudioBufferSourceNode | null {
  const { plan } = piece;
  const c = plan.clip;
  const tn = graph.tracks.get(c.trackId);
  if (!tn) return null;
  let cn = clipNodes.get(c.id);
  if (!cn) {
    const chain = buildChain(ctx, c.audio!.effects, hasWorklets);
    const pan = ctx.createStereoPanner();
    pan.pan.value = Math.max(-1, Math.min(1, evalParam(c.audio!.pan, 0, 0)));
    chain.output.connect(pan).connect(tn.chain.input);
    cn = { input: chain.input, chain, pan };
    clipNodes.set(c.id, cn);
  }
  const speed = Math.abs(c.speed) || 1;
  const rev = c.speed < 0;
  const buf = rev ? reversed(ctx, buffer) : buffer;
  const node = ctx.createBufferSource();
  node.buffer = buf;
  node.playbackRate.value = speed * globalRate;
  // source offset inside the chunk
  const srcAt = (t: Time) => (rev ? c.in + (clipEnd(c) - t) * speed : c.in + (t - c.start) * speed) / FLICKS;
  const chunkStart = piece.chunk * CHUNK_SEC;
  let startWhen = when(piece.t0);
  let offset = rev ? chunkStart + buffer.duration - srcAt(piece.t0) : srcAt(piece.t0) - chunkStart;
  let dur = ((piece.t1 - piece.t0) / FLICKS) * speed;
  if (startWhen < minStart) {
    const late = minStart - startWhen;
    startWhen = minStart;
    offset += late * speed * globalRate;
    dur -= late * speed * globalRate;
  }
  if (dur <= 0.0005 || offset >= buf.duration) return null;
  offset = Math.max(0, offset);
  // channel routing
  let src: AudioNode = node;
  const ch = c.audio!.channel;
  if (ch >= 0) {
    const split = ctx.createChannelSplitter(buf.numberOfChannels);
    const mono = ctx.createGain();
    node.connect(split);
    split.connect(mono, Math.min(ch, buf.numberOfChannels - 1));
    src = mono;
  }
  // gain envelope (clip gain keyframes × transition fades)
  const g = ctx.createGain();
  const animated = !!c.audio!.gain.keys?.length || !!c.audio!.duck?.keys?.length || plan.fades.some(([s, e]) => e > piece.t0 && s < piece.t1);
  const timelineDur = (piece.t1 - piece.t0) / FLICKS / globalRate;
  if (animated) {
    const steps = Math.max(2, Math.min(4000, Math.ceil(timelineDur * 200)));
    const curve = new Float32Array(steps);
    for (let i = 0; i < steps; i++) curve[i] = envelopeAt(plan, piece.t0 + ((piece.t1 - piece.t0) * i) / (steps - 1));
    try {
      g.gain.setValueCurveAtTime(curve, when(piece.t0), Math.max(0.001, timelineDur));
    } catch {
      g.gain.value = curve[0];
    }
  } else g.gain.value = envelopeAt(plan, piece.t0);
  src.connect(g).connect(cn.input);
  node.start(startWhen, offset, dur);
  return node;
}

/** Render a sequence's mix for [start, end) offline (export / bounce). */
export async function renderMix(project: Project, seq: Sequence, start: Time, end: Time, sampleRate: number, channels: number, mediaPath: (m: MediaItem) => string, onProgress?: (p: number) => void): Promise<AudioBuffer> {
  const length = Math.max(1, Math.round(((end - start) / FLICKS) * sampleRate));
  const ctx = new OfflineAudioContext(channels, length, sampleRate);
  const hasWorklets = await ensureWorklets(ctx);
  const graph = new MixGraph(ctx, seq, hasWorklets, false, ctx.destination);
  const plans = planAudio(project, seq, start, end, mediaPath);
  const clipNodes = new Map();
  const pieces = plans.flatMap((p) => piecesFor(p, start, end));
  let done = 0;
  for (const piece of pieces) {
    const buf = await getChunk(ctx, piece.plan.path, piece.chunk);
    done++;
    onProgress?.(done / Math.max(1, pieces.length) * 0.5);
    if (!buf) continue;
    schedulePiece(ctx, graph, piece, buf, (t) => (t - start) / FLICKS, 1, clipNodes, hasWorklets);
  }
  const out = await ctx.startRendering();
  onProgress?.(1);
  return out;
}

export { peekChunk, getChunk };
