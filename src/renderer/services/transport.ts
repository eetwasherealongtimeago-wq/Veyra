/**
 * Playback transport for the two viewers. The AudioContext is the master clock: the
 * render worker is told the absolute time at which timeline time t0 is heard and
 * extrapolates from there, so picture and sound share one clock.
 */
import { audioStreamsToPlace } from '@core/audiostreams';
import type { MediaItem, Project, Sequence } from '@core/model';
import { FLICKS, frameDuration, snapToFrame, type Time } from '@core/time';
import { sequenceDuration } from '@core/timeline';
import { createMediaClip, createSequence, defaultSequenceSettings } from '@core/factory';
import { EngineClient } from '@engine/client';
import { AudioEngine } from '@engine/audio/engine';
import { store } from '../state/project';
import { editor, toast, useEditor, type ViewerId } from '../state/editor';
import { settings } from '../state/settings';

const SOURCE_SEQ = '__source';

/** A one-clip project used to play a media item in the source viewer. */
export function sourceProject(base: Project, m: MediaItem): Project {
  const fr = m.video?.frameRate ?? base.settings.sequence.frameRate;
  const settings = defaultSequenceSettings({
    width: m.video?.width ?? base.settings.sequence.width,
    height: m.video?.height ?? base.settings.sequence.height,
    frameRate: fr,
  });
  if (m.video && (m.video.rotation === 90 || m.video.rotation === 270)) {
    settings.width = m.video.height;
    settings.height = m.video.width;
  }
  const seq = createSequence('Source', base.rootBinId, settings, { video: 1, audio: Math.max(1, Math.min(8, audioStreamsToPlace(m.audio).length)) });
  seq.id = SOURCE_SEQ;
  const dur = m.kind === 'image' ? base.settings.stillDuration : m.duration;
  if (m.kind !== 'audio') {
    const c = createMediaClip(m, seq.videoTracks[0].id, 'video', 0, { duration: dur });
    seq.clips[c.id] = c;
  }
  if (m.audio) {
    const streams = audioStreamsToPlace(m.audio);
    for (let k = 0; k < Math.min(seq.audioTracks.length, streams.length); k++) {
      const c = createMediaClip(m, seq.audioTracks[k].id, 'audio', 0, { duration: dur, stream: streams[k] });
      seq.clips[c.id] = c;
    }
  }
  return { ...base, media: { [m.id]: m }, sequences: { [SOURCE_SEQ]: seq }, activeSequenceId: SOURCE_SEQ, view: {} };
}

export class Transport {
  engine: EngineClient | null = null;
  private _audio: AudioEngine | null = null;
  private raf = 0;
  private proj: Project | null = null;
  private rate = 0;
  private startToken = 0;
  private srcMedia: MediaItem | null = null;
  constructor(readonly id: ViewerId) {}

  get audio(): AudioEngine {
    if (!this._audio) {
      this._audio = new AudioEngine();
      if (this.proj) this._audio.setProject(this.proj);
      this._audio.preferProxies = true;
    }
    return this._audio;
  }
  hasAudio() {
    return !!this._audio;
  }

  project(): Project | null {
    return this.id === 'program' ? store.state : this.proj;
  }
  sequence(): Sequence | null {
    const p = this.project();
    if (!p || !p.activeSequenceId) return null;
    return p.sequences[p.activeSequenceId] ?? null;
  }
  frameDur(): Time {
    const s = this.sequence();
    return s ? frameDuration(s.settings.frameRate) : Math.round(FLICKS / 30);
  }
  snap(t: Time): Time {
    const s = this.sequence();
    return s ? snapToFrame(t, s.settings.frameRate) : t;
  }
  duration(): Time {
    const s = this.sequence();
    return s ? sequenceDuration(s) : 0;
  }
  get t(): Time {
    const e = editor();
    return this.id === 'program' ? e.playhead : e.source.t;
  }
  private setT(t: Time) {
    if (this.id === 'program') useEditor.setState({ playhead: t });
    else useEditor.setState((s) => ({ source: { ...s.source, t } }));
  }
  get playing(): boolean {
    return this.rate !== 0;
  }

  /** Program: follow the project store. */
  syncProject(p: Project, patches?: Parameters<EngineClient['applyPatches']>[0]) {
    if (this.id === 'program') {
      this.proj = p;
      if (patches && this.engine) this.engine.applyPatches(patches);
      else this.engine?.setProject(p);
      this._audio?.setProject(p, null);
    }
  }

  /** Source: load a media item (or null to clear). */
  loadSource(m: MediaItem | null, at?: Time) {
    if (this.id !== 'source') return;
    this.pause();
    this.srcMedia = m;
    this.proj = m ? sourceProject(store.state, m) : null;
    if (this.proj) {
      this.engine?.setProject(this.proj);
      this.engine?.setSequence(SOURCE_SEQ);
      this._audio?.setProject(this.proj, SOURCE_SEQ);
    } else this.engine?.setSequence(null);
    useEditor.setState({ source: { mediaId: m?.id ?? null, t: 0 } });
    this.seek(at ?? m?.inPoint ?? 0);
  }

