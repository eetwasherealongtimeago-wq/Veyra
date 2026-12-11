/**
 * Effect catalogue shared by the UI (Inspector, Effects browser) and the render engine.
 * Adding an effect: describe its parameters here and implement it in engine/render/effects.ts.
 */
import { uid } from './ids';
import type { Effect, Param } from './model';

/** `data` holds analysis results: never shown as a control, never animated. */
export type ParamKind = 'number' | 'angle' | 'percent' | 'color' | 'bool' | 'enum' | 'point' | 'data' | 'text';

export interface ParamSpec {
  key: string;
  label: string;
  kind: ParamKind;
  default: number | string | boolean | number[];
  min?: number;
  max?: number;
  /** Soft range for slider dragging (values outside are still allowed when typed). */
  softMin?: number;
  softMax?: number;
  step?: number;
  unit?: string;
  options?: { value: string; label: string }[];
  animatable?: boolean;
}

export interface EffectSpec {
  type: string;
  name: string;
  category: 'Color' | 'Blur and sharpen' | 'Keying' | 'Stylize' | 'Distort' | 'Transform' | 'Generate' | 'Audio';
  target: 'video' | 'audio';
  description: string;
  params: ParamSpec[];
}

const n = (key: string, label: string, def: number, min: number, max: number, extra: Partial<ParamSpec> = {}): ParamSpec => ({
  key,
  label,
  kind: 'number',
  default: def,
  min,
  max,
  animatable: true,
  ...extra,
});
const color = (key: string, label: string, def: string): ParamSpec => ({ key, label, kind: 'color', default: def, animatable: false });
const bool = (key: string, label: string, def: boolean): ParamSpec => ({ key, label, kind: 'bool', default: def, animatable: false });

