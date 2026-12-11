/**
 * Veyra project data model. Everything here is plain JSON (no classes) so it can be
 * diffed with Immer patches, journaled, synced and stored as text.
 */
import type { Rational, Time } from './time';
import type { Tracker } from './tracking';
export type { Tracker };

export const SCHEMA_VERSION = 1;

export type MediaKind = 'video' | 'audio' | 'image';
export type LabelColor = 'none' | 'red' | 'orange' | 'yellow' | 'green' | 'teal' | 'blue' | 'violet' | 'pink' | 'gray';

/** A value that may be animated by keyframes. Keyframe times are relative to the clip start. */
export interface Param<T = number> {
  value: T;
  keys?: Keyframe<T>[];
}

export type Interp = 'linear' | 'hold' | 'ease' | 'easeIn' | 'easeOut' | 'smooth';

export interface Keyframe<T = number> {
  t: Time;
  v: T;
  /** Interpolation from this key to the next one. */
  interp: Interp;
}

export interface MediaVideoInfo {
  width: number;
  height: number;
  frameRate: Rational;
  codec: string;
  pixelAspect: number;
  rotation: number;
  hasAlpha: boolean;
  bitDepth: number;
  colorPrimaries?: string;
  colorTransfer?: string;
  colorSpace?: string;
  /** Variable frame rate detected (phone / screen recordings). */
  vfr?: boolean;
}

export interface MediaAudioInfo {
  /** Rate, channels and codec of the main stream (the one placed first). */
  sampleRate: number;
  channels: number;
  codec: string;
  /** Number of audio streams in the file. Clips address them by `ClipAudio.stream`. */
  streams: number;
  /** Per-stream details in file order, when the file has more than one (absent in older projects). */
  tracks?: MediaAudioTrack[];
}

export interface MediaAudioTrack {
  codec: string;
  channels: number;
  /** Marked as the default stream by the container. */
  default?: boolean;
  language?: string;
}

export interface ProxyInfo {
  path: string;
  width: number;
  height: number;
  createdAt: number;
  /** For each audio stream in this file, the source stream it was made from (absent: same order as the source). */
  audioMap?: number[];
}

export interface Marker {
  id: string;
  t: Time;
  duration: Time;
  name: string;
  note: string;
  color: LabelColor;
}

export interface MediaItem {
  id: string;
  name: string;
  binId: string;
  kind: MediaKind;
  /** Last known absolute path. */
  path: string;
  /** Path relative to the project file directory, if any (portable projects). */
  relPath?: string;
  /** Content fingerprint used for relinking (see main/services/files.ts). */
  fingerprint: string;
  size: number;
  mtimeMs: number;
  /** 0 for stills. */
  duration: Time;
  video?: MediaVideoInfo;
  audio?: MediaAudioInfo;
  /** Whether WebCodecs can decode the original directly; otherwise playback uses a proxy/optimized file. */
  decodable: boolean;
  proxy?: ProxyInfo;
  /** Optimized (intra-frame, edit-friendly) version for codecs WebCodecs can't decode. */
  optimized?: ProxyInfo;
  container: string;
  timecodeStart?: string;
  label: LabelColor;
  rating: number;
  tags: string[];
  notes: string;
  inPoint?: Time;
  outPoint?: Time;
  markers: Marker[];
  importedAt: number;
  /** Transcript (speech-to-text) for text-based editing. */
  transcript?: Transcript;
}

export interface TranscriptWord {
  t: Time;
  end: Time;
  text: string;
  speaker?: number;
}

export interface Transcript {
  language: string;
  model: string;
  createdAt: number;
  words: TranscriptWord[];
}

export interface Bin {
  id: string;
  name: string;
  parentId: string | null;
  expanded: boolean;
  color: LabelColor;
}

export type BlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'softLight'
  | 'hardLight'
  | 'darken'
  | 'lighten'
  | 'colorDodge'
  | 'colorBurn'
  | 'difference'
  | 'exclusion'
  | 'add'
  | 'subtract'
  | 'hue'
  | 'saturation'
  | 'color'
  | 'luminosity';

export interface Transform {
  /** Position in sequence pixels relative to frame centre. */
  x: Param;
  y: Param;
  /** Uniform scale percentage (100 = fit as imported). */
  scale: Param;
  scaleX: Param;
  scaleY: Param;
  rotation: Param;
  anchorX: Param;
  anchorY: Param;
  cropLeft: Param;
  cropRight: Param;
  cropTop: Param;
  cropBottom: Param;
  flipH: boolean;
  flipV: boolean;
}

export type FitMode = 'fit' | 'fill' | 'stretch' | 'none';

export interface Effect {
  id: string;
  type: string;
  enabled: boolean;
  params: Record<string, Param<number | string | boolean | number[]>>;
}

export interface RGBY {
  r: number;
  g: number;
  b: number;
  /** master/luma component */
  y: number;
}

export type CurvePoint = [number, number];

