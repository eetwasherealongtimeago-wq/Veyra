/**
 * Transcript of the clip in the source viewer: words follow playback, a click seeks, a drag
 * selects a passage to mark or edit into the timeline. Captions for the whole sequence come
 * from the transcripts of its clips.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { TranscriptWord } from '@core/model';
import { FLICKS, formatTimecode } from '@core/time';
import { pauseAfter } from '@core/captions';
import { aiModel } from '@shared/ai';
import { useProject } from '../state/project';
import { toast, useEditor } from '../state/editor';
import { setSettings, useSettings } from '../state/settings';
import { source } from '../services/transport';
import * as E from '../services/edit';
import { WHISPER, LANGUAGES, transcribeMedia, isTranscribing, removeTranscript, createCaptions, exportCaptions } from '../services/transcribe';
import { mb } from '../services/ai';
import { Button, Empty, Select, IconButton, contextMenu, cx } from '../ui/controls';
import { Icon } from '../ui/Icon';

/** Index of the word playing at t (the last word that started), or -1. */
function wordAt(words: TranscriptWord[], t: number): number {
  let lo = 0;
  let hi = words.length - 1;
  let r = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (words[mid].t <= t) {
      r = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return r >= 0 && t < words[r].end + 0.5 * FLICKS ? r : -1;
}

/** Paragraphs break at long pauses, or after a sentence once a paragraph is long. */
function paragraphs(words: TranscriptWord[]): [number, number][] {
  const out: [number, number][] = [];
  let start = 0;
  let chars = 0;
  for (let i = 0; i < words.length; i++) {
    chars += words[i].text.length + 1;
    const next = words[i + 1];
    if (!next) break;
    if (pauseAfter(words[i], next) > 1.2 * FLICKS || (chars > 280 && /[.?!]$/.test(words[i].text))) {
      out.push([start, i + 1]);
      start = i + 1;
      chars = 0;
    }
  }
  if (words.length) out.push([start, words.length]);
  return out;
}

export function TranscriptPanel({ tabs }: { tabs: ReactNode }) {
  const mediaId = useEditor((s) => s.source.mediaId);
  const media = useProject((p) => (mediaId ? p.media[mediaId] : undefined));
  const words = media?.transcript?.words;
  const cur = useEditor((s) => (words ? wordAt(words, s.source.t) : -1));
  const model = useSettings((s) => s.transcribeModel);
  const language = useSettings((s) => s.transcribeLanguage);
  const [sel, setSel] = useState<[number, number] | null>(null);
  const [query, setQuery] = useState('');
  const [hit, setHit] = useState(0);
  const [running, setRunning] = useState(false);
  const anchor = useRef<number | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  useEffect(() => setSel(null), [mediaId, words]);

  const paras = useMemo(() => (words ? paragraphs(words) : []), [words]);
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q || !words) return [];
    const parts = q.split(/\s+/);
    const res: number[] = [];
    const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');
    for (let i = 0; i + parts.length <= words.length; i++) if (parts.every((p, k) => norm(words[i + k].text).startsWith(norm(p)) && (k === parts.length - 1 || norm(words[i + k].text) === norm(p)))) res.push(i);
    return res.map((i) => [i, i + parts.length] as [number, number]);
  }, [query, words]);
  const matchSet = useMemo(() => {
    const s = new Set<number>();
    for (const [a, b] of matches) for (let i = a; i < b; i++) s.add(i);
    return s;
  }, [matches]);

  // Keep the current word in view while playing, unless the user scrolled away.
  useEffect(() => {
    if (cur < 0 || !following.current || !body.current) return;
    const el = body.current.querySelector<HTMLElement>(`[data-w="${cur}"]`);
    if (!el) return;
    const b = body.current.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (r.top < b.top + 8 || r.bottom > b.bottom - 8) body.current.scrollTop += r.top - b.top - b.height / 3;
  }, [cur]);

  const rate = media?.video?.frameRate ?? { num: 30, den: 1 };
  const seek = (i: number) => {
    if (!words || !media) return;
    following.current = true;
    source.seek(words[i].t);
  };
  const goHit = (n: number) => {
    if (!matches.length) return;
    const k = ((n % matches.length) + matches.length) % matches.length;
    setHit(k);
    setSel(matches[k]);
    seek(matches[k][0]);
  };
  /** Mark the selected words as the source In and Out, so edits use just that passage. */
  const markSelection = () => {
    if (!sel || !words || !mediaId) return false;
    const a = words[sel[0]].t;
    const b = words[sel[1] - 1].end;
    E.markInOutAt('source', a, b);
    return true;
  };
  const transcribe = async (with_ = model) => {
    if (!mediaId) return;
    setRunning(true);
    try {
      await transcribeMedia(mediaId, with_, language);
    } finally {
      setRunning(false);
    }
  };

  const head = (
    <div className="panel-head">
      {tabs}
      <span className="grow" />
      <IconButton
        icon="more"
        tip="Captions and transcript options"
        onClick={(e) =>
          contextMenu(e, [
            { label: 'Create captions for the sequence', run: createCaptions },
            { label: 'Export captions…', run: () => void exportCaptions() },
            { separator: true },
            {
              label: 'Transcribe again',
              disabled: !words || running,
              submenu: WHISPER.map((id) => ({ label: `With ${aiModel(id).name}`, checked: id === media?.transcript?.model, run: () => { setSettings({ transcribeModel: id }); void transcribe(id); } })),
            },
            { separator: true },
            { label: 'Copy transcript text', disabled: !words?.length, run: () => void navigator.clipboard.writeText(words!.map((w) => w.text).join(' ')) },
            { label: 'Delete transcript', disabled: !words, run: () => mediaId && removeTranscript(mediaId) },
          ])
        }
      />
    </div>
  );
  const controls = (
    <div className="tx-controls">
      <Select value={model} options={WHISPER.map((id) => ({ value: id, label: `${aiModel(id).name} (${mb(aiModel(id).size)})` }))} onChange={(v) => setSettings({ transcribeModel: v })} title="Speech recognition model" />
      <Select value={language} options={LANGUAGES} onChange={(v) => setSettings({ transcribeLanguage: v })} title="Spoken language" />
      <Button small variant="primary" disabled={running || (!!mediaId && isTranscribing(mediaId))} onClick={() => void transcribe()}>
        {running ? 'Transcribing…' : 'Transcribe'}
      </Button>
    </div>
  );

  if (!media)
    return (
      <div className="panel transcript">
        {head}
        <Empty icon="text" title="No clip in the source viewer">
          Open a clip in the source viewer to see its transcript or create one. Transcription runs on this computer.
        </Empty>
      </div>
    );
  if (!media.audio)
    return (
      <div className="panel transcript">
        {head}
        <Empty icon="text" title={`${media.name} has no audio`}>
          Only clips with sound can be transcribed.
        </Empty>
      </div>
    );
  if (!words)
    return (
      <div className="panel transcript">
        {head}
        <div className="tx-start">
          <div className="empty-title">{media.name}</div>
          <p className="form-help">Turn the speech in this clip into text with word timings, to find moments by searching, edit by selecting words and make captions. {aiModel(model).summary}</p>
          {controls}
        </div>
      </div>
    );

  const selDur = sel ? (words[sel[1] - 1].end - words[sel[0]].t) / FLICKS : 0;
  return (
    <div className="panel transcript">
      {head}
      <div className="tx-bar">
        <div className="pool-search grow">
          <Icon name="search" size={14} />
          <input
            className="field"
            placeholder="Search transcript"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setHit(0);
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') goHit(e.shiftKey ? hit - 1 : matches.length && sel && matches[hit]?.[0] === sel[0] ? hit + 1 : hit);
              if (e.key === 'Escape') setQuery('');
            }}
            spellCheck={false}
          />
        </div>
        {query && <span className="muted tnum tx-hits">{matches.length ? `${hit + 1} of ${matches.length}` : 'No matches'}</span>}
        {query && <IconButton icon="chevronUp" tip="Previous match" disabled={!matches.length} onClick={() => goHit(hit - 1)} />}
        {query && <IconButton icon="chevronDown" tip="Next match" disabled={!matches.length} onClick={() => goHit(hit + 1)} />}
      </div>
      <div
        className="tx-body"
        ref={body}
        tabIndex={-1}
        onWheel={() => (following.current = false)}
        onMouseDown={(e) => {
          if (!(e.target as HTMLElement).closest('.tx-w, .tx-time')) setSel(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && sel) {
            e.stopPropagation();
            setSel(null);
          }
        }}
        onMouseUp={() => (anchor.current = null)}
        onMouseLeave={() => (anchor.current = null)}
      >
        {paras.map(([a, b]) => (
          <p key={a} className="tx-para">
            <button type="button" className="tx-time tnum" onClick={() => seek(a)}>
              {formatTimecode(words[a].t, rate)}
            </button>
            <span className="tx-text">
              {words.slice(a, b).map((w, k) => {
                const i = a + k;
                const inSel = sel && i >= sel[0] && i < sel[1];
                return (
                  <span
                    key={i}
                    data-w={i}
                    className={cx('tx-w', i === cur && 'cur', inSel && 'sel', matchSet.has(i) && 'hit')}
                    onMouseDown={(e) => {
                      if (e.button !== 0) return;
                      e.preventDefault();
                      if (e.shiftKey && sel) {
                        setSel([Math.min(sel[0], i), Math.max(sel[1], i + 1)]);
                        return;
                      }
                      anchor.current = i;
                      setSel(null);
                    }}
                    onMouseEnter={() => {
                      if (anchor.current != null && anchor.current !== i) setSel([Math.min(anchor.current, i), Math.max(anchor.current, i) + 1]);
                    }}
                    onMouseUp={() => {
                      if (anchor.current === i) seek(i);
                      anchor.current = null;
                    }}
                  >
                    {w.text}{' '}
                  </span>
                );
              })}
            </span>
          </p>
        ))}
      </div>
      {sel ? (
        <div className="tx-foot">
          <span className="muted tnum grow">
            {sel[1] - sel[0]} {sel[1] - sel[0] === 1 ? 'word' : 'words'}, {selDur.toFixed(1)} s
          </span>
          <Button small onClick={() => markSelection() && toast('Marked the selected words as In and Out')}>
            Mark in and out
          </Button>
          <Button
            small
            onClick={() => {
              if (markSelection()) E.editMedia([media.id], 'insert');
            }}
          >
            Insert
          </Button>
          <Button
            small
            onClick={() => {
              if (markSelection()) E.editMedia([media.id], 'overwrite');
            }}
          >
            Overwrite
          </Button>
        </div>
      ) : (
        <div className="tx-foot">
          <span className="muted grow">
            {words.length} words, {aiModel(media.transcript!.model as never)?.name ?? media.transcript!.model}
          </span>
          <Button small onClick={createCaptions}>
            Create captions
          </Button>
        </div>
      )}
    </div>
  );
}
