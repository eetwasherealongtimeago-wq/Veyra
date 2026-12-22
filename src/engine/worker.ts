/// <reference lib="webworker" />
/**
 * Render worker: owns one WebGL2 context drawing directly into a viewer canvas.
 * Playback time is derived from an epoch supplied by the main thread's audio clock,
 * so video follows audio rather than the other way round.
 */
import { applyPatches, enablePatches } from 'immer';
import { loadTitleFonts } from './render/fonts';
import type { Project, Sequence } from '@core/model';
import { FLICKS, frameDuration, timeToFrame, type Time } from '@core/time';
import { sequenceDuration } from '@core/timeline';
import { Renderer } from './render/renderer';
import type { FromWorker, GrabOnly, ScopeKind, ToWorker, ViewState } from './protocol';

enablePatches();

const ctx = self as unknown as DedicatedWorkerGlobalScope;

let renderer: Renderer | null = null;
let project: Project | null = null;
let seqId: string | null = null;
let view: ViewState = { zoom: 0, panX: 0, panY: 0, checker: false, channel: 0, zebra: false, quality: 'auto' };
let playing = false;
let rate = 1;
let t0: Time = 0;
let epoch = 0;
let pausedT: Time = 0;
let dirty = true;
let scopeKinds: ScopeKind[] = [];
let lastScopeAt = 0;
let lastFrameIndex = -1;
let autoScale = 1;
let maskPreview: { clipId: string | null; nodeId: string | null } = { clipId: null, nodeId: null };
let compView: { clipId: string | null; nodeId: string | null } = { clipId: null, nodeId: null };
// stats
let framesShown = 0;
let dropped = 0;
let missedAt: Time[] = [];
let heldAt: Time[] = [];
/** When playback last showed a frame whose every clip had its own picture. */
let lastGoodAt = 0;
let statsAt = performance.now();
let lastRenderMs = 0;

function post(msg: FromWorker, transfer: Transferable[] = []) {
  ctx.postMessage(msg, transfer);
}

const now = () => performance.timeOrigin + performance.now();

function currentSeq(): Sequence | null {
  if (!project) return null;
  const id = seqId ?? project.activeSequenceId;
  return id ? (project.sequences[id] ?? null) : null;
}

function currentTime(): Time {
  if (!playing) return pausedT;
  // The epoch is when the first sound is heard, a little after play is pressed: until then
  // hold the start frame rather than run the clock backwards to frames before it.
  return Math.round(t0 + Math.max(0, now() - epoch) * rate * (FLICKS / 1000));
}

function renderScale(seq: Sequence): number {
  if (!renderer) return 1;
  const cw = renderer.canvas.width;
  const ch = renderer.canvas.height;
  const fit = Math.min(cw / seq.settings.width, ch / seq.settings.height);
  const displayScale = view.zoom ? view.zoom : fit;
  let s = Math.min(1, displayScale * 1.0);
  const q = view.quality;
  if (q === 'half') s = Math.min(s, 0.5);
  else if (q === 'quarter') s = Math.min(s, 0.25);
  else if (q === 'auto' && playing) s = Math.min(s, autoScale);
  if (q === 'full') s = Math.max(s, Math.min(1, displayScale));
  return Math.max(0.1, s);
}

