/**
 * IPC contract between the main process and the renderer.
 * The preload script exposes `window.veyra` implementing {@link VeyraAPI}.
 * Keep every payload structured-clone friendly (no class instances, no functions).
 */

import type { AiModelId, AiModelState, AiStatus } from './ai';

export type Platform = 'darwin' | 'win32' | 'linux';

export interface AppInfo {
  version: string;
  platform: Platform;
  arch: string;
  electron: string;
  chrome: string;
  node: string;
  userData: string;
  cacheDir: string;
  documents: string;
  videos: string;
  isPackaged: boolean;
  /** This computer's name; the default name shown to other devices */
  hostname: string;
  /** true when the app was started with --smoke (used by automated tests) */
  smoke: boolean;
}

export interface FileFilter {
  name: string;
  extensions: string[];
}

export interface FileStat {
  path: string;
  size: number;
  mtimeMs: number;
  isFile: boolean;
  isDirectory: boolean;
}

export interface DirEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number;
  mtimeMs: number;
}

export interface ProbeStream {
  index: number;
  type: 'video' | 'audio' | 'subtitle' | 'data';
  codec: string;
  profile?: string;
  width?: number;
  height?: number;
  frameRate?: [number, number];
  pixelFormat?: string;
  colorSpace?: string;
  colorTransfer?: string;
  colorPrimaries?: string;
  bitDepth?: number;
  rotation?: number;
  sampleRate?: number;
  channels?: number;
  channelLayout?: string;
  durationSec?: number;
  bitRate?: number;
  language?: string;
  /** Container marks it as the default stream of its type. */
  isDefault?: boolean;
  /** Variable frame rate detected (r_frame_rate and avg_frame_rate disagree). */
  vfr?: boolean;
}

export interface ProbeResult {
  path: string;
  format: string;
  durationSec: number;
  size: number;
  bitRate?: number;
  startTimeSec?: number;
  creationTime?: string;
  timecode?: string;
  streams: ProbeStream[];
}

export interface JobProgress {
  jobId: string;
  /** 0..1, or -1 when unknown */
  progress: number;
  message?: string;
  done?: boolean;
  error?: string;
  outputPath?: string;
}

export interface SaveResult {
  path: string;
  bytes: number;
  savedAt: number;
  /** sha256 of what is now on disk */
  sha256: string;
  /** Set (and nothing written) when the file changed on disk since it was read, e.g. saved on another device. */
  conflict?: { device: string | null; savedAt: number | null };
}

export interface VersionEntry {
  id: string;
  path: string;
  savedAt: number;
  bytes: number;
  label?: string;
  kind: 'save' | 'autosave' | 'manual' | 'pre-restore' | 'import';
}

export interface RecoveryCandidate {
  projectId: string;
  projectPath: string | null;
  projectName: string;
  journalPath: string;
  baseSnapshotPath: string;
  updatedAt: number;
  entries: number;
}

export interface RecentProject {
  path: string;
  name: string;
  openedAt: number;
  exists: boolean;
}

export interface FfmpegCapabilities {
  available: boolean;
  path: string | null;
  version: string | null;
  encoders: string[];
  hwaccels: string[];
}

export interface ReleaseAsset {
  name: string;
  url: string;
  size: number;
}

export interface ReleaseInfo {
  version: string;
  tag: string;
  name: string;
  notes: string;
  publishedAt: string;
  prerelease: boolean;
  htmlUrl: string;
  asset: ReleaseAsset | null;
  checksumUrl: string | null;
  compatible: boolean;
  incompatibleReason?: string;
}

export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'available'
  | 'up-to-date'
  | 'downloading'
  | 'verifying'
  | 'ready'
  | 'installing'
  | 'error';

export interface UpdateState {
  phase: UpdatePhase;
  current: string;
  latest?: ReleaseInfo;
  releases?: ReleaseInfo[];
  progress?: number;
  error?: string;
  checkedAt?: number;
  canRollback: boolean;
  rollbackVersion?: string;
  /** Result of the last install, reported once after the restart */
  notice?: { kind: 'updated' | 'rolledBack' | 'failed'; version: string; from: string };
}

export interface LanPeer {
  id: string;
  name: string;
  host: string;
  port: number;
  platform: string;
  version: string;
}

export interface LanOffer {
  offerId: string;
  from: string;
  fileName: string;
  bytes: number;
  receivedPath?: string;
}

export type LanEvent =
  | { type: 'peers'; peers: LanPeer[] }
  | { type: 'offer'; offer: LanOffer }
  | { type: 'offerClosed'; offerId: string; reason: string }
  | { type: 'received'; offer: LanOffer }
  | { type: 'progress'; offerId: string; progress: number };

