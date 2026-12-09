import { createMediaClip, createProject } from '@core/factory';
import type { MediaItem, Project, Sequence } from '@core/model';
import { FLICKS } from '@core/time';

export const S = FLICKS; // one second

export function media(id: string, seconds: number, kind: MediaItem['kind'] = 'video'): MediaItem {
  return {
    id,
    name: id,
    binId: '',
    kind,
    path: `/media/${id}.mp4`,
    fingerprint: id,
    size: 1,
    mtimeMs: 0,
    duration: seconds * S,
    decodable: true,
    container: 'mp4',
    label: 'none',
    rating: 0,
    tags: [],
    notes: '',
    markers: [],
    importedAt: 0,
    video: kind === 'video' ? { width: 1920, height: 1080, frameRate: { num: 30, den: 1 }, codec: 'avc1', pixelAspect: 1, rotation: 0, hasAlpha: false, bitDepth: 8 } : undefined,
  };
}

export function setup(): { project: Project; seq: Sequence; v1: string; v2: string; a1: string } {
  const project = createProject('Test');
  const seq = project.sequences[project.activeSequenceId!];
  for (const id of ['m10', 'm20', 'm5']) {
    const m = media(id, Number(id.slice(1)));
    m.binId = project.rootBinId;
    project.media[id] = m;
  }
  return { project, seq, v1: seq.videoTracks[0].id, v2: seq.videoTracks[1].id, a1: seq.audioTracks[0].id };
}

/** Place a media clip: start/in/duration in seconds. */
export function put(project: Project, seq: Sequence, mediaId: string, trackId: string, start: number, dur: number, srcIn = 0) {
  const kind = seq.videoTracks.some((t) => t.id === trackId) ? 'video' : 'audio';
  const c = createMediaClip(project.media[mediaId], trackId, kind, start * S, { in: srcIn * S, duration: dur * S });
  seq.clips[c.id] = c;
  return c;
}

export function layout(seq: Sequence, trackId: string): [number, number, number][] {
  return Object.values(seq.clips)
    .filter((c) => c.trackId === trackId)
    .sort((a, b) => a.start - b.start)
    .map((c) => [c.start / S, c.duration / S, c.in / S]);
}
