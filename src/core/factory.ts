import { uid } from './ids';
import { FLICKS, secondsToTime, type Rational, type Time } from './time';
import {
  SCHEMA_VERSION,
  type AudioProps,
  type Bin,
  type Clip,
  type ColorGrade,
  type GradeNode,
  type MediaItem,
  type Param,
  type Project,
  type RasterRef,
  type Sequence,
  type SequenceSettings,
  type TextStyle,
  type Track,
  type Transform,
  type VideoProps,
} from './model';

export const p = <T = number>(value: T): Param<T> => ({ value });

export function defaultSequenceSettings(over: Partial<SequenceSettings> = {}): SequenceSettings {
  return {
    width: 1920,
    height: 1080,
    frameRate: { num: 30, den: 1 },
    sampleRate: 48000,
    audioChannels: 2,
    pixelAspect: 1,
    colorSpace: 'rec709',
    background: '#000000',
    ...over,
  };
}

export function createTrack(kind: 'video' | 'audio', index: number): Track {
  return {
    id: uid('trk'),
    kind,
    name: `${kind === 'video' ? 'V' : 'A'}${index + 1}`,
    locked: false,
    muted: false,
    solo: false,
    syncLock: true,
    targeted: index === 0,
    height: kind === 'video' ? 52 : 44,
    volume: 0,
    pan: 0,
    effects: [],
    color: 'none',
  };
}

export function createSequence(name: string, binId: string, settings: Partial<SequenceSettings> = {}, tracks = { video: 3, audio: 3 }): Sequence {
  return {
    id: uid('seq'),
    name,
    binId,
    settings: defaultSequenceSettings(settings),
    videoTracks: Array.from({ length: tracks.video }, (_, i) => createTrack('video', i)),
    audioTracks: Array.from({ length: tracks.audio }, (_, i) => createTrack('audio', i)),
    clips: {},
    transitions: {},
    markers: [],
    inPoint: null,
    outPoint: null,
    master: { volume: 0, effects: [], loudnessTarget: -14 },
    createdAt: Date.now(),
    timecodeStart: 0,
    label: 'none',
  };
}

export function createBin(name: string, parentId: string | null): Bin {
  return { id: uid('bin'), name, parentId, expanded: true, color: 'none' };
}

export function createProject(name = 'Untitled Project', seqSettings: Partial<SequenceSettings> = {}): Project {
  const root = createBin('Project', null);
  const seq = createSequence('Sequence 1', root.id, seqSettings);
  const now = Date.now();
  return {
    schema: SCHEMA_VERSION,
    id: crypto.randomUUID(),
    name,
    createdAt: now,
    modifiedAt: now,
    lastWriter: null,
    settings: {
      sequence: defaultSequenceSettings(seqSettings),
      stillDuration: 5 * FLICKS,
      transitionDuration: secondsToTime(1),
      mediaSearchPaths: [],
      useProxies: true,
    },
    rootBinId: root.id,
    bins: { [root.id]: root },
    media: {},
    sequences: { [seq.id]: seq },
    activeSequenceId: seq.id,
    view: {},
  };
}

export function defaultTransform(): Transform {
  return {
    x: p(0),
    y: p(0),
    scale: p(100),
    scaleX: p(100),
    scaleY: p(100),
    rotation: p(0),
    anchorX: p(0),
    anchorY: p(0),
    cropLeft: p(0),
    cropRight: p(0),
    cropTop: p(0),
    cropBottom: p(0),
    flipH: false,
    flipV: false,
  };
}

export function defaultGradeNode(label = 'Node 1'): GradeNode {
  const zero = { r: 0, g: 0, b: 0, y: 0 };
  return {
    id: uid('node'),
    label,
    enabled: true,
    exposure: 0,
    contrast: 0,
    pivot: 0.435,
    saturation: 100,
    vibrance: 0,
    temperature: 0,
    tint: 0,
    highlights: 0,
    shadows: 0,
    whites: 0,
    blacks: 0,
    lift: { ...zero },
    gamma: { ...zero },
    gain: { ...zero },
    offset: { ...zero },
    curves: { master: [], r: [], g: [], b: [] },
    hueVsSat: [],
    hueVsHue: [],
    lumVsSat: [],
    qualifier: { enabled: false, hueCenter: 0, hueWidth: 60, hueSoft: 20, satLow: 0, satHigh: 1, lumLow: 0, lumHigh: 1, soft: 0.1, invert: false },
    window: { enabled: false, shape: 'ellipse', x: 0, y: 0, w: 0.5, h: 0.5, rotation: 0, feather: 0.15, invert: false },
    mix: 1,
  };
}