export interface GitHubAccount {
  login: string;
  name: string | null;
  avatarUrl: string | null;
}

export interface DeviceCodeInfo {
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export type MenuCommand = string;

/** Native menu description sent by the renderer (single source of truth for commands). */
export interface MenuItemSpec {
  label?: string;
  command?: string;
  accelerator?: string;
  type?: 'separator' | 'normal' | 'checkbox' | 'submenu';
  checked?: boolean;
  enabled?: boolean;
  role?: string;
  submenu?: MenuItemSpec[];
}

export interface VeyraAPI {
  app: {
    info(): Promise<AppInfo>;
    openExternal(url: string): Promise<void>;
    showItemInFolder(path: string): Promise<void>;
    relaunch(): Promise<void>;
    quit(): Promise<void>;
    /** Where this installed copy is, or why it can't remove itself (e.g. running from source). */
    uninstallTarget(): Promise<{ ok: true; path: string } | { ok: false; reason: string }>;
    /** Remove Veyra (and with purge, its settings, caches and version history), then exit. */
    uninstall(purge: boolean): Promise<void>;
    setTitle(title: string): void;
    setDocumentEdited(edited: boolean): void;
    onMenuCommand(cb: (cmd: MenuCommand) => void): () => void;
    onBeforeQuit(cb: () => void): () => void;
    confirmQuit(): void;
    log(level: 'info' | 'warn' | 'error', message: string): void;
    reportReady(): void;
    setMenu(menu: MenuItemSpec[]): void;
    nativeEdit(action: 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll' | 'delete'): void;
    onOpenFile(cb: (path: string) => void): () => void;
  };
  window: {
    minimize(): void;
    toggleMaximize(): void;
    close(): void;
    toggleFullscreen(): void;
    isMaximized(): Promise<boolean>;
  };
  dialog: {
    openFiles(opts: { title?: string; filters?: FileFilter[]; multi?: boolean; directory?: boolean; defaultPath?: string }): Promise<string[]>;
    saveFile(opts: { title?: string; defaultPath?: string; filters?: FileFilter[] }): Promise<string | null>;
    message(opts: { type?: 'info' | 'warning' | 'error' | 'question'; message: string; detail?: string; buttons?: string[]; defaultId?: number; cancelId?: number }): Promise<number>;
  };
  fs: {
    stat(path: string): Promise<FileStat | null>;
    readText(path: string): Promise<string>;
    writeText(path: string, text: string): Promise<void>;
    readBinary(path: string): Promise<Uint8Array>;
    writeBinary(path: string, data: Uint8Array): Promise<void>;
    list(dir: string): Promise<DirEntry[]>;
    mkdir(path: string): Promise<void>;
    remove(path: string): Promise<void>;
    fingerprint(path: string): Promise<string>;
    /** Streaming writer (used by export). */
    openWrite(path: string): Promise<number>;
    write(handle: number, data: Uint8Array, position: number): Promise<void>;
    closeWrite(handle: number): Promise<void>;
    /** Move a file, replacing the destination. */
    rename(from: string, to: string): Promise<void>;
    cacheDir(kind: 'thumbs' | 'peaks' | 'proxies' | 'analysis' | 'temp' | 'ai'): Promise<string>;
    findFile(name: string, roots: string[], opts?: { size?: number; maxDepth?: number; sameExtension?: boolean }): Promise<string[]>;
    mediaUrl(path: string): string;
    /** Absolute path of a File from a drag-and-drop or file input. */
    pathForFile(file: File): string;
  };
  media: {
    probe(path: string): Promise<ProbeResult>;
    ffmpeg(): Promise<FfmpegCapabilities>;
    transcode(opts: { input: string; output: string; preset: 'proxy' | 'optimized' | 'audio-wav' | 'still' | 'speech'; startSec?: number; durationSec?: number; /** Audio-relative stream indices to keep (default: all, or the first for audio-wav and speech). */ audio?: number[] }): Promise<string>;
    cancelJob(jobId: string): Promise<void>;
    onJobProgress(cb: (p: JobProgress) => void): () => void;
    /** Pipe raw frames into ffmpeg for pro-codec export. */
    pipeStart(opts: { args: string[]; output: string; durationSec: number }): Promise<string>;
    pipeWrite(jobId: string, data: Uint8Array): Promise<void>;
    pipeEnd(jobId: string): Promise<{ ok: boolean; log: string }>;
    /** Decode a whole file with FFmpeg; progress is reported on `jobId`. */
    decodeCheck(opts: { path: string; durationSec: number; jobId: string }): Promise<{ ok: boolean; errors: string }>;
  };
  project: {
    save(opts: { path: string; json: string; kind?: VersionEntry['kind']; label?: string; expect?: string | null }): Promise<SaveResult>;
    load(path: string): Promise<string>;
    /** Header of a project file (who saved it, when, its name) without reading the whole file; null if not a project. */
    peek(path: string): Promise<{ device?: string; savedAt?: number; name?: string } | null>;
    recent(): Promise<RecentProject[]>;
    addRecent(path: string, name: string): Promise<void>;
    removeRecent(path: string): Promise<void>;
    versions(projectId: string): Promise<VersionEntry[]>;
    readVersion(projectId: string, versionId: string): Promise<string>;
    snapshot(opts: { projectId: string; json: string; kind: VersionEntry['kind']; label?: string }): Promise<VersionEntry>;
    journalBegin(opts: { projectId: string; projectPath: string | null; projectName: string; baseJson: string }): Promise<void>;
    journalAppend(projectId: string, lines: string[]): Promise<void>;
    journalClear(projectId: string): Promise<void>;
    recoveryCandidates(): Promise<RecoveryCandidate[]>;
    readRecovery(projectId: string): Promise<{ baseJson: string; lines: string[] }>;
    discardRecovery(projectId: string): Promise<void>;
  };
  settings: {
    get(): Promise<Record<string, unknown>>;
    set(patch: Record<string, unknown>): Promise<Record<string, unknown>>;
  };
  updater: {
    state(): Promise<UpdateState>;
    check(opts?: { includePrerelease?: boolean }): Promise<UpdateState>;
    download(tag?: string): Promise<UpdateState>;
    install(): Promise<void>;
    rollback(): Promise<void>;
    onState(cb: (s: UpdateState) => void): () => void;
  };
  photo: {
    /** Write a .veyraphoto file atomically (see main/photofile.ts). */
    save(opts: { path: string; json: string; rasters: string[]; composite: Uint8Array; thumbnail: Uint8Array; kind?: VersionEntry['kind']; label?: string; expect?: string | null }): Promise<SaveResult>;
    /** Read a photo's document and put its rasters where the raster store finds them. */
    open(path: string): Promise<{ json: string; sha256: string; rasterDir: string }>;
    /** Just the document JSON (for checking another device's save). */
    document(path: string): Promise<string>;
    info(path: string): Promise<{ width: number; height: number }>;
    rasterDir(projectId: string): Promise<string>;
    /** A photo file used as media was saved (by any window). */
    onChanged(cb: (path: string) => void): () => void;
  };
  ai: {
    status(): Promise<AiStatus>;
    /** Download and verify a model, or the engine ('runtime'). Resolves when finished or failed (see the returned error). */
    download(id: AiModelId | 'runtime'): Promise<AiModelState>;
    cancel(id: AiModelId | 'runtime'): Promise<void>;
    remove(id: AiModelId | 'runtime'): Promise<void>;
    removeAll(): Promise<void>;
    clearCache(): Promise<void>;
    paths(): Promise<{ models: string; runtime: string; cache: string }>;
    onStatus(cb: (s: AiStatus) => void): () => void;
  };
  share: {
    pack(opts: { projectJson: string; projectName: string; output: string; media: { id: string; path: string }[]; includeMedia: boolean; jobId?: string }): Promise<string>;
    unpack(opts: { packagePath: string; destination: string; jobId?: string }): Promise<{ projectPath: string }>;
    inspect(packagePath: string): Promise<{ projectName: string; files: { path: string; bytes: number }[]; media: { id: string; path: string }[] }>;
    lanStart(name: string): Promise<{ port: number; id: string }>;
    lanStop(): Promise<void>;
    lanPeers(): Promise<LanPeer[]>;
    lanSend(peerId: string, filePath: string): Promise<void>;
    lanAccept(offerId: string, accept: boolean): Promise<string | null>;
    onLanEvent(cb: (e: LanEvent) => void): () => void;
    githubStatus(): Promise<GitHubAccount | null>;
    /** deviceFlow: one-click sign-in is configured; secureStorage: the token is encrypted by the system keychain */
    githubOptions(): Promise<{ deviceFlow: boolean; secureStorage: boolean }>;
    githubTokenLogin(token: string): Promise<GitHubAccount>;
    githubBeginLogin(): Promise<DeviceCodeInfo>;
    githubCompleteLogin(): Promise<GitHubAccount>;
    githubLogout(): Promise<void>;
    githubPush(opts: { projectPath: string; projectName: string; json: string }): Promise<{ url: string }>;
    githubList(): Promise<{ name: string; path: string; updatedAt: string }[]>;
    githubPull(opts: { path: string; destination: string }): Promise<string>;
  };
}

declare global {
  interface Window {
    veyra: VeyraAPI;
  }
}
