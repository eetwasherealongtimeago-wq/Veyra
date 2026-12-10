/**
 * Transcription (Whisper, on this computer) and captions built from transcripts. A transcript
 * belongs to the media item, so every clip cut from it shares it, in any sequence.
 */
import { mainAudioStream } from '@core/audiostreams';
import type { Draft } from 'immer';
import type { Sequence } from '@core/model';
import { aiModel, type AiModelId } from '@shared/ai';
import { buildCaptions, captionClips, sequenceWords, toSrt, toTranscriptWords, toVtt } from '@core/captions';
import { addTrack, placeClips } from '@core/timeline';
import { createTrack } from '@core/factory';
import { act, actSeq, activeSequence, store } from '../state/project';
import { toast } from '../state/editor';
import { ensureModels, runAi } from './ai';
import { transcode } from './jobs';

export type WhisperId = Extract<AiModelId, `whisper-${string}`>;
export const WHISPER: WhisperId[] = ['whisper-base', 'whisper-small', 'whisper-turbo'];

/** Languages offered by name; Whisper also detects them on its own. */
export const LANGUAGES: { value: string; label: string }[] = [
  { value: 'auto', label: 'Detect language' },
  ...(
    [
      ['ar', 'Arabic'], ['zh', 'Chinese'], ['cs', 'Czech'], ['da', 'Danish'], ['nl', 'Dutch'], ['en', 'English'], ['fi', 'Finnish'], ['fr', 'French'], ['de', 'German'],
      ['el', 'Greek'], ['he', 'Hebrew'], ['hi', 'Hindi'], ['hu', 'Hungarian'], ['id', 'Indonesian'], ['it', 'Italian'], ['ja', 'Japanese'], ['ko', 'Korean'], ['no', 'Norwegian'],
      ['pl', 'Polish'], ['pt', 'Portuguese'], ['ro', 'Romanian'], ['ru', 'Russian'], ['es', 'Spanish'], ['sv', 'Swedish'], ['th', 'Thai'], ['tr', 'Turkish'], ['uk', 'Ukrainian'], ['vi', 'Vietnamese'],
    ] as const
  ).map(([value, label]) => ({ value, label })),
];

const busy = new Set<string>();
export const isTranscribing = (mediaId: string) => busy.has(mediaId);

/** Transcribe a media item's first audio stream and store the words on it. */
export async function transcribeMedia(mediaId: string, model: WhisperId, language = 'auto'): Promise<boolean> {
  const m = store.state.media[mediaId];
  if (!m) return false;
  if (!m.audio) {
    toast(`${m.name} has no audio to transcribe.`, 'info');
    return false;
  }
  if (busy.has(mediaId)) return false;
  if (!(await ensureModels([model], 'Transcription'))) return false;
  busy.add(mediaId);
  const dir = await window.veyra.fs.cacheDir('temp');
  const pcm = `${dir}/speech-${mediaId}-${Date.now()}.f32`;
  try {
    await transcode({ input: m.path, output: pcm, preset: 'speech', audio: [mainAudioStream(m.audio.tracks ?? [])] }, `Reading the audio of ${m.name}`);
    const bytes = await window.veyra.fs.readBinary(pcm);
    const audio = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + (bytes.byteLength & ~3)));
    const r = await runAi({ task: 'transcribe', model, audio, ...(language !== 'auto' ? { language } : {}) }, { label: `Transcribing ${m.name}`, purpose: 'Transcription' });
    if (!r) return false;
    act('Transcribe', (p) => {
      const item = p.media[mediaId];
      if (item) item.transcript = { language, model, createdAt: Date.now(), words: toTranscriptWords(r.words) };
    });
    toast(r.words.length ? `Transcribed ${m.name}: ${r.words.length} words with ${aiModel(model).name}` : `No speech found in ${m.name}.`, r.words.length ? 'ok' : 'info');
    return true;
  } catch (e) {
    const msg = (e as Error).message;
    if (msg !== 'Cancelled') toast(`Couldn't transcribe ${m.name}: ${msg.split('\n').pop()}`, 'error');
    return false;
  } finally {
    busy.delete(mediaId);
    void window.veyra.fs.remove(pcm).catch(() => undefined);
  }
}

export function removeTranscript(mediaId: string) {
  act('Delete transcript', (p) => {
    if (p.media[mediaId]) delete p.media[mediaId].transcript;
  });
}

function captionsNow() {
  const seq = activeSequence();
  if (!seq) return null;
  const words = sequenceWords(store.state, seq);
  if (!words.length) {
    toast('No transcribed speech in this sequence. Transcribe its clips in the Transcript panel first.', 'info');
    return null;
  }
  return { seq, caps: buildCaptions(words) };
}

/** Put the sequence's speech on a new Captions track at the top, as editable titles. */
export function createCaptions() {
  const r = captionsNow();
  if (!r) return;
  actSeq('Create captions', (s) => {
    const tr = createTrack('video', s.videoTracks.length);
    tr.name = 'Captions';
    addTrack(s as Sequence, tr);
    placeClips(s as Sequence, captionClips(r.caps, tr.id, s as Draft<Sequence> as Sequence), 'overwrite');
  });
  toast(`Added ${r.caps.length === 1 ? 'a caption' : `${r.caps.length} captions`} on a new Captions track. Edit them like any title.`, 'ok');
}

/** Save the sequence's captions as SRT or WebVTT. */
export async function exportCaptions() {
  const r = captionsNow();
  if (!r) return;
  const path = await window.veyra.dialog.saveFile({
    title: 'Export captions',
    defaultPath: `${r.seq.name}.srt`,
    filters: [
      { name: 'SubRip subtitles', extensions: ['srt'] },
      { name: 'WebVTT subtitles', extensions: ['vtt'] },
    ],
  });
  if (!path) return;
  await window.veyra.fs.writeText(path, /\.vtt$/i.test(path) ? toVtt(r.caps) : toSrt(r.caps));
  toast(`Saved ${r.caps.length === 1 ? '1 caption' : `${r.caps.length} captions`}`, 'ok');
}
