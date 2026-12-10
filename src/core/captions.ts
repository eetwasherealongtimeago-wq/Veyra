/**
 * Captions from transcripts: words placed on a sequence's timeline, grouped into readable
 * captions, written as SRT or WebVTT, or turned into title clips on a captions track.
 */
import type { Clip, MediaItem, Project, Sequence, TranscriptWord } from './model';
import { FLICKS, frameDuration, type Time } from './time';
import { clipsOnTrack } from './timeline';
import { createTextClip } from './factory';

export interface SeqWord {
  text: string;
  /** Sequence time. */
  t: Time;
  end: Time;
}

export interface Caption {
  start: Time;
  end: Time;
  /** One or two lines, joined with \n. */
  text: string;
}

/** Words of a clip's media that fall inside the clip, in sequence time. */
export function clipWords(clip: Clip, media: MediaItem): SeqWord[] {
  const tr = media.transcript;
  if (!tr || clip.speed <= 0) return [];
  const from = clip.in;
  const to = clip.in + clip.duration * clip.speed;
  const out: SeqWord[] = [];
  for (const w of tr.words) {
    const mid = (w.t + w.end) / 2;
    if (mid < from || mid >= to) continue;
    const t = clip.start + Math.max(0, w.t - from) / clip.speed;
    const end = clip.start + Math.min(to - from, w.end - from) / clip.speed;
    out.push({ text: w.text, t: Math.round(t), end: Math.round(Math.max(end, t)) });
  }
  return out;
}

/**
 * Every transcribed word heard in the sequence, in order. Audio clips are used first; a video
 * clip counts only when its media has no audio clip linked to it (so A/V pairs aren't doubled).
 */
export function sequenceWords(project: Project, seq: Sequence): SeqWord[] {
  const words: SeqWord[] = [];
  const linkedAudio = new Set<string>();
  for (const tr of seq.audioTracks) {
    if (tr.muted) continue;
    for (const c of clipsOnTrack(seq, tr.id)) {
      if (!c.enabled || !c.mediaId) continue;
      const m = project.media[c.mediaId];
      if (!m?.transcript) continue;
      if (c.linkId) linkedAudio.add(c.linkId);
      words.push(...clipWords(c, m));
    }
  }
  for (const tr of seq.videoTracks) {
    if (tr.muted) continue;
    for (const c of clipsOnTrack(seq, tr.id)) {
      if (!c.enabled || !c.mediaId || (c.linkId && linkedAudio.has(c.linkId))) continue;
      const m = project.media[c.mediaId];
      if (m?.transcript && m.audio) words.push(...clipWords(c, m));
    }
  }
  return words.sort((a, b) => a.t - b.t);
}

export interface CaptionOptions {
  /** Characters per line. */
  lineChars: number;
  lines: number;
  maxSec: number;
  /** A pause at least this long starts a new caption. */
  gapSec: number;
  minSec: number;
}

export const CAPTION_DEFAULTS: CaptionOptions = { lineChars: 37, lines: 2, maxSec: 6, gapSec: 0.7, minSec: 0.8 };

/** Break text into at most `lines` lines of about `width` characters, balanced. */
export function wrapLines(text: string, width: number, lines: number): string {
  if (text.length <= width || lines < 2) return text;
  const words = text.split(' ');
  let best = text;
  let bestScore = Infinity;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(' ');
    const b = words.slice(i).join(' ');
    const score = Math.max(a.length, b.length) * 2 + Math.abs(a.length - b.length);
    if (score < bestScore) {
      bestScore = score;
      best = `${a}\n${b}`;
    }
  }
  return best;
}

/**
 * The pause after word a before word b. Speech recognizers often stretch a word over the
 * silence after it, so time beyond what the word needs counts as pause too.
 */
export function pauseAfter(a: SeqWord, b: SeqWord): number {
  const needed = (0.15 + 0.07 * a.text.length) * FLICKS;
  return Math.max(0, b.t - a.end) + Math.max(0, a.end - a.t - needed);
}