export const EFFECTS: EffectSpec[] = [
  // ── Color
  { type: 'brightnessContrast', name: 'Brightness and contrast', category: 'Color', target: 'video', description: 'Simple brightness and contrast.', params: [n('brightness', 'Brightness', 0, -100, 100), n('contrast', 'Contrast', 0, -100, 100)] },
  { type: 'hueSaturation', name: 'Hue and saturation', category: 'Color', target: 'video', description: 'Rotate hue, change saturation and lightness.', params: [n('hue', 'Hue', 0, -180, 180, { unit: '°' }), n('saturation', 'Saturation', 0, -100, 100), n('lightness', 'Lightness', 0, -100, 100)] },
  { type: 'levels', name: 'Levels', category: 'Color', target: 'video', description: 'Input/output black and white points with gamma.', params: [n('inBlack', 'Input black', 0, 0, 1, { step: 0.01 }), n('inWhite', 'Input white', 1, 0, 1, { step: 0.01 }), n('gamma', 'Gamma', 1, 0.1, 5, { step: 0.01 }), n('outBlack', 'Output black', 0, 0, 1, { step: 0.01 }), n('outWhite', 'Output white', 1, 0, 1, { step: 0.01 })] },
  { type: 'colorBalance', name: 'Color balance', category: 'Color', target: 'video', description: 'Shift shadows, midtones and highlights.', params: [n('sr', 'Shadows red', 0, -100, 100), n('sg', 'Shadows green', 0, -100, 100), n('sb', 'Shadows blue', 0, -100, 100), n('mr', 'Midtones red', 0, -100, 100), n('mg', 'Midtones green', 0, -100, 100), n('mb', 'Midtones blue', 0, -100, 100), n('hr', 'Highlights red', 0, -100, 100), n('hg', 'Highlights green', 0, -100, 100), n('hb', 'Highlights blue', 0, -100, 100)] },
  { type: 'blackWhite', name: 'Black and white', category: 'Color', target: 'video', description: 'Monochrome conversion with channel mix.', params: [n('amount', 'Amount', 100, 0, 100), n('red', 'Red', 30, 0, 100), n('green', 'Green', 59, 0, 100), n('blue', 'Blue', 11, 0, 100)] },
  { type: 'tint', name: 'Tint', category: 'Color', target: 'video', description: 'Map shadows and highlights to two colors.', params: [color('black', 'Map black to', '#1a2238'), color('white', 'Map white to', '#ffe8c4'), n('amount', 'Amount', 100, 0, 100)] },
  { type: 'sepia', name: 'Sepia', category: 'Color', target: 'video', description: 'Warm sepia tone.', params: [n('amount', 'Amount', 100, 0, 100)] },
  { type: 'invert', name: 'Invert', category: 'Color', target: 'video', description: 'Invert colors.', params: [n('amount', 'Amount', 100, 0, 100)] },
  { type: 'lut', name: 'LUT', category: 'Color', target: 'video', description: 'Apply a .cube 3D LUT.', params: [{ key: 'file', label: 'LUT file', kind: 'enum', default: '', options: [], animatable: false }, n('intensity', 'Intensity', 100, 0, 100)] },
  // ── Blur & Sharpen
  { type: 'gaussianBlur', name: 'Gaussian blur', category: 'Blur and sharpen', target: 'video', description: 'Smooth blur.', params: [n('radius', 'Radius', 10, 0, 500, { softMax: 100, unit: 'px' }), { key: 'dims', label: 'Dimensions', kind: 'enum', default: 'both', options: [{ value: 'both', label: 'Horizontal and vertical' }, { value: 'h', label: 'Horizontal' }, { value: 'v', label: 'Vertical' }], animatable: false }] },
  { type: 'directionalBlur', name: 'Directional blur', category: 'Blur and sharpen', target: 'video', description: 'Motion blur along an angle.', params: [n('angle', 'Angle', 0, -360, 360, { unit: '°' }), n('length', 'Length', 20, 0, 400, { softMax: 100, unit: 'px' })] },
  { type: 'zoomBlur', name: 'Zoom blur', category: 'Blur and sharpen', target: 'video', description: 'Radial zoom blur from a centre.', params: [n('amount', 'Amount', 20, 0, 100), n('cx', 'Center X', 0, -1, 1, { step: 0.01 }), n('cy', 'Center Y', 0, -1, 1, { step: 0.01 })] },
  { type: 'sharpen', name: 'Sharpen', category: 'Blur and sharpen', target: 'video', description: 'Unsharp mask.', params: [n('amount', 'Amount', 40, 0, 300, { softMax: 150 }), n('radius', 'Radius', 1.5, 0.3, 20, { step: 0.1, unit: 'px' })] },
  { type: 'glow', name: 'Glow', category: 'Stylize', target: 'video', description: 'Bloom around bright areas.', params: [n('threshold', 'Threshold', 0.7, 0, 1, { step: 0.01 }), n('radius', 'Radius', 20, 1, 200, { unit: 'px' }), n('intensity', 'Intensity', 60, 0, 300)] },
  // ── Keying
  { type: 'chromaKey', name: 'Chroma key', category: 'Keying', target: 'video', description: 'Remove a green/blue screen.', params: [color('key', 'Key color', '#00b140'), n('similarity', 'Similarity', 0.12, 0, 0.5, { step: 0.005 }), n('smoothness', 'Smoothness', 0.08, 0, 0.5, { step: 0.005 }), n('spill', 'Spill suppression', 0.6, 0, 1, { step: 0.01 }), bool('showMatte', 'Show matte', false)] },
  {
    type: 'aiMask',
    name: 'Subject mask',
    category: 'Keying',
    target: 'video',
    description: 'Separates people or the main subject from the background with AI, without a green screen. Analyze the clip once; the mask then plays in real time.',
    params: [
      { key: 'model', label: 'Find', kind: 'enum', default: 'modnet', options: [{ value: 'modnet', label: 'People' }, { value: 'birefnet-lite', label: 'Main subject (slower)' }], animatable: false },
      { key: 'output', label: 'Keep', kind: 'enum', default: 'subject', options: [{ value: 'subject', label: 'Subject' }, { value: 'background', label: 'Background' }, { value: 'matte', label: 'Show mask' }], animatable: false },
      n('choke', 'Shrink', 0, -40, 40, { unit: 'px', step: 0.5 }),
      n('feather', 'Feather', 2, 0, 100, { softMax: 30, unit: 'px', step: 0.5 }),
      { key: 'mask', label: 'Analysis', kind: 'enum', default: '', options: [], animatable: false },
    ],
  },
  { type: 'lumaKey', name: 'Luma key', category: 'Keying', target: 'video', description: 'Key by brightness.', params: [n('threshold', 'Threshold', 0.1, 0, 1, { step: 0.01 }), n('softness', 'Softness', 0.05, 0, 0.5, { step: 0.01 }), bool('invert', 'Key out brights', false)] },
  // ── Stylize
  { type: 'vignette', name: 'Vignette', category: 'Stylize', target: 'video', description: 'Darken or lighten the frame edges.', params: [n('amount', 'Amount', 40, -100, 100), n('size', 'Size', 0.55, 0, 1.5, { step: 0.01 }), n('feather', 'Feather', 0.5, 0, 1, { step: 0.01 }), n('roundness', 'Roundness', 1, 0, 1, { step: 0.01 })] },
  { type: 'grain', name: 'Film grain', category: 'Stylize', target: 'video', description: 'Animated film grain.', params: [n('amount', 'Amount', 20, 0, 100), n('size', 'Size', 1.5, 1, 8, { step: 0.1 }), n('color', 'Color', 0.2, 0, 1, { step: 0.01 })] },
  { type: 'posterize', name: 'Posterize', category: 'Stylize', target: 'video', description: 'Reduce color levels.', params: [n('levels', 'Levels', 6, 2, 64, { step: 1 })] },
  { type: 'threshold', name: 'Threshold', category: 'Stylize', target: 'video', description: 'Black/white threshold.', params: [n('level', 'Level', 0.5, 0, 1, { step: 0.01 })] },
  { type: 'pixelate', name: 'Mosaic', category: 'Stylize', target: 'video', description: 'Pixelate the image.', params: [n('size', 'Block size', 20, 1, 400, { softMax: 100, unit: 'px' })] },
  { type: 'dropShadow', name: 'Drop shadow', category: 'Stylize', target: 'video', description: 'Shadow behind layers with transparency.', params: [color('color', 'Color', '#000000'), n('opacity', 'Opacity', 60, 0, 100), n('angle', 'Direction', 135, -360, 360, { unit: '°' }), n('distance', 'Distance', 12, 0, 500, { softMax: 100, unit: 'px' }), n('softness', 'Softness', 12, 0, 200, { unit: 'px' })] },
  { type: 'edgeFeather', name: 'Edge feather', category: 'Stylize', target: 'video', description: 'Soften the edges of the layer.', params: [n('amount', 'Amount', 40, 0, 1000, { softMax: 300, unit: 'px' })] },
  // ── Distort
  { type: 'mirror', name: 'Mirror', category: 'Distort', target: 'video', description: 'Mirror halves of the frame.', params: [bool('horizontal', 'Horizontal', true), bool('vertical', 'Vertical', false)] },
  { type: 'lensDistortion', name: 'Lens distortion', category: 'Distort', target: 'video', description: 'Barrel / pincushion distortion.', params: [n('amount', 'Curvature', 0.2, -1, 1, { step: 0.01 })] },
  // ── Transform
  {
    type: 'stabilize',
    name: 'Stabilize',
    category: 'Transform',
    target: 'video',
    description: 'Takes out camera shake. Analyze the clip once; smoothing and zoom then change in real time.',
    params: [
      { key: 'method', label: 'Camera', kind: 'enum', default: 'smooth', options: [{ value: 'smooth', label: 'Smooth the move' }, { value: 'lock', label: 'Hold still (tripod)' }], animatable: false },
      n('smoothness', 'Smoothing', 50, 0, 100, { unit: '%', animatable: false }),
      bool('rotation', 'Steady rotation', true),
      bool('zoom', 'Steady zoom', true),
      bool('crop', 'Hide edges', true),
      n('extraZoom', 'Extra zoom', 0, 0, 50, { unit: '%', animatable: false }),
      { key: 'motion', label: 'Analysis', kind: 'data', default: [], animatable: false },
    ],
  },
  // ── Audio
  { type: 'eq', name: 'Parametric EQ', category: 'Audio', target: 'audio', description: 'Low shelf, three peaking bands and a high shelf.', params: [n('lowGain', 'Low shelf', 0, -24, 24, { unit: 'dB', step: 0.1 }), n('lowFreq', 'Low freq', 120, 20, 1000, { unit: 'Hz' }), n('mid1Gain', 'Low mid', 0, -24, 24, { unit: 'dB', step: 0.1 }), n('mid1Freq', 'Low mid freq', 400, 60, 4000, { unit: 'Hz' }), n('mid2Gain', 'High mid', 0, -24, 24, { unit: 'dB', step: 0.1 }), n('mid2Freq', 'High mid freq', 2500, 500, 12000, { unit: 'Hz' }), n('highGain', 'High shelf', 0, -24, 24, { unit: 'dB', step: 0.1 }), n('highFreq', 'High freq', 8000, 2000, 20000, { unit: 'Hz' }), n('hpf', 'High-pass', 20, 20, 500, { unit: 'Hz' })] },
  { type: 'compressor', name: 'Compressor', category: 'Audio', target: 'audio', description: 'Dynamic range compressor.', params: [n('threshold', 'Threshold', -18, -60, 0, { unit: 'dB' }), n('ratio', 'Ratio', 3, 1, 20, { step: 0.1 }), n('attack', 'Attack', 10, 0, 1000, { unit: 'ms' }), n('release', 'Release', 150, 10, 2000, { unit: 'ms' }), n('knee', 'Knee', 6, 0, 40, { unit: 'dB' }), n('makeup', 'Makeup', 0, -12, 24, { unit: 'dB', step: 0.1 })] },
  { type: 'limiter', name: 'Limiter', category: 'Audio', target: 'audio', description: 'Brick-wall-style peak limiter.', params: [n('ceiling', 'Ceiling', -1, -24, 0, { unit: 'dB', step: 0.1 }), n('release', 'Release', 80, 10, 1000, { unit: 'ms' })] },
  { type: 'deesser', name: 'De-esser', category: 'Audio', target: 'audio', description: 'Tame harsh sibilance.', params: [n('freq', 'Frequency', 6500, 3000, 12000, { unit: 'Hz' }), n('amount', 'Reduction', 6, 0, 24, { unit: 'dB', step: 0.1 })] },
  { type: 'denoise', name: 'Voice denoise', category: 'Audio', target: 'audio', description: 'Removes background noise such as hum, wind, traffic and room tone from speech (RNNoise).', params: [n('amount', 'Amount', 100, 0, 100, { unit: '%' }), n('gate', 'Speech gate', 0, 0, 95, { unit: '%' })] },
  { type: 'noiseGate', name: 'Noise gate', category: 'Audio', target: 'audio', description: 'Mute signal below a threshold (applied as a downward expander).', params: [n('threshold', 'Threshold', -50, -90, 0, { unit: 'dB' }), n('range', 'Range', 30, 0, 90, { unit: 'dB' })] },
  { type: 'delay', name: 'Delay', category: 'Audio', target: 'audio', description: 'Echo.', params: [n('time', 'Time', 250, 1, 2000, { unit: 'ms' }), n('feedback', 'Feedback', 30, 0, 95, { unit: '%' }), n('mix', 'Mix', 25, 0, 100, { unit: '%' })] },
  { type: 'reverb', name: 'Reverb', category: 'Audio', target: 'audio', description: 'Algorithmic room reverb.', params: [n('size', 'Room size', 1.8, 0.2, 8, { unit: 's', step: 0.1 }), n('mix', 'Mix', 20, 0, 100, { unit: '%' }), n('damping', 'Damping', 4000, 500, 16000, { unit: 'Hz' })] },
];

