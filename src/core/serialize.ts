/**
 * Project (de)serialization with schema migration and defensive repair.
 * A damaged or partially-written project should open with as much intact as
 * possible, and every repair is reported to the user instead of failing silently.
 */
import { defaultAudioProps, defaultGrade, defaultSequenceSettings, defaultTransform, defaultVideoProps, createBin, createTrack } from './factory';
import { SCHEMA_VERSION, type Clip, type Project, type Sequence } from './model';
import { clipEnd, clipsOnTrack, allTracks } from './timeline';
import { repairComp } from './comp';

export const FILE_MAGIC = 'veyra-project';

export interface ProjectFile {
  format: typeof FILE_MAGIC;
  schema: number;
  app: string;
  savedAt: number;
  /** Name of the device that saved the file (shown when another device's save conflicts) */
  device?: string;
  project: Project;
}

export function serializeProject(project: Project, app = 'Veyra', device?: string): string {
  const file: ProjectFile = { format: FILE_MAGIC, schema: SCHEMA_VERSION, app, savedAt: Date.now(), ...(device ? { device } : {}), project };
  return JSON.stringify(file);
}

export interface LoadResult {
  project: Project;
  repairs: string[];
  migratedFrom: number | null;
}

export class ProjectFormatError extends Error {}

export function parseProject(text: string): LoadResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new ProjectFormatError(`The project file is not valid JSON (${(e as Error).message}). It may be truncated; try a backup from Version History.`);
  }
  if (!raw || typeof raw !== 'object') throw new ProjectFormatError('The project file is empty.');
  const file = raw as Partial<ProjectFile> & Partial<Project>;
  let project: Project;
  if (file.format === FILE_MAGIC && file.project) project = file.project;
  else if ('sequences' in file && 'media' in file) project = file as unknown as Project;
  else throw new ProjectFormatError('This file is not a Veyra project.');

  const from = typeof project.schema === 'number' ? project.schema : 0;
  if (from > SCHEMA_VERSION) {
    throw new ProjectFormatError(
      `This project was saved by a newer version of Veyra (format ${from}). Update Veyra to open it — the file has not been modified.`,
    );
  }
  const migratedFrom = from < SCHEMA_VERSION ? from : null;
  project = migrate(project, from);
  const repairs = repairProject(project);
  return { project, repairs, migratedFrom };
}

