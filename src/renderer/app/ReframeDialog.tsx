/**
 * Smart reframe: a new sequence in another shape whose clips follow their subject, or the
 * selected clips reframed where they are.
 */
import { useEffect, useRef, useState } from 'react';
import { useProject } from '../state/project';
import { Button, Modal, Segmented, Slider, TextField } from '../ui/controls';
import { ASPECTS, reframable, reframedSize, runReframe, type AspectId } from '../services/reframe';

export function ReframeDialog({ seqId, clipIds, close }: { seqId: string; clipIds?: string[]; close: () => void }) {
  const seq = useProject((p) => p.sequences[seqId]);
  const W = seq?.settings.width ?? 1920;
  const H = seq?.settings.height ?? 1080;
  const [aspect, setAspect] = useState<AspectId>(W >= H ? '9:16' : '16:9');
  const [name, setName] = useState('');
  const [mode, setMode] = useState<'follow' | 'steady'>('follow');
  const [smooth, setSmooth] = useState(1);
  const [busy, setBusy] = useState<{ done: number; total: number; p: number; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ac = useRef<AbortController | null>(null);
  useEffect(() => () => ac.current?.abort(), []);
  if (!seq) return null;
  const inPlace = !!clipIds;
  const clips = reframable(seq, clipIds);
  const size = inPlace ? { width: W, height: H } : reframedSize(W, H, aspect);
  const newName = name.trim() || `${seq.name} ${aspect}`;

  const start = async () => {
    setError(null);
    ac.current = new AbortController();
    setBusy({ done: 0, total: clips.length, p: 0, name: clips[0]?.name ?? '' });
    try {
      const r = await runReframe({ seqId, aspect: inPlace ? null : aspect, clipIds, name: newName, options: { mode, smooth } }, (done, total, p, n) => setBusy({ done, total, p, name: n }), ac.current.signal);
      if (r) close();
      else setBusy(null);
    } catch (e) {
      setBusy(null);
      setError((e as Error).message);
    }
  };

  const overall = busy ? (busy.done + busy.p) / Math.max(1, busy.total) : 0;
  return (
    <Modal
      title={inPlace ? 'Smart reframe' : 'Reframe sequence'}
      onClose={() => {
        ac.current?.abort();
        close();
      }}
      width={560}
      className="reframe-dlg"
      closeOnBackdrop={!busy}
      footer={
        <>
          <Button
            variant="ghost"
            onClick={() => {
              ac.current?.abort();
              if (!busy) close();
            }}
          >
            {busy ? 'Stop' : 'Cancel'}
          </Button>
          <Button variant="primary" onClick={() => void start()} disabled={!!busy || !clips.length}>
            {inPlace ? `Reframe ${clips.length === 1 ? 'clip' : `${clips.length} clips`}` : 'Create sequence'}
          </Button>
        </>
      }
    >
      <div className="form" inert={!!busy}>
        {!inPlace && (
          <>
            <label>Shape</label>
            <span className="form-inline">
              <Segmented<AspectId> value={aspect} options={ASPECTS.map((a) => ({ value: a.id, label: a.label, tip: a.note }))} onChange={setAspect} />
              <span className="tnum muted">
                {size.width} × {size.height}
              </span>
            </span>
            <label>Name</label>
            <TextField value={name} placeholder={`${seq.name} ${aspect}`} onCommit={setName} />
          </>
        )}
        <label>Framing</label>
        <Segmented<'follow' | 'steady'>
          value={mode}
          options={[
            { value: 'follow', label: 'Follow the subject' },
            { value: 'steady', label: 'Hold each shot' },
          ]}
          onChange={setMode}
        />
        {mode === 'follow' && (
          <>
            <label>Camera moves</label>
            <span className="form-inline">
              <Slider value={smooth} min={0.2} max={3} defaultValue={1} step={0.1} onChange={(v) => setSmooth(Math.round(v * 10) / 10)} style={{ width: 200, flex: 'none' }} />
              <span className="muted">{smooth < 0.6 ? 'Quick' : smooth > 1.8 ? 'Slow and steady' : 'Natural'}</span>
            </span>
          </>
        )}
        <span />
        <p className="form-help">
          {inPlace ? `Reframes ${clips.length === 1 ? 'the selected clip' : `${clips.length} selected clips`} for this ${W} × ${H} frame.` : `Makes a ${aspect} copy of ${seq.name}; the original stays as it is.`} Clips fill the frame and get position keyframes you can adjust, and where a clip cuts to another shot the framing cuts too. The subject is found on this computer; without a GPU it finds people best. Titles and graphics stay where they are.
        </p>
      </div>
      {busy && (
        <div className="scenes-busy">
          <div className="eq-bar">
            <div className="eq-fill" style={{ width: `${Math.round(overall * 100)}%` }} />
          </div>
          <span>
            Clip {Math.min(busy.total, busy.done + 1)} of {busy.total}: {busy.name}
          </span>
        </div>
      )}
      {error && <p className="form-error">Couldn’t reframe: {error}</p>}
    </Modal>
  );
}