export interface Qualifier {
  enabled: boolean;
  hueCenter: number;
  hueWidth: number;
  hueSoft: number;
  satLow: number;
  satHigh: number;
  lumLow: number;
  lumHigh: number;
  soft: number;
  invert: boolean;
}

export interface GradeWindow {
  enabled: boolean;
  shape: 'ellipse' | 'rect';
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  feather: number;
  invert: boolean;
  /** Follows one of the clip's trackers: the window is where it was drawn at source frame `from`. */
  follow?: { tracker: string; from: number; scale: boolean; rotation: boolean };
}

export interface GradeNode {
  id: string;
  label: string;
  enabled: boolean;
  exposure: number;
  contrast: number;
  pivot: number;
  saturation: number;
  vibrance: number;
  temperature: number;
  tint: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  lift: RGBY;
  gamma: RGBY;
  gain: RGBY;
  offset: RGBY;
  curves: { master: CurvePoint[]; r: CurvePoint[]; g: CurvePoint[]; b: CurvePoint[] };
  hueVsSat: CurvePoint[];
  hueVsHue: CurvePoint[];
  lumVsSat: CurvePoint[];
  qualifier: Qualifier;
  window: GradeWindow;
  lut?: { path: string; name: string; intensity: number };
  /** Node opacity / mix with input. */
  mix: number;
}

export interface ColorGrade {
  enabled: boolean;
  /** Input transform: how source pixels are interpreted (e.g. a log profile). */
  inputTransform: string;
  nodes: GradeNode[];
}

/**
 * Pixels stored with a photo document: a painted layer or a mask. `rev` changes with every edit
 * and names the stored PNG, so undo, crash recovery and version history can find any state.
 */
export interface RasterRef {
  id: string;
  rev: string;
  width: number;
  height: number;
}

/** A layer mask in canvas space: white shows the layer, black hides it. */
export interface LayerMask {
  raster: RasterRef;
  enabled: boolean;
  invert: boolean;
  /** 0 to 1: how much of the mask applies (1 = fully). */
  density: number;
  /** Softens the mask edge, in canvas pixels. */
  feather: number;
  /**
   * The mask raster sits centred on the canvas at its own size, moved by x, y canvas pixels
   * (cropping the canvas moves it). Outside the raster the layer shows.
   */
  x?: number;
  y?: number;
}

export interface VideoProps {
  transform: Transform;
  fit: FitMode;
  opacity: Param;
  blendMode: BlendMode;
  effects: Effect[];
  grade: ColorGrade;
  /** Photo layers: a mask painted or made from a selection. */
  mask?: LayerMask;
  /** Regions followed through the clip (video clips). */
  trackers?: Tracker[];
  /** A node composition that makes this clip's picture (Composite page). */
  comp?: Comp;
}

export type CompNodeType = 'clip' | 'media' | 'solid' | 'text' | 'transform' | 'merge' | 'shape' | 'matte' | 'effect' | 'output';

/** One node of a composition. Parameters are stored like effect parameters (see core/comp.ts). */
export interface CompNode {
  id: string;
  type: CompNodeType;
  /** The effect an `effect` node applies. */
  effect?: string;
  name: string;
  /** Position in the node graph, in graph pixels. */
  x: number;
  y: number;
  enabled: boolean;
  /** Input port to the node feeding it. */
  inputs: Record<string, string | null>;
  params: Record<string, Param<number | string | boolean | number[]>>;
}

/**
 * A clip's composition: nodes evaluated at the sequence's size, from its output node back. The
 * result replaces the clip's own picture, before the clip's grade, effects and transform.
 */
export interface Comp {
  enabled: boolean;
  nodes: Record<string, CompNode>;
}

export interface AudioProps {
  /** Clip gain in dB (animatable). */
  gain: Param;
  pan: Param;
  effects: Effect[];
  /** Index of the audio stream in the source file. */
  stream: number;
  /** -1 = mix all channels; otherwise use a single source channel (dual-mono split). */
  channel: number;
  /** Automatic ducking under speech, in dB added to the gain (keyframed; absent when not ducked). */
  duck?: Param;
}

export interface TextStyle {
  text: string;
  font: string;
  weight: number;
  italic: boolean;
  size: number;
  color: string;
  align: 'left' | 'center' | 'right';
  lineHeight: number;
  tracking: number;
  strokeColor: string;
  strokeWidth: number;
  shadowColor: string;
  shadowBlur: number;
  shadowX: number;
  shadowY: number;
  background: string;
  backgroundPadding: number;
  backgroundRadius: number;
  /** Animated reveal preset (in/out). */
  animIn: 'none' | 'fade' | 'rise' | 'typewriter' | 'pop';
  animOut: 'none' | 'fade' | 'fall' | 'pop';
  animDuration: Time;
}

export type ClipType = 'media' | 'color' | 'text' | 'adjustment' | 'nested' | 'raster';