function frame() {
  if (!renderer || !project) return;
  const seq = currentSeq();
  if (!seq) {
    renderer.clearCanvas();
    return;
  }
  let t = currentTime();
  const dur = sequenceDuration(seq);
  if (playing && (t >= dur || t < 0)) {
    t = Math.max(0, Math.min(t, dur));
  }
  const fi = timeToFrame(t, seq.settings.frameRate);
  if (!dirty && fi === lastFrameIndex) return;
  if (playing && lastFrameIndex >= 0 && fi > lastFrameIndex + 1) dropped += fi - lastFrameIndex - 1;
  lastFrameIndex = fi;
  dirty = false;
  // render at the frame boundary so stills are frame-accurate
  const tf = Math.round(fi * frameDuration(seq.settings.frameRate));
  const start = performance.now();
  renderer.playing = playing;
  renderer.stats = { missingFrames: 0, wrongFrames: 0, layers: 0 };
  const scale = renderScale(seq);
  // The Composite page shows a node's own image while one is picked and its clip is under the playhead.
  const viewClip = compView.clipId ? seq.clips[compView.clipId] : undefined;
  const viewComp = viewClip?.video?.comp;
  const nodeView = !!(viewClip && viewComp?.enabled && compView.nodeId && viewComp.nodes[compView.nodeId] && viewClip.start <= tf && tf < viewClip.start + viewClip.duration);
  let tgt = nodeView ? renderer.evalComp(seq, viewClip!, viewComp!, compView.nodeId!, tf, scale) : renderer.renderSequence(seq, tf, scale);
  if (!nodeView && maskPreview.clipId && maskPreview.nodeId) {
    const clip = seq.clips[maskPreview.clipId];
    const node = clip?.video?.grade.nodes.find((n) => n.id === maskPreview.nodeId);
    if (clip && node && clip.start <= tf && tf < clip.start + clip.duration) {
      const m = renderer.gradeNode(tgt, renderer.nodeAt(clip, node, tf), true);
      renderer.releaseTarget(tgt);
      tgt = m;
    }
  }
  // While playing, a frame where a clip has no picture yet, or one from elsewhere in it (its
  // decoder is still seeking after a stall or a jump), would flash black or a wrong image: keep
  // showing the last good frame instead, for up to 0.3 s, and draw again when frames arrive.
  const wrong = playing && renderer.stats.wrongFrames > 0;
  if (wrong && performance.now() - lastGoodAt < 300) {
    if (heldAt[heldAt.length - 1] !== tf) heldAt = [...heldAt.slice(-119), tf];
    renderer.releaseTarget(tgt);
    lastRenderMs = performance.now() - start;
    dirty = true;
    return;
  }
  if (!wrong) lastGoodAt = performance.now();
  else if (missedAt[missedAt.length - 1] !== tf) missedAt = [...missedAt.slice(-119), tf];
  const rect = renderer.present(tgt, nodeView ? { ...view, checker: true } : view, seq.settings.width, seq.settings.height);
  post({ type: 'frameRect', rect });
  if (scopeKinds.length && (!playing || performance.now() - lastScopeAt > 90)) {
    lastScopeAt = performance.now();
    for (const kind of scopeKinds) {
      const data = renderer.scope(tgt, kind);
      const w = kind === 'vectorscope' ? 256 : 512;
      const h = kind === 'vectorscope' ? 256 : 256;
      post({ type: 'scope', kind, width: w, height: h, data }, [data.buffer]);
    }
  }
  renderer.releaseTarget(tgt);
  lastRenderMs = performance.now() - start;
  framesShown++;
  if (renderer.stats.missingFrames > 0 && playing) dirty = true; // redraw when frames arrive
  // adaptive preview: if rendering takes longer than ~70 % of a frame, drop resolution
  if (playing && view.quality === 'auto') {
    const budget = 1000 / (seq.settings.frameRate.num / seq.settings.frameRate.den);
    if (lastRenderMs > budget * 0.7 && autoScale > 0.25) autoScale = Math.max(0.25, autoScale * 0.75);
    else if (lastRenderMs < budget * 0.3 && autoScale < 1) autoScale = Math.min(1, autoScale * 1.1);
  }
}

function loop() {
  try {
    frame();
  } catch (err) {
    post({ type: 'error', message: (err as Error).message ?? String(err) });
    console.error(err);
  }
  const n = performance.now();
  if (n - statsAt > 500) {
    const fps = (framesShown * 1000) / (n - statsAt);
    post({
      type: 'stats',
      stats: { t: currentTime(), fps, dropped, renderMs: lastRenderMs, scale: currentSeq() ? renderScale(currentSeq()!) : 1, layers: renderer?.stats.layers ?? 0, playing, missedAt, heldAt },
    });
    framesShown = 0;
    statsAt = n;
    renderer?.gc(playing ? 3000 : 10000);
  }
  schedule();
}

let scheduled = false;
function schedule() {
  if (scheduled) return;
  scheduled = true;
  const raf = (ctx as unknown as { requestAnimationFrame?: (cb: () => void) => number }).requestAnimationFrame;
  const cb = () => {
    scheduled = false;
    if (playing || dirty) loop();
    else idleWait();
  };
  if (raf) raf.call(ctx, cb);
  else setTimeout(cb, 8);
}

let idleTimer: ReturnType<typeof setTimeout> | null = null;
function idleWait() {
  // When paused and clean, sleep until something invalidates.
  if (idleTimer) return;
  idleTimer = setTimeout(() => {
    idleTimer = null;
    schedule();
  }, 250);
}

function invalidate() {
  dirty = true;
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  schedule();
}

/** A copy of a sequence holding only some clips, over transparency (see GrabOnly). */
function onlyClips(seq: Sequence, only: GrabOnly): Sequence {
  const keep = new Set(only.clips);
  const clips: Sequence['clips'] = {};
  for (const id of keep) {
    const c = seq.clips[id];
    if (!c) continue;
    clips[id] = only.neutral && c.video ? { ...c, video: { ...c.video, opacity: { value: 100 }, blendMode: 'normal', mask: only.keepMasks ? c.video.mask : undefined } } : c;
  }
  const tracks = new Set(Object.values(clips).map((c) => c.trackId));
  return {
    ...seq,
    settings: { ...seq.settings, background: '#00000000' },
    videoTracks: seq.videoTracks.filter((t) => tracks.has(t.id)).map((t) => ({ ...t, muted: false })),
    audioTracks: [],
    clips,
    transitions: {},
  };
}

