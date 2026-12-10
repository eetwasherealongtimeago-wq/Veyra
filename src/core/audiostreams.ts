/**
 * Which audio streams of a file become clips when it is placed on a timeline.
 *
 * Phones and cameras often store alternates next to the main mix: iPhone spatial
 * audio adds a 4-channel APAC stream that nothing outside Apple can decode, film
 * releases add commentary in another codec. Placing those as linked clips plays
 * the same scene twice, so only the main stream and true multitrack siblings
 * (OBS, field recorders: same codec and layout) are placed. The others stay
 * reachable from the inspector's stream picker.
 */
import type { MediaAudioInfo, MediaAudioTrack, MediaItem, ProxyInfo } from './model';

/** Codecs no decoder in the app can read (FFmpeg reports Apple APAC as `none`). */
export function usableAudioCodec(codec: string): boolean {
  return !!codec && codec !== 'none' && codec !== 'unknown' && codec !== 'apac';
}

/** Index of the stream that represents the file's sound. */
export function mainAudioStream(tracks: MediaAudioTrack[]): number {
  const usable = tracks.map((t, i) => ({ t, i })).filter((x) => usableAudioCodec(x.t.codec));
  if (!usable.length) return 0;
  return (usable.find((x) => x.t.default) ?? usable[0]).i;
}

/** Audio-relative stream indices to place, main stream first. */
export function audioStreamsToPlace(a: MediaAudioInfo | undefined): number[] {
  if (!a) return [];
  const tracks = a.tracks;
  if (!tracks?.length) return Array.from({ length: Math.max(1, a.streams) }, (_, i) => i);
  const main = mainAudioStream(tracks);
  const m = tracks[main];
  const out = [main];
  tracks.forEach((t, i) => {
    if (i === main || !usableAudioCodec(t.codec)) return;
    if (t.codec !== m.codec) return;
    // a surround or ambisonic alternate of a stereo mix is the same sound again
    if (t.channels !== m.channels && Math.max(t.channels, m.channels) > 2) return;
    out.push(i);
  });
  return out.sort((x, y) => (x === main ? -1 : y === main ? 1 : x - y));
}

/** Streams worth carrying into a transcoded copy (everything decodable). */
export function decodableAudioStreams(a: MediaAudioInfo | undefined): number[] | undefined {
  if (!a?.tracks?.length) return undefined;
  const out = a.tracks.map((t, i) => (usableAudioCodec(t.codec) ? i : -1)).filter((i) => i >= 0);
  return out.length === a.tracks.length ? undefined : out;
}

/**
 * Decoder key for one stream of a file. Single-stream files keep the bare path
 * (the decoder then opens the container's primary track); multi-stream files
 * name the stream so each clip decodes its own. NUL cannot occur in a path.
 */
export function audioKey(path: string, stream: number | null): string {
  return stream === null ? path : `${path}\u0000${stream}`;
}

export function parseAudioKey(key: string): { path: string; stream: number | null } {
  const i = key.indexOf('\u0000');
  if (i < 0) return { path: key, stream: null };
  return { path: key.slice(0, i), stream: Number(key.slice(i + 1)) || 0 };
}

/** The proxy or optimized copy a path is, if it is one. */
export function copyAt(m: Pick<MediaItem, 'proxy' | 'optimized'>, path: string): ProxyInfo | undefined {
  return m.optimized?.path === path ? m.optimized : m.proxy?.path === path ? m.proxy : undefined;
}

/**
 * Decoder key for a clip's stream, given the file playback reads (`path`) and
 * the transcoded copy it may be (`copy`). Returns null when the copy left the
 * stream out.
 */
export function clipAudioKey(m: Pick<MediaItem, 'audio'>, stream: number, path: string, copy?: ProxyInfo): string | null {
  const streams = m.audio?.streams ?? 1;
  if (copy && copy.path === path && copy.audioMap) {
    const at = copy.audioMap.indexOf(stream);
    if (at < 0) return null;
    return copy.audioMap.length > 1 ? audioKey(path, at) : path;
  }
  return streams > 1 ? audioKey(path, stream) : path;
}
