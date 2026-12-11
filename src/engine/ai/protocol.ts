/** Messages between the renderer and the AI worker. Images are RGBA, masks one byte per pixel (255 = selected). */
import type { AiModelId } from '@shared/ai';

export interface Img {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface Mask {
  data: Uint8Array;
  width: number;
  height: number;
}

export interface Word {
  text: string;
  start: number;
  end: number;
}

export type AiTask =
  | { task: 'segment'; model: 'modnet' | 'birefnet-lite'; image: Img }
  | { task: 'samEmbed'; key: string; image: Img }
  | { task: 'samMask'; key: string; points: { x: number; y: number; positive: boolean }[]; box?: [number, number, number, number] }
  | { task: 'inpaint'; model: 'migan' | 'lama'; image: Img; mask: Mask }
  /** scale 1 restores detail at the same size (noise and compression clean-up). */
  | { task: 'upscale'; image: Img; scale: 1 | 2 | 4 }
  | { task: 'depth'; image: Img }
  | { task: 'transcribe'; model: 'whisper-base' | 'whisper-small' | 'whisper-turbo'; audio: Float32Array; language?: string }
  /** Subject masks for frames first..first+count of a video file (frame numbers at fps), as a mask file. */
  | { task: 'matteVideo'; model: 'modnet' | 'birefnet-lite'; path: string; fps: number; first: number; count: number; maxSide: number }
  /** Where the subject is at each time (seconds) of a video file, as seen upright. */
  | { task: 'subjectBoxes'; model: 'modnet' | 'birefnet-lite'; path: string; times: number[]; maxSide: number };

export interface AiResults {
  segment: Mask;
  samEmbed: { ok: true };
  samMask: Mask & { score: number };
  inpaint: Img;
  upscale: Img;
  depth: Mask;
  transcribe: { words: Word[]; text: string };
  matteVideo: { file: Uint8Array; width: number; height: number };
  subjectBoxes: { boxes: (import('@core/reframe').SubjectBox | null)[] };
}

export interface AiInit {
  type: 'init';
  /** veyra-media:// URL of the models folder, ending in '/'. */
  modelsUrl: string;
  runtimeUrl: string;
  device: 'auto' | 'gpu' | 'cpu';
  threads: number;
}

export type ToAiWorker = AiInit | { type: 'run'; id: number; job: AiTask };

export type FromAiWorker =
  | { type: 'ready'; device: 'webgpu' | 'wasm'; adapter?: string }
  | { type: 'progress'; id: number; progress: number; label?: string }
  | { type: 'result'; id: number; result: unknown }
  | { type: 'error'; id: number; message: string };

/** Models each task needs, so the caller can download them first. */
export function modelsFor(job: AiTask): AiModelId[] {
  switch (job.task) {
    case 'segment':
    case 'inpaint':
    case 'transcribe':
    case 'matteVideo':
    case 'subjectBoxes':
      return [job.model];
    case 'samEmbed':
    case 'samMask':
      return ['slimsam'];
    case 'upscale':
      return ['realesrgan-x4'];
    case 'depth':
      return ['depth-small'];
  }
}
