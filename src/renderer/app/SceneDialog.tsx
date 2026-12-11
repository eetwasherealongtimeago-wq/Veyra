/**
 * Detect scenes: analyze a clip (or a file in the media pool), show how much the picture changes
 * frame by frame with the cut threshold, and the first frame of every scene. Changes can be
 * skipped or added by hand before the clip is cut or the changes are marked.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { sourceColor } from '@core/hdr';
import { detectCuts, thresholdFor } from '@core/scenes';
import { formatTimecode } from '@core/time';
import { thumbnails } from '@engine/analysis';
import { store } from '../state/project';
import { Button, Modal, Slider, cx } from '../ui/controls';
import { analyzeScenes, cutAtScenes, cutTimes, markScenes, targetMedia, targetName, type SceneAnalysis, type SceneTarget } from '../services/scenes';

/** Scores drawn up to this; a clear cut is usually well above. */
const GRAPH_MAX = 3;
const GRAPH_H = 88;

export function SceneDialog({ target, close }: { target: SceneTarget; close: () => void }) {
  const [a, setA] = useState<SceneAnalysis | null>(null);
  const [progress, setProgress] = useState<{ p: number; detail: string }>({ p: 0, detail: 'Starting' });
  const [error, setError] = useState<string | null>(null);
  const [sens, setSens] = useState(50);
  const [manual, setManual] = useState<Set<number>>(new Set());
  const [skipped, setSkipped] = useState<Set<number>>(new Set());
  const name = targetName(target);

  useEffect(() => {
    const ac = new AbortController();
    analyzeScenes(target, (p, detail) => setProgress({ p, detail }), ac.signal).then(setA, (e: Error) => {
      if (!ac.signal.aborted) setError(e.message);
    });
    return () => ac.abort();
  }, [target]);

  const minGap = a ? Math.max(4, Math.round(a.fps * 0.5)) : 1;
  const threshold = thresholdFor(sens / 100);
  const auto = useMemo(() => (a ? detectCuts(a.changes, a.scores, threshold, minGap) : []), [a, threshold, minGap]);
  const all = useMemo(() => [...new Set([...auto, ...manual])].sort((x, y) => x - y), [auto, manual]);
  const active = all.filter((f) => !skipped.has(f));

  // Timecodes in the clip's sequence, or in the file.
  const tc = (f: number) => {
    if (!a) return '';
    const seq = target.kind === 'clip' ? store.state.sequences[target.seqId] : null;
    const rate = seq ? seq.settings.frameRate : targetMedia(target)?.video?.frameRate;
    const t = cutTimes(target, a, [f])[0] ?? (target.kind === 'clip' ? (seq?.clips[target.clipId]?.start ?? 0) : 0);
    return rate ? formatTimecode(t, rate) : '';
  };

  const toggle = (f: number) => {
    if (manual.has(f)) {
      const m = new Set(manual);
      m.delete(f);
      setManual(m);
      return;
    }
    const s = new Set(skipped);
    if (s.has(f)) s.delete(f);
    else s.add(f);
    setSkipped(s);
  };

  const apply = (how: 'cut' | 'mark') => {
    if (!a) return;
    const times = cutTimes(target, a, active);
    close();
    if (how === 'cut' && target.kind === 'clip') cutAtScenes(target, times);
    else markScenes(target, times);
  };

  const n = active.length;
  const footer = (
    <>
      <Button variant="ghost" onClick={close}>
        Cancel
      </Button>
      {target.kind === 'clip' ? (
        <>
          <Button onClick={() => apply('mark')} disabled={!a || !n}>
            Add markers
          </Button>
          <Button variant="primary" onClick={() => apply('cut')} disabled={!a || !n}>
            {n ? `Cut at ${n} scene ${n === 1 ? 'change' : 'changes'}` : 'Cut at scene changes'}
          </Button>
        </>
      ) : (
        <Button variant="primary" onClick={() => apply('mark')} disabled={!a || !n}>
          {n ? `Add ${n} ${n === 1 ? 'marker' : 'markers'}` : 'Add markers'}
        </Button>
      )}
    </>
  );

  return (
    <Modal title={`Detect scenes in ${name}`} onClose={close} width={780} className="scenes-dlg" footer={footer}>
      {error ? (
        <p className="form-error">Couldn’t analyze {name}: {error}</p>
      ) : !a ? (
        <div className="scenes-busy">
          <div className="eq-bar">
            <div className="eq-fill" style={{ width: `${Math.round(progress.p * 100)}%` }} />
          </div>
          <span className="tnum">{progress.detail}</span>
        </div>
      ) : (
        <>
          <ChangeGraph a={a} threshold={threshold} cuts={all} skipped={skipped} minGap={minGap} tc={tc} onToggle={toggle} onAdd={(f) => setManual(new Set(manual).add(f))} />
          <div className="scenes-bar">
            <label>Sensitivity</label>
            <Slider value={sens} min={0} max={100} defaultValue={50} onChange={(v) => setSens(Math.round(v))} style={{ width: 200 }} />
            <span className="scenes-sens tnum">{sens < 25 ? 'Only clear cuts' : sens > 75 ? 'Subtle changes too' : 'Normal'}</span>
            <span className="scenes-count">
              {n + 1} {n ? 'scenes' : 'scene'}
              {skipped.size ? `, ${[...skipped].filter((f) => all.includes(f)).length} skipped` : ''}
            </span>
          </div>
          <SceneStrip a={a} target={target} starts={all} skipped={skipped} tc={tc} onToggle={toggle} />
          <p className="form-help">
            Click a scene to skip its cut, or click the graph to add one where the picture changes. Finds cuts between shots; dissolves and fades aren’t cuts and stay in one scene.
          </p>
        </>
      )}
    </Modal>
  );
}