async function grab(id: number, t: Time, width: number, sequenceId?: string, only?: GrabOnly) {
  if (!renderer || !project) return post({ type: 'grab', id, bitmap: null, error: 'not ready' });
  const base = sequenceId ? project.sequences[sequenceId] : currentSeq();
  if (!base) return post({ type: 'grab', id, bitmap: null, error: 'no sequence' });
  const seq = only ? onlyClips(base, only) : base;
  try {
    const wasPlaying = renderer.playing;
    renderer.playing = true;
    await renderer.prepare(seq, t, 8000);
    renderer.playing = wasPlaying;
    const scale = Math.min(1, width / seq.settings.width);
    const tgt = renderer.renderSequence(seq, t, scale);
    const px = renderer.readPixels(tgt);
    const w = tgt.width;
    const h = tgt.height;
    renderer.releaseTarget(tgt);
    // GL rows are bottom-up relative to our top-down convention? Our targets store top row at y=0 → readPixels returns row 0 first = top.
    const img = new ImageData(new Uint8ClampedArray(px.buffer as ArrayBuffer), w, h);
    const bitmap = await createImageBitmap(img);
    post({ type: 'grab', id, bitmap }, [bitmap]);
  } catch (err) {
    post({ type: 'grab', id, bitmap: null, error: (err as Error).message });
  }
  invalidate();
}

ctx.onmessage = (e: MessageEvent<ToWorker>) => {
  const msg = e.data;
  try {
    switch (msg.type) {
      case 'init': {
        renderer = new Renderer(msg.canvas);
        renderer.onInvalidate = invalidate;
        void loadTitleFonts().then(invalidate);
        renderer.onOffline = (mediaId) => post({ type: 'offline', mediaId });
        msg.canvas.addEventListener?.('contextlost', (ev: Event) => {
          ev.preventDefault();
          post({ type: 'error', message: 'GPU context lost; recovering…' });
        });
        const dbg = renderer.gl.getExtension('WEBGL_debug_renderer_info');
        post({ type: 'ready', renderer: String(renderer.gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : renderer.gl.RENDERER)) });
        invalidate();
        break;
      }
      case 'project':
        project = msg.project;
        if (renderer) renderer.project = project;
        invalidate();
        break;
      case 'patches':
        if (project) {
          project = applyPatches(project, msg.patches);
          if (renderer) renderer.project = project;
          invalidate();
        }
        break;
      case 'sequence':
        seqId = msg.id;
        invalidate();
        break;
      case 'resize':
        if (renderer && msg.width > 0 && msg.height > 0) {
          renderer.canvas.width = Math.round(msg.width);
          renderer.canvas.height = Math.round(msg.height);
        }
        invalidate();
        break;
      case 'view':
        view = { ...view, ...msg.view };
        invalidate();
        break;
      case 'seek':
        playing = false;
        pausedT = msg.t;
        invalidate();
        break;
      case 'play':
        playing = true;
        rate = msg.rate;
        t0 = msg.t;
        epoch = msg.epoch;
        lastFrameIndex = -1;
        dropped = 0;
        missedAt = [];
        heldAt = [];
        lastGoodAt = performance.now();
        autoScale = 1;
        invalidate();
        break;
      case 'pause':
        playing = false;
        pausedT = msg.t;
        invalidate();
        break;
      case 'scopes':
        scopeKinds = msg.kinds;
        invalidate();
        break;
      case 'proxies':
        if (renderer) renderer.preferProxies = msg.prefer;
        renderer?.resetMedia();
        invalidate();
        break;
      case 'resetMedia':
        renderer?.resetMedia(msg.path);
        invalidate();
        break;
      case 'grab':
        void grab(msg.id, msg.t, msg.width, msg.sequenceId, msg.only);
        break;
      case 'raster':
        renderer?.setRaster(msg.id, msg.width, msg.height, msg.bitmap);
        msg.bitmap?.close();
        invalidate();
        break;
      case 'rasterPatch':
        renderer?.patchRaster(msg.id, msg.x, msg.y, msg.bitmap);
        msg.bitmap.close();
        invalidate();
        break;
      case 'rasterDrop':
        renderer?.dropRaster(msg.id);
        invalidate();
        break;
      case 'maskPreview':
        maskPreview = { clipId: msg.clipId, nodeId: msg.nodeId };
        invalidate();
        break;
      case 'compView':
        compView = { clipId: msg.clipId, nodeId: msg.nodeId };
        invalidate();
        break;
    }
  } catch (err) {
    post({ type: 'error', message: (err as Error).message ?? String(err) });
  }
};