const PUNCT = /[,.;:?!…]["')\]]?$/;
const SENTENCE = /[.?!…]["')\]]?$/;

/** Group words into captions of readable length that follow the pauses in speech. */
export function buildCaptions(words: SeqWord[], opts: Partial<CaptionOptions> = {}): Caption[] {
  const o = { ...CAPTION_DEFAULTS, ...opts };
  const maxChars = o.lineChars * o.lines;
  const caps: Caption[] = [];
  let cur: SeqWord[] = [];
  const emit = (ws: SeqWord[]) => {
    const text = ws.map((w) => w.text).join(' ');
    caps.push({ start: ws[0].t, end: ws[ws.length - 1].end, text: wrapLines(text, o.lineChars, o.lines) });
  };
  const chars = (ws: SeqWord[]) => ws.reduce((a, x) => a + x.text.length + 1, -1);
  const tooBig = (ws: SeqWord[]) => ws.length > 1 && (chars(ws) > maxChars || ws[ws.length - 1].end - ws[0].t > o.maxSec * FLICKS);
  for (const w of words) {
    if (cur.length) {
      const last = cur[cur.length - 1];
      if (pauseAfter(last, w) >= o.gapSec * FLICKS || (SENTENCE.test(last.text) && chars(cur) > 20)) {
        emit(cur);
        cur = [];
      }
    }
    cur.push(w);
    // Over the limit: end the caption at its strongest pause or punctuation, keep the rest.
    while (tooBig(cur)) {
      let best = cur.length - 1;
      let bestScore = -1;
      for (let k = Math.max(1, Math.ceil((cur.length - 1) / 3)); k < cur.length; k++) {
        if (tooBig(cur.slice(0, k))) break;
        const score = pauseAfter(cur[k - 1], cur[k]) + (PUNCT.test(cur[k - 1].text) ? 0.5 * FLICKS : 0) + k * 1e-6;
        if (score > bestScore) {
          bestScore = score;
          best = k;
        }
      }
      emit(cur.slice(0, best));
      cur = cur.slice(best);
    }
  }
  if (cur.length) emit(cur);
  // Hold short captions on screen a little longer, without running into the next one.
  for (let i = 0; i < caps.length; i++) {
    const next = caps[i + 1]?.start ?? Infinity;
    caps[i].end = Math.min(next, Math.max(caps[i].end, caps[i].start + o.minSec * FLICKS));
  }
  return caps;
}

function stamp(t: Time, sep: ',' | '.'): string {
  const ms = Math.max(0, Math.round((t / FLICKS) * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor(ms / 60_000) % 60;
  const s = Math.floor(ms / 1000) % 60;
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}${sep}${pad(ms % 1000, 3)}`;
}

export function toSrt(caps: Caption[]): string {
  return caps.map((c, i) => `${i + 1}\n${stamp(c.start, ',')} --> ${stamp(c.end, ',')}\n${c.text}\n`).join('\n');
}

export function toVtt(caps: Caption[]): string {
  return `WEBVTT\n\n${caps.map((c) => `${stamp(c.start, '.')} --> ${stamp(c.end, '.')}\n${c.text}\n`).join('\n')}`;
}

/** Title clips for captions on the given track, snapped to frames, styled for legibility. */
export function captionClips(caps: Caption[], trackId: string, seq: Sequence): Clip[] {
  const f = frameDuration(seq.settings.frameRate);
  const { height } = seq.settings;
  const clips: Clip[] = [];
  let prevEnd = -Infinity;
  for (const c of caps) {
    const start = Math.max(prevEnd, Math.round(c.start / f) * f);
    const end = Math.max(start + f, Math.round(c.end / f) * f);
    const clip = createTextClip(trackId, start, end - start, c.text);
    clip.name = c.text.replace(/\n/g, ' ');
    const t = clip.text!;
    t.size = Math.round(height * 0.046);
    t.weight = 500;
    t.background = '#000000b3';
    t.backgroundPadding = Math.round(height * 0.012);
    t.backgroundRadius = 3;
    t.lineHeight = 1.25;
    clip.video!.transform.y.value = Math.round(height * 0.38);
    clips.push(clip);
    prevEnd = end;
  }
  return clips;
}

/** Transcript words from the AI worker (seconds) as stored on media (flicks). */
export function toTranscriptWords(words: { text: string; start: number; end: number }[]): TranscriptWord[] {
  return words.map((w) => ({ text: w.text, t: Math.round(w.start * FLICKS), end: Math.round(w.end * FLICKS) }));
}
