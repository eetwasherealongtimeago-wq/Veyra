/**
 * Photo mode. A photo is a Veyra project with mode 'photo': one sequence is the canvas, and each
 * layer is a video track holding one still clip that starts at 0. Layers are listed top to bottom,
 * which is videoTracks in reverse. Everything a clip can carry (transform, crop, opacity, blend
 * mode, effects, color grade, text, fill) is a layer property, so all of it stays editable.
 */
import { FLICKS, type Time } from './time';
import type { Clip, MediaItem, Project, RasterRef, Sequence, Track } from './model';
import { createAdjustmentClip, createColorClip, createMediaClip, createProject, createRasterClip, createTextClip, createTrack } from './factory';
import { uid } from './ids';
import { current, isDraft } from 'immer';

/** Every layer clip spans this long; the canvas is always shown at time 0. */
export const LAYER_DURATION: Time = 10 * FLICKS;

export const TRANSPARENT = '#00000000';

export interface CanvasPreset {
  label: string;
  width: number;
  height: number;
}

export const CANVAS_PRESETS: CanvasPreset[] = [
  { label: 'Full HD, 1920 × 1080', width: 1920, height: 1080 },
  { label: '4K UHD, 3840 × 2160', width: 3840, height: 2160 },
  { label: 'Square post, 1080 × 1080', width: 1080, height: 1080 },
  { label: 'Portrait post, 1080 × 1350', width: 1080, height: 1350 },
  { label: 'Story, 1080 × 1920', width: 1080, height: 1920 },
  { label: 'A4 at 300 ppi, 2480 × 3508', width: 2480, height: 3508 },
  { label: 'Letter at 300 ppi, 2550 × 3300', width: 2550, height: 3300 },
  { label: '6 × 4 in photo at 300 ppi, 1800 × 1200', width: 1800, height: 1200 },
];

export const MAX_CANVAS = 16384;

export function isPhoto(p: Project): boolean {
  return p.mode === 'photo';
}

/** A new photo document: an empty canvas of the given size and background (a color or TRANSPARENT). */
export function createPhotoProject(name: string, width: number, height: number, background: string): Project {
  const w = Math.round(Math.min(MAX_CANVAS, Math.max(1, width)));
  const h = Math.round(Math.min(MAX_CANVAS, Math.max(1, height)));
  const p = createProject(name, { width: w, height: h, background, frameRate: { num: 25, den: 1 } });
  p.mode = 'photo';
  const seq = canvas(p)!;
  seq.name = 'Canvas';
  seq.videoTracks = [];
  seq.audioTracks = [];
  return p;
}

export function canvas(p: Project): Sequence | null {
  return p.activeSequenceId ? (p.sequences[p.activeSequenceId] ?? null) : null;
}

export interface Layer {
  track: Track;
  clip: Clip | null;
}

/** Layers from top to bottom. */
export function layers(seq: Sequence): Layer[] {
  const byTrack = new Map<string, Clip>();
  for (const c of Object.values(seq.clips)) if (!byTrack.has(c.trackId) || c.start === 0) byTrack.set(c.trackId, c);
  return [...seq.videoTracks].reverse().map((track) => ({ track, clip: byTrack.get(track.id) ?? null }));
}

export function layerOfClip(seq: Sequence, clipId: string): Layer | null {
  const c = seq.clips[clipId];
  const track = c && seq.videoTracks.find((t) => t.id === c.trackId);
  return track ? { track, clip: c } : null;
}

export type NewLayer =
  | { kind: 'image'; media: MediaItem; canvasW: number; canvasH: number }
  | { kind: 'text'; text?: string }
  | { kind: 'fill'; color: string }
  | { kind: 'adjustment' }
  | { kind: 'pixels'; raster: RasterRef; name?: string };

/**
 * Add a layer above `aboveTrackId` (or on top). Returns the new clip's id.
 * Images keep their pixel size on the canvas; one larger than the canvas is scaled down to fit.
 */
