/**
 * Duck music under speech: measure the speech tracks, find where someone talks, and give every
 * clip on the music tracks a ducking curve (`AudioProps.duck`, dB added to its gain), so the
 * clip's own gain and keyframes stay as they are and running it again replaces the curve.
 */
import type { Clip, Sequence, Track } from '@core/model';
import { duckKeys, speechSpans, type DuckOptions } from '@core/duck';
import { FLICKS, type Time } from '@core/time';
import { clipEnd, sequenceDuration } from '@core/timeline';
import { act, activeSequence, store } from '../state/project';
import { toast, useEditor } from '../state/editor';
import { BINS, levelGrid } from './pauses';

export type TrackRole = 'speech' | 'music' | 'off';

const audible = (c: Clip) => !!c.mediaId && !!c.audio && c.enabled !== false && c.freezeAt == null && c.speed > 0 && !!store.state.media[c.mediaId]?.audio;

/** Speech: sound recorded with picture, or transcribed. Music: audio-only files. */
export function defaultRoles(seq: Sequence): Record<string, TrackRole> {
  const videoTracks = new Set(seq.videoTracks.map((t) => t.id));
  const linkedToPicture = new Set(Object.values(seq.clips).filter((c) => videoTracks.has(c.trackId) && c.linkId).map((c) => c.linkId));
  const roles: Record<string, TrackRole> = {};
  for (const t of seq.audioTracks) {
    const clips = Object.values(seq.clips).filter((c) => c.trackId === t.id && audible(c));
    if (t.muted || !clips.length) roles[t.id] = 'off';
    else if (clips.some((c) => (c.linkId && linkedToPicture.has(c.linkId)) || store.state.media[c.mediaId!].transcript)) roles[t.id] = 'speech';
    else roles[t.id] = clips.every((c) => store.state.media[c.mediaId!].kind === 'audio') ? 'music' : 'off';
  }
  const used = seq.audioTracks.filter((t) => roles[t.id] !== 'off');
  if (!used.some((t) => roles[t.id] === 'speech') && used.length > 1) roles[used[0].id] = 'speech';
  return roles;
}

export interface SpeechLevels {
  seqId: string;
  covered: Uint8Array;
  level: Float32Array;
  auto: number;
}

export async function speechLevels(seqId: string, speechTracks: string[]): Promise<SpeechLevels> {
  const seq = store.state.sequences[seqId];
  const clips = Object.values(seq.clips).filter((c) => speechTracks.includes(c.trackId) && audible(c));
  const { covered, level, auto } = await levelGrid(clips, 0, Math.max(1, sequenceDuration(seq)));
  return { seqId, covered, level, auto };
}

/** Where someone speaks, in sequence time. */
export function speechTimes(s: SpeechLevels, threshold: number, bridge: number): [Time, Time][] {
  const loud = new Uint8Array(s.level.length);
  for (let i = 0; i < loud.length; i++) loud[i] = s.level[i] > threshold ? 1 : 0;
  return speechSpans(s.covered, loud, BINS, bridge).map(([a, b]) => [Math.round((a / BINS) * FLICKS), Math.round((b / BINS) * FLICKS)]);
}

const musicClips = (seq: Sequence, tracks: string[]) => Object.values(seq.clips).filter((c) => tracks.includes(c.trackId) && audible(c));

const trackNames = (seq: Sequence, ids: string[]) => seq.audioTracks.filter((t: Track) => ids.includes(t.id)).map((t) => t.name);

const list = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** Duck every clip on the music tracks under the speech, replacing earlier ducking; one undo step. */
export function applyDuck(seqId: string, musicTracks: string[], speech: [Time, Time][], o: DuckOptions): number {
  const seq = store.state.sequences[seqId];
  let places = 0;
  act('Duck music', (p) => {
    const s = p.sequences[seqId];
    for (const c of musicClips(seq, musicTracks)) {
      const keys = duckKeys(speech, c.start, clipEnd(c), o, FLICKS);
      const a = s.clips[c.id].audio!;
      if (keys.length) {
        a.duck = { value: 0, keys };
        places += keys.filter((k, i) => k.v === o.amount && (i === 0 || keys[i - 1].v !== o.amount)).length;
      } else delete a.duck;
    }
  });
  const names = list(trackNames(seq, musicTracks));
  if (places) toast(`The music on ${names} is ${-o.amount} dB lower under speech in ${places} ${places === 1 ? 'place' : 'places'}.`, 'ok');
  else toast(`No speech plays over the music on ${names}, so nothing was lowered.`, 'info');
  return places;
}

/** Take ducking off the given clips (or every clip in the sequence). */
export function removeDuck(seqId: string, clipIds?: string[]): number {
  const seq = store.state.sequences[seqId];
  const ids = (clipIds ?? Object.keys(seq.clips)).filter((id) => seq.clips[id]?.audio?.duck);
  if (!ids.length) return 0;
  act('Remove ducking', (p) => {
    for (const id of ids) delete p.sequences[seqId].clips[id].audio!.duck;
  });
  toast(`Ducking is off on ${ids.length === 1 ? seq.clips[ids[0]].name : `${ids.length} clips`}.`, 'ok');
  return ids.length;
}

export function openDuckDialog() {
  const seq = activeSequence();
  if (!seq) {
    toast('Open a sequence first.', 'info');
    return;
  }
  const withSound = seq.audioTracks.filter((t) => Object.values(seq.clips).some((c) => c.trackId === t.id && audible(c)));
  if (withSound.length < 2) {
    toast('Ducking needs speech and music on separate audio tracks. Put the music on a track of its own, then try again.', 'info');
    return;
  }
  useEditor.setState({ dialog: { kind: 'duck', seqId: seq.id } });
}