/** Step-wise migrations: add a case per schema bump. Never mutate the on-disk file. */
function migrate(p: Project, from: number): Project {
  let v = from;
  while (v < SCHEMA_VERSION) {
    switch (v) {
      case 0:
        // pre-release projects: fields filled in by repairProject
        break;
    }
    v++;
  }
  p.schema = SCHEMA_VERSION;
  return p;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** Fill missing fields and fix invariant violations in place. Returns human-readable repair notes. */
export function repairProject(p: Project): string[] {
  const notes: string[] = [];
  p.view = isObj(p.view) ? p.view : {};
  p.bins = isObj(p.bins) ? p.bins : {};
  p.media = isObj(p.media) ? p.media : {};
  p.sequences = isObj(p.sequences) ? p.sequences : {};
  p.name ||= 'Untitled Project';
  p.id ||= crypto.randomUUID();
  p.lastWriter ??= null;
  p.settings = {
    sequence: defaultSequenceSettings(p.settings?.sequence),
    stillDuration: p.settings?.stillDuration ?? 5 * 705_600_000,
    transitionDuration: p.settings?.transitionDuration ?? 705_600_000,
    mediaSearchPaths: p.settings?.mediaSearchPaths ?? [],
    useProxies: p.settings?.useProxies ?? true,
  };
  if (p.origin !== undefined) {
    const o = p.origin as unknown;
    const ok = isObj(o) && typeof o.path === 'string' && typeof o.name === 'string' && typeof o.sequenceId === 'string' && typeof o.at === 'number' && Number.isFinite(o.at) && (o.replaceMediaId === undefined || typeof o.replaceMediaId === 'string');
    if (!ok || p.mode !== 'photo') delete p.origin;
  }
  if (!p.rootBinId || !p.bins[p.rootBinId]) {
    const root = createBin('Project', null);
    p.bins[root.id] = root;
    p.rootBinId = root.id;
    notes.push('Recreated the root bin.');
  }
  for (const b of Object.values(p.bins)) {
    if (b.parentId && !p.bins[b.parentId]) {
      b.parentId = p.rootBinId;
      notes.push(`Moved orphaned bin "${b.name}" to the project root.`);
    }
  }
  for (const m of Object.values(p.media)) {
    if (!p.bins[m.binId]) m.binId = p.rootBinId;
    m.markers ??= [];
    m.tags ??= [];
    m.notes ??= '';
    m.label ??= 'none';
    m.rating ??= 0;
    m.decodable ??= true;
  }
  for (const s of Object.values(p.sequences)) notes.push(...repairSequence(p, s));
  if (Object.keys(p.sequences).length === 0) p.activeSequenceId = null;
  else if (!p.activeSequenceId || !p.sequences[p.activeSequenceId]) p.activeSequenceId = Object.keys(p.sequences)[0];
  return notes;
}

function repairSequence(p: Project, s: Sequence): string[] {
  const notes: string[] = [];
  s.settings = defaultSequenceSettings(s.settings);
  // A photo canvas may have no layers yet, and never has audio tracks.
  const photo = p.mode === 'photo';
  if (!Array.isArray(s.videoTracks) || (!s.videoTracks.length && !photo)) s.videoTracks = [createTrack('video', 0)];
  if (!Array.isArray(s.audioTracks) || (!s.audioTracks.length && !photo)) s.audioTracks = photo ? [] : [createTrack('audio', 0)];
  for (const t of allTracks(s)) {
    t.effects ??= [];
    t.volume ??= 0;
    t.pan ??= 0;
  }
  s.clips = isObj(s.clips) ? (s.clips as Record<string, Clip>) : {};
  s.transitions = isObj(s.transitions) ? s.transitions : {};
  s.markers ??= [];
  s.master ??= { volume: 0, effects: [], loudnessTarget: -14 };
  s.inPoint ??= null;
  s.outPoint ??= null;
  if (!p.bins[s.binId]) s.binId = p.rootBinId;
  const trackKinds = new Map(allTracks(s).map((t) => [t.id, t.kind] as const));
  for (const c of Object.values(s.clips)) {
    const kind = trackKinds.get(c.trackId);
    if (!kind || !(c.duration > 0) || !Number.isFinite(c.start)) {
      delete s.clips[c.id];
      notes.push(`Removed an invalid clip "${c.name ?? c.id}" from "${s.name}".`);
      continue;
    }
    c.markers ??= [];
    c.speed ||= 1;
    c.in = Math.max(0, c.in ?? 0);
    c.start = Math.max(0, c.start);
    if (kind === 'video') {
      c.video ??= defaultVideoProps();
      c.video.transform = { ...defaultTransform(), ...c.video.transform };
      c.video.grade ??= defaultGrade();
      c.video.effects ??= [];
    } else {
      c.audio ??= defaultAudioProps();
      c.audio.effects ??= [];
      const dk = c.audio.duck as { value?: unknown; keys?: unknown } | undefined;
      if (dk !== undefined && !(dk && typeof dk === 'object' && Number.isFinite(dk.value) && (dk.keys === undefined || Array.isArray(dk.keys)))) delete c.audio.duck;
    }
    if (c.type === 'media' && c.mediaId && !p.media[c.mediaId]) notes.push(`Clip "${c.name}" refers to media that is no longer in the project.`);
    if (c.type === 'raster' && !(c.raster && c.raster.id && c.raster.rev && c.raster.width > 0 && c.raster.height > 0)) {
      delete s.clips[c.id];
      notes.push(`Removed a pixel layer "${c.name}" whose pixels are missing.`);
      continue;
    }
    const comp = c.video?.comp;
    const compNote = comp ? repairComp(comp) : null;
    if (compNote) {
      delete c.video!.comp;
      notes.push(compNote.replace('{clip}', c.name));
    }
    const mask = c.video?.mask;
    if (mask && !(mask.raster && mask.raster.id && mask.raster.rev)) {
      delete c.video!.mask;
      notes.push(`Removed a damaged mask from "${c.name}".`);
    }
  }
  // Resolve overlaps: later clip is trimmed (never silently deleted unless fully covered).
  for (const t of allTracks(s)) {
    const list = clipsOnTrack(s, t.id);
    for (let i = 1; i < list.length; i++) {
      const prev = list[i - 1];
      const c = list[i];
      if (c.start < clipEnd(prev)) {
        const overlap = clipEnd(prev) - c.start;
        if (overlap >= c.duration) {
          delete s.clips[c.id];
          notes.push(`Removed clip "${c.name}" that was completely covered by another clip on ${t.name}.`);
          list.splice(i, 1);
          i--;
        } else {
          c.start += overlap;
          c.in += Math.round(overlap * c.speed);
          c.duration -= overlap;
          notes.push(`Fixed an overlap between "${prev.name}" and "${c.name}" on ${t.name}.`);
        }
      }
    }
  }
  for (const tr of Object.values(s.transitions)) {
    if ((tr.fromClipId && !s.clips[tr.fromClipId]) || (tr.toClipId && !s.clips[tr.toClipId]) || (!tr.fromClipId && !tr.toClipId)) {
      delete s.transitions[tr.id];
    }
  }
  return notes;
}

/** Deep clone via JSON (project data is JSON by construction). */
export function cloneProject(p: Project): Project {
  return JSON.parse(JSON.stringify(p)) as Project;
}
