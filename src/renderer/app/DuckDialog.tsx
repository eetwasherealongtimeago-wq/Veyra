/**
 * Duck music under speech: choose which tracks are speech and which are music, how far and how
 * quickly the music goes down, and see the speech and the music's level before applying.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { duckKeys, type DuckOptions } from '@core/duck';
import { evalParam } from '@core/params';
import { FLICKS, formatTimecode, type Time } from '@core/time';
import { sequenceDuration } from '@core/timeline';
import { useProject } from '../state/project';
import { Button, Checkbox, Modal, NumberField, Segmented, Slider } from '../ui/controls';
import { BINS } from '../services/pauses';
import { applyDuck, defaultRoles, removeDuck, speechLevels, speechTimes, type SpeechLevels, type TrackRole } from '../services/duck';

const LOW = -70;
const SPEECH_H = 72;
const MUSIC_H = 40;

export function DuckDialog({ seqId, close }: { seqId: string; close: () => void }) {
  const seq = useProject((p) => p.sequences[seqId]);
  const [roles, setRoles] = useState<Record<string, TrackRole>>(() => defaultRoles(seq));
  const [levels, setLevels] = useState<SpeechLevels | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [amount, setAmount] = useState(-15);
  const [down, setDown] = useState(0.3);
  const [up, setUp] = useState(0.8);
  const [bridge, setBridge] = useState(1);
  const [autoThr, setAutoThr] = useState(true);
  const [thr, setThr] = useState(-40);

  const speechTracks = seq.audioTracks.filter((t) => roles[t.id] === 'speech').map((t) => t.id);
  const musicTracks = seq.audioTracks.filter((t) => roles[t.id] === 'music').map((t) => t.id);
  const speechKey = speechTracks.join(',');

  useEffect(() => {
    let live = true;
    setLevels(null);
    setError(null);
    if (!speechKey) return;
    speechLevels(seqId, speechKey.split(',')).then(
      (l) => {
        if (!live) return;
        setLevels(l);
        setThr(l.auto);
      },
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [seqId, speechKey]);

  const threshold = levels && autoThr ? levels.auto : thr;
  const opts: DuckOptions = { amount, down, up, bridge };
  const speech = useMemo(() => (levels ? speechTimes(levels, threshold, bridge) : []), [levels, threshold, bridge]);
  const dur = sequenceDuration(seq);
  const talking = speech.reduce((s, [a, b]) => s + b - a, 0);
  const ducked = Object.values(seq.clips).some((c) => c.audio?.duck);

  const ready = !!levels && speechTracks.length > 0 && musicTracks.length > 0;
  return (
    <Modal
      title="Duck music under speech"
      onClose={close}
      width={780}
      className="duck-dlg"
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          {ducked && (
            <Button
              onClick={() => {
                close();
                removeDuck(seqId);
              }}
            >
              Remove ducking
            </Button>
          )}
          <Button
            variant="primary"
            disabled={!ready}
            onClick={() => {
              close();
              applyDuck(seqId, musicTracks, speech, opts);
            }}
          >
            Duck music
          </Button>
        </>
      }
    >
      <div className="duck-tracks">
        {seq.audioTracks.map((t) => {
          const names = [...new Set(Object.values(seq.clips).filter((c) => c.trackId === t.id).map((c) => c.name))];
          return (
            <div key={t.id} className="duck-track">
              <span className="duck-track-name">{t.name}</span>
              <span className="duck-track-clips">{names.length ? names.slice(0, 3).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '') : 'Empty'}</span>
              <Segmented<TrackRole>
                value={roles[t.id] ?? 'off'}
                options={[
                  { value: 'speech', label: 'Speech' },
                  { value: 'music', label: 'Music' },
                  { value: 'off', label: 'Leave' },
                ]}
                onChange={(r) => setRoles({ ...roles, [t.id]: r })}
              />
            </div>
          );
        })}
      </div>
      {error ? (
        <p className="form-error">{error}</p>
      ) : !speechTracks.length || !musicTracks.length ? (
        <p className="form-help">Set at least one track to Speech and one to Music.</p>
      ) : !levels ? (
        <div className="scenes-busy">
          <div className="eq-bar">
            <div className="eq-fill indeterminate" />
          </div>
          <span>Reading the speech tracks</span>
        </div>
      ) : (
        <>
          <DuckGraph seqId={seqId} levels={levels} threshold={threshold} speech={speech} opts={opts} />
          <p className="pauses-sum">
            {speech.length ? `Someone speaks ${(talking / FLICKS).toFixed(1)} s of ${(dur / FLICKS).toFixed(1)} s, in ${speech.length} ${speech.length === 1 ? 'stretch' : 'stretches'}; the music goes down ${-amount} dB there.` : 'No speech found with this threshold.'}
          </p>
          <div className="form">
            <label>Lower the music by</label>
            <span className="form-inline">
              <Slider value={-amount} min={3} max={36} defaultValue={15} onChange={(v) => setAmount(-Math.round(v))} style={{ width: 200 }} />
              <span className="tnum pauses-db">{amount} dB</span>
            </span>
            <label>Fade down</label>
            <NumberField value={down} min={0} max={3} step={0.05} precision={2} unit=" s" onChange={setDown} width={72} />
            <label>Fade back up</label>
            <NumberField value={up} min={0} max={5} step={0.05} precision={2} unit=" s" onChange={setUp} width={72} />
            <label>Bridge gaps under</label>
            <NumberField value={bridge} min={0} max={10} step={0.1} precision={1} unit=" s" onChange={setBridge} width={72} />
            <label>Speech above</label>
            <span className="form-inline">
              <Slider value={threshold} min={LOW} max={-10} defaultValue={levels.auto} disabled={autoThr} onChange={(v) => setThr(Math.round(v))} style={{ width: 200 }} />
              <span className="tnum pauses-db">{threshold} dB</span>
              <Checkbox checked={autoThr} onChange={setAutoThr} label="Automatic" />
            </span>
            <span />
            <p className="form-help">The music clips get a ducking curve on top of their own gain and keyframes, shown on their waveforms; running this again replaces it. Moving the music later moves its curve with it, so duck again after big edits.</p>
          </div>
        </>
      )}
    </Modal>
  );
}

function DuckGraph({ seqId, levels, threshold, speech, opts }: { seqId: string; levels: SpeechLevels; threshold: number; speech: [Time, Time][]; opts: DuckOptions }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const rate = useProject((p) => p.sequences[seqId]?.settings.frameRate) ?? { num: 30, den: 1 };
  const N = levels.level.length;
  const span = (N / BINS) * FLICKS;
  const curve = useMemo(() => ({ value: 0, keys: duckKeys(speech, 0, span, opts, FLICKS) }), [speech, span, opts.amount, opts.down, opts.up, opts.bridge]);

  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const H = SPEECH_H + MUSIC_H + 6;
    const dpr = window.devicePixelRatio || 1;
    const W = c.clientWidth;
    c.width = Math.round(W * dpr);
    c.height = Math.round(H * dpr);
    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const y = (db: number) => SPEECH_H - 2 - ((Math.max(LOW, Math.min(0, db)) - LOW) / -LOW) * (SPEECH_H - 6);
    for (const [a, b] of speech) {
      g.fillStyle = 'rgba(255,255,255,0.06)';
      g.fillRect((a / span) * W, 0, Math.max(1, ((b - a) / span) * W), SPEECH_H);
    }
    for (let x = 0; x < W; x++) {
      const i0 = Math.floor((x * N) / W);
      const i1 = Math.max(i0 + 1, Math.floor(((x + 1) * N) / W));
      let v = -Infinity;
      let cov = false;
      for (let i = i0; i < i1 && i < N; i++) {
        if (levels.covered[i]) cov = true;
        v = Math.max(v, levels.level[i]);
      }
      if (!cov) continue;
      g.fillStyle = v > threshold ? '#bdbdbd' : '#5a5a5a';
      g.fillRect(x, y(v), 1, SPEECH_H - 2 - y(v));
    }
    g.strokeStyle = '#f2558e';
    g.setLineDash([4, 3]);
    g.beginPath();
    g.moveTo(0, Math.round(y(threshold)) + 0.5);
    g.lineTo(W, Math.round(y(threshold)) + 0.5);
    g.stroke();
    g.setLineDash([]);
    // Music level: 0 dB at the top of its lane, the ducked level lower.
    const top = SPEECH_H + 6;
    g.fillStyle = '#141414';
    g.fillRect(0, top, W, MUSIC_H);
    g.strokeStyle = '#e6e6e6';
    g.lineWidth = 1.5;
    g.beginPath();
    for (let x = 0; x <= W; x++) {
      const db = evalParam(curve, (x / W) * span, 0);
      const yy = top + 6 + (Math.min(36, -db) / 36) * (MUSIC_H - 12);
      if (x === 0) g.moveTo(x, yy);
      else g.lineTo(x, yy);
    }
    g.stroke();
    if (hover != null) {
      const x = Math.round((hover / span) * W) + 0.5;
      g.strokeStyle = 'rgba(255,255,255,0.35)';
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(x, 0);
      g.lineTo(x, H);
      g.stroke();
    }
  }, [levels, threshold, speech, curve, hover, N, span]);

  return (
    <div className="scenes-graph">
      <div className="scenes-graph-head">
        <span>{hover != null ? `Music at ${evalParam(curve, hover, 0).toFixed(1)} dB` : 'Speech, and the music’s level below it'}</span>
        <span className="tnum">{hover != null ? formatTimecode(hover, rate) : ''}</span>
      </div>
      <canvas
        ref={ref}
        style={{ height: SPEECH_H + MUSIC_H + 6 }}
        onMouseMove={(e) => {
          const r = ref.current!.getBoundingClientRect();
          setHover(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * span);
        }}
        onMouseLeave={() => setHover(null)}
      />
    </div>
  );
}