function ChangeGraph({ a, threshold, cuts, skipped, minGap, tc, onToggle, onAdd }: { a: SceneAnalysis; threshold: number; cuts: number[]; skipped: Set<number>; minGap: number; tc: (f: number) => string; onToggle: (f: number) => void; onAdd: (f: number) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const N = a.scores.length;
  const frameAt = (e: React.MouseEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return Math.max(1, Math.min(N - 1, Math.round(((e.clientX - r.left) / r.width) * N)));
  };
  const near = (f: number, e: React.MouseEvent) => {
    const px = ref.current!.getBoundingClientRect().width;
    const tol = Math.max(1, Math.round((4 * N) / px));
    return cuts.find((c) => Math.abs(c - f) <= tol) ?? null;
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
    const y = (v: number) => GRAPH_H - 4 - (Math.min(v, GRAPH_MAX) / GRAPH_MAX) * (GRAPH_H - 14);
    // Bars: the highest score in each pixel column, light where a cut is (a flash can rise above
    // the line and still not be one).
    const cols = Math.max(1, Math.floor(W));
    const cutSet = new Set(cuts.filter((f) => !skipped.has(f)));
    for (let x = 0; x < cols; x++) {
      const f0 = Math.floor((x * N) / cols);
      const f1 = Math.max(f0 + 1, Math.floor(((x + 1) * N) / cols));
      let v = 0;
      let cut = false;
      for (let f = f0; f < f1 && f < N; f++) {
        v = Math.max(v, a.scores[f]);
        cut ||= cutSet.has(f);
      }
      if (v <= 0) continue;
      g.fillStyle = cut ? '#bdbdbd' : '#555555';
      g.fillRect(x, y(v), 1, GRAPH_H - 4 - y(v));
    }
    // Threshold.
    g.strokeStyle = '#f2558e';
    g.setLineDash([4, 3]);
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(0, Math.round(y(threshold)) + 0.5);
    g.lineTo(W, Math.round(y(threshold)) + 0.5);
    g.stroke();
    g.setLineDash([]);
    // Cuts along the top.
    for (const f of cuts) {
      const x = Math.round((f / N) * W) + 0.5;
      g.fillStyle = skipped.has(f) ? '#555555' : '#f2f2f2';
      g.beginPath();
      g.moveTo(x - 4, 0);
      g.lineTo(x + 4, 0);
      g.lineTo(x, 6);
      g.fill();
    }
    if (hover != null) {
      const x = Math.round((hover / N) * W) + 0.5;
      g.strokeStyle = 'rgba(255,255,255,0.35)';
      g.beginPath();
      g.moveTo(x, 0);
      g.lineTo(x, GRAPH_H);
      g.stroke();
    }
  }, [a, threshold, cuts, skipped, hover, N]);

  return (
    <div className="scenes-graph">
      <div className="scenes-graph-head">
        <span>Change between frames</span>
        <span className="tnum">{hover != null ? tc(hover) : ''}</span>
      </div>
      <canvas
        ref={ref}
        style={{ height: GRAPH_H }}
        onMouseMove={(e) => setHover(frameAt(e))}
        onMouseLeave={() => setHover(null)}
        onClick={(e) => {
          const f = frameAt(e);
          const hit = near(f, e);
          if (hit != null) return onToggle(hit);
          // Add at the biggest change near the click.
          const r = Math.max(1, Math.round(minGap / 2));
          let best = f;
          for (let k = Math.max(1, f - r); k <= Math.min(N - 1, f + r); k++) if (a.changes.back1[k] > a.changes.back1[best]) best = k;
          onAdd(best);
        }}
      />
    </div>
  );
}

