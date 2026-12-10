import { describe, expect, it } from 'vitest';
import { buildCaptions, captionClips, sequenceWords, toSrt, toTranscriptWords, toVtt, wrapLines } from '@core/captions';
import { S, put, setup } from './helpers';

// "And so my fellow Americans ask not what your country can do for you, ask what you can do for your country."
const JFK = [
  ['And', 0.52, 0.82], ['so', 0.82, 1.18], ['my', 1.18, 1.56], ['fellow', 1.56, 2.1], ['Americans', 2.1, 3.72], ['ask', 3.72, 4.22], ['not', 4.22, 5.52],
  ['what', 5.52, 5.76], ['your', 5.76, 6.22], ['country', 6.22, 6.62], ['can', 6.62, 6.84], ['do', 6.84, 7.06], ['for', 7.06, 7.34], ['you,', 7.34, 7.72],
  ['ask', 8.46, 8.74], ['what', 8.74, 9.02], ['you', 9.02, 9.32], ['can', 9.32, 9.56], ['do', 9.56, 9.78], ['for', 9.78, 9.94], ['your', 9.94, 10.34], ['country.', 10.34, 10.88],
].map(([text, start, end]) => ({ text: text as string, start: start as number, end: end as number }));

function withTranscript() {
  const s = setup();
  s.project.media.m20.audio = { codec: 'aac', sampleRate: 48000, channels: 2, streams: 1 } as never;
  s.project.media.m20.transcript = { language: 'en', model: 'whisper-base', createdAt: 0, words: toTranscriptWords(JFK) };
  return s;
}

describe('captions', () => {
  it('places words of a trimmed, moved clip in sequence time', () => {
    const { project, seq, a1 } = withTranscript();
    // Source 5.5 s to 9.5 s, placed at 10 s.
    put(project, seq, 'm20', a1, 10, 4, 5.5);
    const w = sequenceWords(project, seq);
    expect(w.map((x) => x.text).join(' ')).toBe('what your country can do for you, ask what you can');
    expect(w[0].t / S).toBeCloseTo(10.02, 5);
    expect(w[w.length - 1].end / S).toBeLessThanOrEqual(14);
  });

  it('follows clip speed', () => {
    const { project, seq, a1 } = withTranscript();
    const c = put(project, seq, 'm20', a1, 0, 5.5, 0);
    c.speed = 2; // 11 s of source in 5.5 s
    const w = sequenceWords(project, seq);
    expect(w.length).toBe(22);
    expect(w[21].t / S).toBeCloseTo(5.17, 5);
  });

  it('counts linked video and audio once', () => {
    const { project, seq, v1, a1 } = withTranscript();
    const v = put(project, seq, 'm20', v1, 0, 11);
    const a = put(project, seq, 'm20', a1, 0, 11);
    v.linkId = a.linkId = 'L';
    expect(sequenceWords(project, seq).length).toBe(22);
  });

  it('groups words into readable captions at pauses and sentence ends', () => {
    const { project, seq, a1 } = withTranscript();
    put(project, seq, 'm20', a1, 0, 11);
    const caps = buildCaptions(sequenceWords(project, seq));
    // Kennedy pauses after "Americans" and after "ask not"; Whisper folds those pauses into the words.
    expect(caps.map((c) => c.text)).toEqual(['And so my fellow Americans', 'ask not', 'what your country can do for you,', 'ask what you can do for your country.']);
    expect(caps[3].start / S).toBeCloseTo(8.46, 5);
    // Long runs without pauses still break within the limits.
    const many = Array.from({ length: 40 }, (_, i) => ({ text: `word${i}`, t: i * 0.3 * S, end: (i * 0.3 + 0.3) * S }));
    for (const c of buildCaptions(many)) {
      expect(c.text.replace('\n', ' ').length).toBeLessThanOrEqual(74);
      expect(c.end - c.start).toBeLessThanOrEqual(6 * S);
    }
    for (const c of caps) for (const line of c.text.split('\n')) expect(line.length).toBeLessThanOrEqual(37);
  });

  it('writes SRT and WebVTT', () => {
    const caps = [
      { start: 0.52 * S, end: 7.72 * S, text: 'a\nb' },
      { start: 3725.5 * S, end: 3727 * S, text: 'c' },
    ];
    expect(toSrt(caps)).toBe('1\n00:00:00,520 --> 00:00:07,720\na\nb\n\n2\n01:02:05,500 --> 01:02:07,000\nc\n');
    expect(toVtt(caps)).toBe('WEBVTT\n\n00:00:00.520 --> 00:00:07.720\na\nb\n\n01:02:05.500 --> 01:02:07.000\nc\n');
  });

  it('balances two-line captions', () => {
    expect(wrapLines('one two three four five six seven eight nine ten', 37, 2)).toBe('one two three four five\nsix seven eight nine ten');
    expect(wrapLines('short line', 37, 2)).toBe('short line');
  });

  it('makes frame-aligned title clips that never overlap', () => {
    const { seq, v2 } = withTranscript();
    const f = S / 30;
    const clips = captionClips(
      [
        { start: 0.51 * S, end: 2 * S, text: 'one' },
        { start: 2.001 * S, end: 3 * S, text: 'two' },
      ],
      v2,
      seq,
    );
    expect(clips.map((c) => [c.type, c.text!.text, c.trackId])).toEqual([['text', 'one', v2], ['text', 'two', v2]]);
    for (const c of clips) {
      expect(c.start % f).toBe(0);
      expect(c.duration % f).toBe(0);
    }
    expect(clips[1].start).toBeGreaterThanOrEqual(clips[0].start + clips[0].duration);
    expect(clips[0].video!.transform.y.value).toBeGreaterThan(0);
  });
});
