/** App preferences (stored by the main process in settings.json). */
import { create } from 'zustand';

export interface Settings {
  autosave: boolean;
  autosaveDelaySec: number;
  /** What Veyra shows when it starts: the start screen, or the last project. */
  openAtStart: 'home' | 'last';
  lastProjectPath: string | null;
  scrubAudio: boolean;
  previewQuality: 'auto' | 'full' | 'half' | 'quarter';
  useProxies: boolean;
  autoOptimize: boolean;
  keymapPreset: 'veyra' | 'premiere' | 'resolve' | 'fcp';
  customKeys: Record<string, string[]>;
  uiScale: number;
  timecodeDisplay: 'timecode' | 'frames' | 'seconds';
  defaultStillSec: number;
  defaultTransitionFrames: number;
  updateChannel: 'stable' | 'beta';
  checkUpdates: boolean;
  deviceName: string;
  syncFolder: string | null;
  lanEnabled: boolean;
  exportFolder: string | null;
  confirmDelete: boolean;
  layoutSizes: Record<string, number[]>;
  /** Processor for AI models: the GPU through WebGPU when available, or the CPU. */
  aiDevice: 'auto' | 'gpu' | 'cpu';
  /** Minutes of AI inactivity before loaded models are freed (0 keeps them loaded). */
  aiUnloadMin: number;
  transcribeModel: 'whisper-base' | 'whisper-small' | 'whisper-turbo';
  /** Spoken language for transcription, or 'auto' to detect it. */
  transcribeLanguage: string;
}

export const DEFAULT_SETTINGS: Settings = {
  autosave: true,
  autosaveDelaySec: 30,
  openAtStart: 'home',
  lastProjectPath: null,
  scrubAudio: true,
  previewQuality: 'auto',
  useProxies: true,
  autoOptimize: true,
  keymapPreset: 'veyra',
  customKeys: {},
  uiScale: 1,
  timecodeDisplay: 'timecode',
  defaultStillSec: 5,
  defaultTransitionFrames: 24,
  updateChannel: 'stable',
  checkUpdates: true,
  deviceName: '',
  syncFolder: null,
  lanEnabled: false,
  exportFolder: null,
  confirmDelete: true,
  layoutSizes: {},
  aiDevice: 'auto',
  aiUnloadMin: 3,
  transcribeModel: 'whisper-base',
  transcribeLanguage: 'auto',
};

interface SettingsState extends Settings {
  loaded: boolean;
}

export const useSettings = create<SettingsState>()(() => ({ ...DEFAULT_SETTINGS, loaded: false }));
export const settings = () => useSettings.getState();

export async function loadSettings() {
  const raw = await window.veyra.settings.get().catch(() => ({}));
  useSettings.setState({ ...DEFAULT_SETTINGS, ...(raw as Partial<Settings>), loaded: true });
}

let pending: Partial<Settings> = {};
let timer: ReturnType<typeof setTimeout> | null = null;
/** Update preferences; persisted (debounced) to disk. */
export function setSettings(patch: Partial<Settings>) {
  useSettings.setState(patch);
  pending = { ...pending, ...patch };
  if (timer) clearTimeout(timer);
  timer = setTimeout(flushSettings, 300);
}
export async function flushSettings() {
  if (timer) clearTimeout(timer);
  timer = null;
  const p = pending;
  pending = {};
  if (Object.keys(p).length) await window.veyra.settings.set(p as Record<string, unknown>).catch(() => {});
}