export const EFFECT_MAP: Record<string, EffectSpec> = Object.fromEntries(EFFECTS.map((e) => [e.type, e]));

export function createEffect(type: string): Effect {
  const spec = EFFECT_MAP[type];
  if (!spec) throw new Error(`Unknown effect ${type}`);
  const params: Record<string, Param<number | string | boolean | number[]>> = {};
  for (const p of spec.params) params[p.key] = { value: Array.isArray(p.default) ? [...p.default] : p.default };
  return { id: uid('fx'), type, enabled: true, params };
}

export const BLEND_MODES: { value: string; label: string; index: number }[] = [
  ['normal', 'Normal'],
  ['multiply', 'Multiply'],
  ['screen', 'Screen'],
  ['overlay', 'Overlay'],
  ['softLight', 'Soft light'],
  ['hardLight', 'Hard light'],
  ['darken', 'Darken'],
  ['lighten', 'Lighten'],
  ['colorDodge', 'Color dodge'],
  ['colorBurn', 'Color burn'],
  ['difference', 'Difference'],
  ['exclusion', 'Exclusion'],
  ['add', 'Add'],
  ['subtract', 'Subtract'],
  ['hue', 'Hue'],
  ['saturation', 'Saturation'],
  ['color', 'Color'],
  ['luminosity', 'Luminosity'],
].map(([value, label], index) => ({ value, label, index }));

export const TRANSITIONS: { kind: string; name: string; index: number }[] = [
  ['dissolve', 'Cross dissolve', 0],
  ['dipBlack', 'Dip to black', 1],
  ['dipWhite', 'Dip to white', 1],
  ['wipeLeft', 'Wipe left', 2],
  ['wipeRight', 'Wipe right', 3],
  ['wipeUp', 'Wipe up', 4],
  ['wipeDown', 'Wipe down', 5],
  ['slideLeft', 'Slide left', 6],
  ['slideRight', 'Slide right', 7],
  ['push', 'Push', 8],
  ['zoom', 'Zoom through', 9],
  ['blur', 'Blur dissolve', 10],
  ['iris', 'Iris round', 11],
  ['crossfade', 'Audio crossfade', 0],
].map(([kind, name, index]) => ({ kind: kind as string, name: name as string, index: index as number }));