export function defaultGrade(): ColorGrade {
  return { enabled: true, inputTransform: 'auto', nodes: [] };
}

export function defaultVideoProps(): VideoProps {
  return { transform: defaultTransform(), fit: 'fit', opacity: p(100), blendMode: 'normal', effects: [], grade: defaultGrade() };
}

export function defaultAudioProps(stream = 0): AudioProps {
  return { gain: p(0), pan: p(0), effects: [], stream, channel: -1 };
}

export function defaultTextStyle(text = 'Title'): TextStyle {
  return {
    text,
    font: 'IBM Plex Sans',
    weight: 600,
    italic: false,
    size: 96,
    color: '#ffffff',
    align: 'center',
    lineHeight: 1.15,
    tracking: 0,
    strokeColor: '#000000',
    strokeWidth: 0,
    shadowColor: '#00000080',
    shadowBlur: 0,
    shadowX: 0,
    shadowY: 0,
    background: 'transparent',
    backgroundPadding: 24,
    backgroundRadius: 0,
    animIn: 'none',
    animOut: 'none',
    animDuration: secondsToTime(0.5),
  };
}

function baseClip(trackId: string, start: Time, duration: Time, type: Clip['type'], name: string): Clip {
  return {
    id: uid('clip'),
    trackId,
    type,
    name,
    start,
    duration,
    in: 0,
    speed: 1,
    preservePitch: true,
    enabled: true,
    label: 'none',
    markers: [],
  };
}

export function createMediaClip(media: MediaItem, trackId: string, trackKind: 'video' | 'audio', start: Time, opts: { in?: Time; duration?: Time; stillDuration?: Time; stream?: number } = {}): Clip {
  const isStill = media.kind === 'image';
  const srcIn = opts.in ?? 0;
  const duration = opts.duration ?? (isStill ? (opts.stillDuration ?? 5 * FLICKS) : media.duration - srcIn);
  const c = baseClip(trackId, start, duration, 'media', media.name);
  c.mediaId = media.id;
  c.in = srcIn;
  c.label = media.label;
  if (trackKind === 'video') c.video = defaultVideoProps();
  else c.audio = defaultAudioProps(opts.stream ?? 0);
  return c;
}

export function createColorClip(trackId: string, start: Time, duration: Time, color = '#1e3a5f'): Clip {
  const c = baseClip(trackId, start, duration, 'color', 'Color Matte');
  c.color = color;
  c.video = defaultVideoProps();
  return c;
}

export function createTextClip(trackId: string, start: Time, duration: Time, text = 'Title'): Clip {
  const c = baseClip(trackId, start, duration, 'text', text);
  c.text = defaultTextStyle(text);
  c.video = defaultVideoProps();
  return c;
}

export function createAdjustmentClip(trackId: string, start: Time, duration: Time): Clip {
  const c = baseClip(trackId, start, duration, 'adjustment', 'Adjustment Layer');
  c.video = defaultVideoProps();
  return c;
}

/** A photo layer of pixels (see RasterRef); it starts as a canvas-sized raster placed 1:1. */
export function createRasterClip(trackId: string, start: Time, duration: Time, raster: RasterRef, name = 'Pixel layer'): Clip {
  const c = baseClip(trackId, start, duration, 'raster', name);
  c.raster = raster;
  c.video = defaultVideoProps();
  c.video.fit = 'none';
  return c;
}

export function createNestedClip(seq: Sequence, trackId: string, trackKind: 'video' | 'audio', start: Time, duration: Time): Clip {
  const c = baseClip(trackId, start, duration, 'nested', seq.name);
  c.sequenceId = seq.id;
  if (trackKind === 'video') c.video = defaultVideoProps();
  else c.audio = defaultAudioProps();
  return c;
}

export function rateEq(a: Rational, b: Rational): boolean {
  return a.num * b.den === b.num * a.den;
}