function SceneStrip({ a, target, starts, skipped, tc, onToggle }: { a: SceneAnalysis; target: SceneTarget; starts: number[]; skipped: Set<number>; tc: (f: number) => string; onToggle: (f: number) => void }) {
  const [urls, setUrls] = useState<Map<number, string>>(new Map());
  const asked = useRef(new Set<number>());
  const made = useRef<string[]>([]);
  useEffect(() => () => made.current.forEach((u) => URL.revokeObjectURL(u)), []);
  useEffect(() => {
    const want = [0, ...starts].filter((f) => !asked.current.has(f));
    if (!want.length) return;
    const id = setTimeout(() => {
      want.forEach((f) => asked.current.add(f));
      const byTime = new Map(want.map((f) => [Number(((a.first + f + 0.5) / a.fps).toFixed(4)), f]));
      const m = targetMedia(target);
      void thumbnails(
        a.path,
        [...byTime.keys()],
        126,
        (t, bmp) => {
          const f = byTime.get(Number(t.toFixed(4))) ?? [...byTime.entries()].reduce((b, e) => (Math.abs(e[0] - t) < Math.abs(b[0] - t) ? e : b))[1];
          const c = new OffscreenCanvas(bmp.width, bmp.height);
          c.getContext('2d')!.drawImage(bmp, 0, 0);
          bmp.close();
          void c.convertToBlob({ type: 'image/jpeg', quality: 0.8 }).then((b) => {
            const u = URL.createObjectURL(b);
            made.current.push(u);
            setUrls((prev) => new Map(prev).set(f, u));
          });
        },
        m?.video ? sourceColor(m.video) : undefined,
      ).catch(() => {});
    }, 150);
    return () => clearTimeout(id);
  }, [starts, a, target]);

  let scene = 1;
  return (
    <div className="scenes-strip">
      {[0, ...starts].map((f) => {
        const skip = skipped.has(f);
        const label = f === 0 ? 'Scene 1' : skip ? 'Skipped' : `Scene ${++scene}`;
        return (
          <button key={f} className={cx('scene-card', skip && 'skipped')} disabled={f === 0} onClick={() => onToggle(f)} title={f === 0 ? 'Where the clip starts' : skip ? 'Cut here after all' : 'Skip this cut: the scene joins the one before'}>
            <span className="scene-thumb">{urls.get(f) ? <img src={urls.get(f)} alt="" /> : null}</span>
            <span className="scene-label">
              <span>{label}</span>
              <span className="tnum">{tc(f)}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