  /** Source: refresh when the item changed in the project (e.g. a proxy finished). */
  refreshSource() {
    if (this.id !== 'source' || !this.srcMedia) return;
    const m = store.state.media[this.srcMedia.id];
    if (!m) return this.loadSource(null);
    if (m === this.srcMedia) return;
    const t = this.t;
    const changedPlayback = m.proxy !== this.srcMedia.proxy || m.optimized !== this.srcMedia.optimized || m.path !== this.srcMedia.path;
    this.srcMedia = m;
    this.proj = sourceProject(store.state, m);
    if (changedPlayback) {
      this.engine?.setProject(this.proj);
      this.engine?.setSequence(SOURCE_SEQ);
      this._audio?.setProject(this.proj, SOURCE_SEQ);
      this.engine?.seek(t);
    } else {
      this.engine?.setProject(this.proj);
    }
  }

  attach(engine: EngineClient) {
    this.engine = engine;
    const p = this.project();
    if (p) {
      engine.setProject(p);
      if (this.id === 'source') engine.setSequence(SOURCE_SEQ);
    }
    engine.onError = (m) => toast(`Viewer: ${m}`, 'error');
    engine.seek(this.t);
  }
  detach(engine: EngineClient) {
    if (this.engine === engine) this.engine = null;
  }

  async play(rate = 1) {
    const seq = this.sequence();
    if (!seq) return;
    const dur = this.duration();
    let t = this.t;
    const range = this.loopRange();
    if (rate > 0 && t >= (range?.[1] ?? dur) - this.frameDur()) t = range?.[0] ?? 0;
    if (rate < 0 && t <= 0) return;
    const token = ++this.startToken;
    this.rate = rate;
    this.markPlaying(rate);
    const epoch = await this.audio.play(t, rate);
    if (token !== this.startToken) return;
    this.engine?.play(t, rate, epoch);
    cancelAnimationFrame(this.raf);
    const loop = () => {
      if (token !== this.startToken) return;
      const now = this.audio.time();
      const r = this.loopRange();
      const end = r?.[1] ?? dur;
      if (this.rate > 0 && now >= end) {
        if (editor().loop) {
          this.seek(r?.[0] ?? 0);
        } else {
          this.pause(end - this.frameDur());
          return;
        }
      } else if (this.rate < 0 && now <= 0) {
        this.pause(0);
        return;
      } else this.setT(Math.max(0, now));
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  private loopRange(): [Time, Time] | null {
    if (!editor().loop) return null;
    if (this.id === 'program') {
      const s = this.sequence();
      if (s && s.inPoint != null && s.outPoint != null && s.outPoint > s.inPoint) return [s.inPoint, s.outPoint];
    } else if (this.srcMedia) {
      const m = store.state.media[this.srcMedia.id];
      if (m?.inPoint != null && m.outPoint != null && m.outPoint > m.inPoint) return [m.inPoint, m.outPoint];
    }
    return null;
  }

  private markPlaying(rate: number) {
    useEditor.setState((s) => ({ playing: { ...s.playing, [this.id]: rate } }));
  }

  pause(at?: Time) {
    this.startToken++;
    cancelAnimationFrame(this.raf);
    const wasPlaying = this.rate !== 0;
    this.rate = 0;
    let t = at ?? (wasPlaying && this._audio ? this._audio.time() : this.t);
    if (this._audio?.isPlaying()) this._audio.pause();
    t = this.snap(Math.max(0, t));
    this.engine?.pause(t);
    this.setT(t);
    if (wasPlaying) this.markPlaying(0);
  }

  toggle() {
    if (this.rate !== 0) this.pause();
    else void this.play(1);
  }

  seek(t: Time, opts: { scrub?: boolean } = {}) {
    const dur = this.duration();
    t = this.snap(Math.max(0, Math.min(t, Math.max(0, dur))));
    this.setT(t);
    if (this.rate !== 0 && this._audio) {
      this._audio.seek(t);
      this.engine?.play(t, this.rate, this._audio.epochFor());
    } else {
      this.engine?.seek(t);
      if (opts.scrub && settings().scrubAudio) void this.audio.scrub(t);
    }
  }

  /** J/K/L shuttle: each press in the same direction doubles the speed. */
  shuttle(dir: -1 | 0 | 1) {
    if (dir === 0) return this.pause();
    const r = this.rate;
    let next: number;
    if (Math.sign(r) === dir) next = Math.min(Math.abs(r) * 2, 16) * dir;
    else next = dir;
    if (r !== 0) this.pause();
    void this.play(next);
  }

  step(frames: number) {
    if (this.rate !== 0) this.pause();
    this.seek(this.t + frames * this.frameDur());
  }
}

export const transports: Record<ViewerId, Transport> = {
  program: new Transport('program'),
  source: new Transport('source'),
};
export const program = transports.program;
export const source = transports.source;

/** Transport for the viewer that has focus (source or program). */
export function activeTransport(): Transport {
  return transports[editor().activeViewer];
}

store.subscribe((state, ev) => {
  program.syncProject(state, ev.kind === 'replace' ? undefined : ev.patches);
  if (ev.kind === 'replace') {
    program.pause(0);
    source.loadSource(null);
  } else source.refreshSource();
});