export interface Clip {
  id: string;
  trackId: string;
  type: ClipType;
  name: string;
  /** Position on the sequence. */
  start: Time;
  /** Length on the sequence. */
  duration: Time;
  /** Source in point (media time). */
  in: Time;
  /** Playback rate; 1 = 100 %. Negative plays reverse. */
  speed: number;
  /** Keep audio pitch when retimed. */
  preservePitch: boolean;
  enabled: boolean;
  label: LabelColor;
  /** Clips that share a linkId are selected/moved/trimmed together (A/V sync). */
  linkId?: string;
  mediaId?: string;
  sequenceId?: string;
  /** Solid color for 'color' clips. */
  color?: string;
  text?: TextStyle;
  /** Pixels of a 'raster' clip (a photo layer you paint on). */
  raster?: RasterRef;
  video?: VideoProps;
  audio?: AudioProps;
  markers: Marker[];
  /** Freeze frame at this source time (null = normal playback). */
  freezeAt?: Time | null;
}

export type TransitionKind =
  | 'dissolve'
  | 'dipBlack'
  | 'dipWhite'
  | 'wipeLeft'
  | 'wipeRight'
  | 'wipeUp'
  | 'wipeDown'
  | 'slideLeft'
  | 'slideRight'
  | 'push'
  | 'zoom'
  | 'blur'
  | 'crossfade'
  | 'iris';

/**
 * A transition sits on an edit point of a track. It blends the clip ending at `at`
 * (fromClipId) into the clip starting at `at` (toClipId). Either side may be absent
 * (fade from/to transparent/silence).
 */
export interface Transition {
  id: string;
  trackId: string;
  kind: TransitionKind;
  at: Time;
  duration: Time;
  /** Where the transition sits on the cut: 0 = starts at the cut, 0.5 = centred, 1 = ends at the cut. */
  align: number;
  fromClipId: string | null;
  toClipId: string | null;
  easing: Interp;
}

export interface Track {
  id: string;
  kind: 'video' | 'audio';
  name: string;
  locked: boolean;
  /** video: hidden; audio: muted */
  muted: boolean;
  solo: boolean;
  syncLock: boolean;
  /** Track targeting for insert/overwrite edits. */
  targeted: boolean;
  height: number;
  /** Track fader in dB and pan (-1..1) for audio tracks. */
  volume: number;
  pan: number;
  effects: Effect[];
  color: LabelColor;
}

export interface SequenceSettings {
  width: number;
  height: number;
  frameRate: Rational;
  sampleRate: number;
  audioChannels: number;
  pixelAspect: number;
  /** Working color space for the timeline. */
  colorSpace: 'rec709' | 'rec2020-pq' | 'rec2020-hlg' | 'srgb' | 'p3';
  background: string;
}

export interface Sequence {
  id: string;
  name: string;
  binId: string;
  settings: SequenceSettings;
  /** Ordered bottom→top for video (V1 first) and top→bottom for audio (A1 first). */
  videoTracks: Track[];
  audioTracks: Track[];
  clips: Record<string, Clip>;
  transitions: Record<string, Transition>;
  markers: Marker[];
  inPoint: Time | null;
  outPoint: Time | null;
  /** Master bus */
  master: { volume: number; effects: Effect[]; loudnessTarget: number };
  createdAt: number;
  timecodeStart: Time;
  label: LabelColor;
}

export interface ProjectSettings {
  /** Default settings for new sequences. */
  sequence: SequenceSettings;
  /** Default still image duration. */
  stillDuration: Time;
  /** Default transition duration. */
  transitionDuration: Time;
  /** Search roots for media relinking. */
  mediaSearchPaths: string[];
  /** Use proxies for playback when available. */
  useProxies: boolean;
}

export interface Project {
  schema: number;
  id: string;
  name: string;
  createdAt: number;
  modifiedAt: number;
  /** Device/app that last wrote the file (helps diagnose sync conflicts). */
  lastWriter: { app: string; device: string; at: number } | null;
  settings: ProjectSettings;
  rootBinId: string;
  bins: Record<string, Bin>;
  media: Record<string, MediaItem>;
  sequences: Record<string, Sequence>;
  activeSequenceId: string | null;
  /** Free-form per-project UI state persisted with the project but excluded from undo. */
  view: Record<string, unknown>;
  /** 'photo' for an image document (see photo.ts); absent for video projects. */
  mode?: 'video' | 'photo';
  /** A photo opened from a video project, to go back to it with the edits (photo mode). */
  origin?: PhotoOrigin;
}

/**
 * Where a photo came from in a video project. Going back saves the photo, opens the project and
 * places the photo at `at` on `sequenceId`, or, with `replaceMediaId`, switches the clips that
 * use that image over to the edited photo.
 */
export interface PhotoOrigin {
  /** The video project file. */
  path: string;
  /** Its name, for "Back to …". */
  name: string;
  sequenceId: string;
  at: Time;
  replaceMediaId?: string;
}