export function addLayer(seq: Sequence, spec: NewLayer, aboveTrackId?: string | null): string {
  const track = createTrack('video', seq.videoTracks.length);
  track.syncLock = false;
  let clip: Clip;
  if (spec.kind === 'image') {
    clip = createMediaClip(spec.media, track.id, 'video', 0, { duration: LAYER_DURATION });
    const v = spec.media.video;
    if (v) clip.video!.fit = v.width > spec.canvasW || v.height > spec.canvasH ? 'fit' : 'none';
    track.name = spec.media.name.replace(/\.[^.]+$/, '');
  } else if (spec.kind === 'text') {
    clip = createTextClip(track.id, 0, LAYER_DURATION, spec.text ?? 'Text');
    track.name = clip.text!.text;
  } else if (spec.kind === 'fill') {
    clip = createColorClip(track.id, 0, LAYER_DURATION, spec.color);
    clip.name = 'Color fill';
    track.name = 'Color fill';
  } else if (spec.kind === 'pixels') {
    track.name = spec.name ?? 'Pixel layer';
    clip = createRasterClip(track.id, 0, LAYER_DURATION, spec.raster, track.name);
  } else {
    clip = createAdjustmentClip(track.id, 0, LAYER_DURATION);
    track.name = 'Adjustment';
  }
  clip.name = track.name;
  const at = aboveTrackId ? seq.videoTracks.findIndex((t) => t.id === aboveTrackId) + 1 : seq.videoTracks.length;
  seq.videoTracks.splice(at <= 0 ? seq.videoTracks.length : at, 0, track);
  seq.clips[clip.id] = clip;
  return clip.id;
}

export function removeLayer(seq: Sequence, trackId: string): void {
  for (const c of Object.values(seq.clips)) if (c.trackId === trackId) delete seq.clips[c.id];
  seq.videoTracks = seq.videoTracks.filter((t) => t.id !== trackId);
}

/** Copy a layer directly above itself. Returns the new clip's id. */
export function duplicateLayer(seq: Sequence, trackId: string): string | null {
  const i = seq.videoTracks.findIndex((t) => t.id === trackId);
  if (i < 0) return null;
  const src = layers(seq).find((l) => l.track.id === trackId);
  if (!src?.clip) return null;
  // `current` turns an Immer draft back into plain data; structuredClone can't copy a draft.
  const plain = <T>(x: T): T => structuredClone((isDraft(x) ? current(x as never) : x) as T);
  const track: Track = { ...plain(src.track), id: uid('trk'), name: `${src.track.name} copy` };
  const clip: Clip = { ...plain(src.clip), id: uid('clip'), trackId: track.id, name: track.name, linkId: undefined };
  seq.videoTracks.splice(i + 1, 0, track);
  seq.clips[clip.id] = clip;
  return clip.id;
}

/** Move a layer to position `toIndex` in the top-to-bottom list. */
export function moveLayerTo(seq: Sequence, trackId: string, toIndex: number): void {
  const n = seq.videoTracks.length;
  const from = seq.videoTracks.findIndex((t) => t.id === trackId);
  if (from < 0) return;
  const [t] = seq.videoTracks.splice(from, 1);
  const bottomIndex = Math.max(0, Math.min(n - 1, n - 1 - toIndex));
  seq.videoTracks.splice(bottomIndex, 0, t);
}

/** Move one step up (towards the top) or down. */
export function moveLayer(seq: Sequence, trackId: string, dir: 1 | -1): void {
  const top = layers(seq).findIndex((l) => l.track.id === trackId);
  if (top >= 0) moveLayerTo(seq, trackId, top - dir);
}

export function renameLayer(seq: Sequence, trackId: string, name: string): void {
  const t = seq.videoTracks.find((x) => x.id === trackId);
  if (!t || !name.trim()) return;
  t.name = name.trim();
  for (const c of Object.values(seq.clips)) if (c.trackId === trackId) c.name = t.name;
}

/** Every raster a document uses: the pixels of pixel layers and the masks of any layer. */
export function rasterRefs(seq: Sequence): { ref: RasterRef; clipId: string; role: 'pixels' | 'mask' }[] {
  const out: { ref: RasterRef; clipId: string; role: 'pixels' | 'mask' }[] = [];
  for (const c of Object.values(seq.clips)) {
    if (c.type === 'raster' && c.raster) out.push({ ref: c.raster, clipId: c.id, role: 'pixels' });
    if (c.video?.mask) out.push({ ref: c.video.mask.raster, clipId: c.id, role: 'mask' });
  }
  return out;
}

/** Rasters of every sequence in a project (a photo has one, but stay general). */
export function projectRasters(p: Project): RasterRef[] {
  return Object.values(p.sequences).flatMap((s) => rasterRefs(s).map((r) => r.ref));
}
