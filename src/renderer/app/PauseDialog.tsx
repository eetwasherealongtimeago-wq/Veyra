/**
 * Remove pauses: the level of the checked clips over the sequence, the threshold, and what would
 * be removed, live as the settings change. Click a stretch on the graph to keep it.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { FLICKS, formatTimecode } from '@core/time';
import { sequenceDuration } from '@core/timeline';
import { store } from '../state/project';
import { Button, Checkbox, Modal, NumberField, Slider } from '../ui/controls';
import { analyzePauses, BINS, pauseCuts, removePauses, type PauseAnalysis, type PauseCut } from '../services/pauses';

const LOW = -70;
const GRAPH_H = 96;

const dur = (t: number) => {
  const s = Math.round(t / FLICKS);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export function PauseDialog({ seqId, close }: { seqId: string; close: () => void }) {
  const [a, setA] = useState<PauseAnalysis | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [minPause, setMinPause] = useState(0.8);
  const [keep, setKeep] = useState(0.2);
  const [autoThr, setAutoThr] = useState(true);
  const [thr, setThr] = useState(-40);
  const [fillers, setFillers] = useState(true);
  const [kept, setKept] = useState<Set<number>>(new Set());

  useEffect(() => {
    let live = true;
    analyzePauses(seqId).then(
      (r) => {
        if (!live) return;
        setA(r);
        setThr(r.auto);
      },
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [seqId]);

  const threshold = a && autoThr ? a.auto : thr;
  const cuts = useMemo(() => (a ? pauseCuts(a, { minPause, keep, threshold, fillers: fillers && a.transcribed }) : []), [a, minPause, keep, threshold, fillers]);
  const chosen = cuts.filter((c) => !kept.has(c.start));
  const total = chosen.reduce((s, c) => s + c.end - c.start, 0);
  const seq = store.state.sequences[seqId];
  const length = seq ? sequenceDuration(seq) : 0;
  const nPause = chosen.filter((c) => c.pause).length;
  const nWords = chosen.reduce((s, c) => s + c.fillers.length, 0);

  const apply = () => {
    close();
    removePauses(seqId, chosen);
  };

  return (
    <Modal
      title="Remove pauses"
      onClose={close}
      width={780}
      className="pauses-dlg"
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" onClick={apply} disabled={!chosen.length}>
            {chosen.length ? `Remove ${chosen.length} (${(total / FLICKS).toFixed(1)} s)` : 'Remove'}
          </Button>
        </>
      }
    >
      {error ? (
        <p className="form-error">{error}</p>
      ) : !a ? (
        <div className="scenes-busy">
          <div className="eq-bar">
            <div className="eq-fill indeterminate" />
          </div>
          <span>Reading the audio of the clips</span>
        </div>
      ) : (
        <>
          <LevelGraph a={a} threshold={threshold} cuts={cuts} kept={kept} onToggle={(s) => setKept((k) => (k.has(s) ? new Set([...k].filter((x) => x !== s)) : new Set(k).add(s)))} />
          <p className="pauses-sum">
            {chosen.length ? (
              <>
                {[nPause && `${nPause} ${nPause === 1 ? 'pause' : 'pauses'}`, nWords && `${nWords} filler ${nWords === 1 ? 'word' : 'words'}`].filter(Boolean).join(' and ')}, {(total / FLICKS).toFixed(1)} s shorter:{' '}
                <span className="tnum">
                  {dur(length)} to {dur(length - total)}
                </span>
              </>
            ) : (
              'Nothing to remove with these settings.'
            )}
          </p>
          <div className="form">
            <label>Pauses longer than</label>
            <NumberField value={minPause} min={0.2} max={10} step={0.1} precision={1} unit=" s" onChange={setMinPause} width={72} />
            <label>Keep next to speech</label>
            <NumberField value={keep} min={0} max={1} step={0.05} precision={2} unit=" s" onChange={setKeep} width={72} />
            <label>Quiet below</label>
            <span className="form-inline">
              <Slider value={threshold} min={LOW} max={-10} defaultValue={a.auto} disabled={autoThr} onChange={(v) => setThr(Math.round(v))} style={{ width: 200 }} />
              <span className="tnum pauses-db">{threshold} dB</span>
              <Checkbox checked={autoThr} onChange={setAutoThr} label="Automatic" />
            </span>
            <label>Filler words</label>
            <span>
              <Checkbox checked={fillers && a.transcribed} disabled={!a.transcribed} onChange={setFillers} label="Remove um, uh and similar" />
              {!a.transcribed && <p className="form-help">Transcribe the clips first to find filler words. Whisper writes them out only some of the time.</p>}
            </span>
            <span />
            <p className="form-help">
              Checks {a.selection ? 'the selected' : 'all'} {a.clips === 1 ? 'audio clip' : `${a.clips} audio clips`}. Every unlocked track closes up, so picture and sound stay in sync; lock a track, such as music, to leave it whole. Click a stretch on the graph to keep it.
            </p>
          </div>
        </>
      )}
    </Modal>
  );
}

function LevelGraph({ a, threshold, cuts, kept, onToggle }: { a: PauseAnalysis; threshold: number; cuts: PauseCut[]; kept: Set<number>; onToggle: (start: number) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const N = a.level.length;
  const span = (N / BINS) * FLICKS;
  const rate = store.state.sequences[a.seqId]?.settings.frameRate ?? { num: 30, den: 1 };
  const timeAt = (e: React.MouseEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return a.start + Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * span;
  };

  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    const W = c.clientWidth;
    c.width = Math.round(W * dpr);
    c.height = Math.round(GRAPH_H * dpr);
    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, GRAPH_H);
    const y = (db: number) => GRAPH_H - 2 - ((Math.max(LOW, Math.min(0, db)) - LOW) / -LOW) * (GRAPH_H - 6);
    const xOf = (t: number) => ((t - a.start) / span) * W;
    // Removals behind the level.
    for (const cut of cuts) {
      const x0 = xOf(cut.start);
      const x1 = Math.max(x0 + 1, xOf(cut.end));
      g.fillStyle = kept.has(cut.start) ? 'rgba(255,255,255,0.05)' : 'rgba(242, 85, 142, 0.28)';
      g.fillRect(x0, 0, x1 - x0, GRAPH_H);
    }
    // Level: the loudest bin in each pixel column.
    for (let x = 0; x < W; x++) {
      const i0 = Math.floor((x * N) / W);
      const i1 = Math.max(i0 + 1, Math.floor(((x + 1) * N) / W));
      let v = -Infinity;
      let cov = false;
      for (let i = i0; i < i1 && i < N; i++) {
        if (a.covered[i]) cov = true;
        v = Math.max(v, a.level[i]);
      }
      if (!cov) continue;
      g.fillStyle = v > threshold ? '#bdbdbd' : '#5a5a5a';
      g.fillRect(x, y(v), 1, GRAPH_H - 2 - y(v));
    }
    g.strokeStyle = '#f2558e';
    g.setLineDash([4, 3]);
    g.beginPath();
    g.moveTo(0, Math.round(y(threshold)) + 0.5);
    g.lineTo(W, Math.round(y(threshold)) + 0.5);
    g.stroke();
    g.setLineDash([]);
    if (hover != null) {
      const x = Math.round(xOf(hover)) + 0.5;
      g.strokeStyle = 'rgba(255,255,255,0.35)';
      g.beginPath();
      g.moveTo(x, 0);
      g.lineTo(x, GRAPH_H);
      g.stroke();
    }
  }, [a, threshold, cuts, kept, hover, N, span]);

  const at = hover != null ? cuts.find((c) => c.start <= hover && c.end > hover) : undefined;
  return (
    <div className="scenes-graph">
      <div className="scenes-graph-head">
        <span>{at ? (kept.has(at.start) ? 'Kept' : at.fillers.length ? `Removes ${at.fillers.map((f) => `“${f}”`).join(', ')}${at.pause ? ' and a pause' : ''}` : `Removes a ${((at.end - at.start) / FLICKS).toFixed(1)} s pause`) : 'Level of the clips'}</span>
        <span className="tnum">{hover != null ? formatTimecode(hover, rate) : ''}</span>
      </div>
      <canvas
        ref={ref}
        style={{ height: GRAPH_H }}
        onMouseMove={(e) => setHover(timeAt(e))}
        onMouseLeave={() => setHover(null)}
        onClick={(e) => {
          const t = timeAt(e);
          const hit = cuts.find((c) => c.start <= t && c.end > t);
          if (hit) onToggle(hit.start);
        }}
      />
    </div>
  );
}
