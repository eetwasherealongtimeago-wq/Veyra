import { describe, expect, it } from 'vitest';
import { audioKey, audioStreamsToPlace, clipAudioKey, copyAt, decodableAudioStreams, mainAudioStream, parseAudioKey } from '../src/core/audiostreams';
import type { MediaAudioInfo } from '../src/core/model';

const info = (tracks: MediaAudioInfo['tracks']): MediaAudioInfo => ({ sampleRate: 48000, channels: 2, codec: 'aac', streams: tracks!.length, tracks });

describe('audio streams to place', () => {
  it('places one clip for an iPhone video with a spatial audio stream', () => {
    // AAC stereo mix plus Apple APAC, which FFmpeg reports without a codec
    const a = info([
      { codec: 'aac', channels: 2, default: true },
      { codec: 'unknown', channels: 4, default: true },
    ]);
    expect(audioStreamsToPlace(a)).toEqual([0]);
    expect(decodableAudioStreams(a)).toEqual([0]);
  });

  it('leaves out a surround alternate and a commentary in another codec', () => {
    const a = info([
      { codec: 'ac3', channels: 6, default: true },
      { codec: 'ac3', channels: 2 },
      { codec: 'aac', channels: 2, language: 'eng' },
    ]);
    expect(audioStreamsToPlace(a)).toEqual([0]);
    expect(decodableAudioStreams(a)).toBeUndefined();
  });

  it('keeps every track of a multitrack recording', () => {
    const a = info([
      { codec: 'aac', channels: 2, default: true },
      { codec: 'aac', channels: 2 },
      { codec: 'aac', channels: 1 },
    ]);
    expect(audioStreamsToPlace(a)).toEqual([0, 1, 2]);
  });

  it('uses the default stream as the main one, even when it is not first', () => {
    const a = info([
      { codec: 'none', channels: 4 },
      { codec: 'aac', channels: 2 },
      { codec: 'aac', channels: 2, default: true },
    ]);
    expect(mainAudioStream(a.tracks!)).toBe(2);
    expect(audioStreamsToPlace(a)).toEqual([2, 1]);
  });

  it('falls back to every stream for projects without per-stream details', () => {
    expect(audioStreamsToPlace({ sampleRate: 48000, channels: 2, codec: 'aac', streams: 2 })).toEqual([0, 1]);
    expect(audioStreamsToPlace(undefined)).toEqual([]);
  });
});

describe('decoder keys', () => {
  it('round-trips a stream through the key', () => {
    expect(parseAudioKey(audioKey('/a/b c.mov', 3))).toEqual({ path: '/a/b c.mov', stream: 3 });
    expect(parseAudioKey('/a/b.mov')).toEqual({ path: '/a/b.mov', stream: null });
  });

  it('names the stream for multi-stream files only', () => {
    const one = { audio: { sampleRate: 48000, channels: 2, codec: 'aac', streams: 1 } };
    const two = { audio: { ...one.audio, streams: 2 } };
    expect(clipAudioKey(one, 0, '/x.mp4')).toBe('/x.mp4');
    expect(clipAudioKey(two, 0, '/x.mp4')).toBe(audioKey('/x.mp4', 0));
    expect(clipAudioKey(two, 1, '/x.mp4')).toBe(audioKey('/x.mp4', 1));
  });

  it('maps source streams to the streams of a converted copy', () => {
    const m = { audio: { sampleRate: 48000, channels: 2, codec: 'aac', streams: 3 } };
    const copy = { path: '/c.mp4', width: 0, height: 0, createdAt: 0, audioMap: [0, 2] };
    expect(clipAudioKey(m, 2, '/c.mp4', copy)).toBe(audioKey('/c.mp4', 1));
    expect(clipAudioKey(m, 1, '/c.mp4', copy)).toBeNull();
    // the original is read directly: the copy's map does not apply
    expect(clipAudioKey(m, 2, '/orig.mov', copy)).toBe(audioKey('/orig.mov', 2));
    expect(clipAudioKey(m, 0, '/c.mp4', { ...copy, audioMap: [0] })).toBe('/c.mp4');
  });

  it('uses the map of whichever copy is playing, proxy or optimized', () => {
    const m = {
      audio: { sampleRate: 48000, channels: 2, codec: 'aac', streams: 2 },
      proxy: { path: '/p.mp4', width: 0, height: 0, createdAt: 0, audioMap: [1] },
      optimized: { path: '/o.mp4', width: 0, height: 0, createdAt: 0 },
    };
    expect(copyAt(m, '/p.mp4')).toBe(m.proxy);
    expect(copyAt(m, '/o.mp4')).toBe(m.optimized);
    expect(copyAt(m, '/orig.mov')).toBeUndefined();
    // the proxy left stream 0 out and holds stream 1 alone
    expect(clipAudioKey(m, 1, '/p.mp4', copyAt(m, '/p.mp4'))).toBe('/p.mp4');
    expect(clipAudioKey(m, 0, '/p.mp4', copyAt(m, '/p.mp4'))).toBeNull();
  });
});
