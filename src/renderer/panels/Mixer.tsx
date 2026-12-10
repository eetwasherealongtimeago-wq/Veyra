/** Audio mixer: per-track faders, pan, mute/solo, meters; master with loudness. */
import { useEffect, useRef, useState } from 'react';
import type { Sequence, Track } from '@core/model';
import { gainToDb } from '@core/params';
import { act, actSeq, useSequence } from '../state/project';
import { program } from '../services/transport';
import { createEffect, EFFECTS, EFFECT_MAP } from '@core/effects';
import { cx, IconButton, NumberField, showMenu } from '../ui/controls';
import { drawMeter } from './Meters';

const MIN_DB = -60;
const FADER_MAX = 12;
// fader travel: more resolution near 0 dB
const dbToPos = (db: number) => (db <= MIN_DB ? 0 : Math.pow((db - MIN_DB) / (FADER_MAX - MIN_DB), 2.2));
const posToDb = (p: number) => (p <= 0.001 ? -Infinity : MIN_DB + Math.pow(p, 1 / 2.2) * (FADER_MAX - MIN_DB));

export function Mixer() {
  const seq = useSequence();
  const [levels, setLevels] = useState<{ tracks: Record<string, number>; master: [number, number]; lufs: { m: number; s: number; i: number; tp: number } | null }>({ tracks: {}, master: [0, 0], lufs: null });
  useEffect(() => {
    let raf = 0;
    let last = 0;
    const loop = (t: number) => {
      raf = requestAnimationFrame(loop);
      if (t - last < 33) return;
      last = t;
      if (!program.hasAudio()) return;
      const m = program.audio.meters();
      setLevels({ tracks: program.playing ? m.tracks : {}, master: program.playing ? m.master.peak : [0, 0], lufs: m.loudness ? { m: m.loudness.momentary, s: m.loudness.short, i: m.loudness.integrated, tp: m.loudness.peak } : null });
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);
  if (!seq)
    return (
      <div className="panel mixer">
        <div className="panel-head">
          <span className="panel-title">Mixer</span>
        </div>
        <div className="viewer-empty">Open a sequence to mix its audio.</div>
      </div>
    );
  return (
    <div className="panel mixer">
      <div className="panel-head">
        <span className="panel-title">Mixer</span>
        <span className="grow" />
        <Loudness seq={seq} lufs={levels.lufs} />
      </div>
      <div className="strips">
        {seq.audioTracks.map((t, i) => (
          <Strip key={t.id} seq={seq} track={t} name={`A${i + 1}`} level={levels.tracks[t.id] ?? 0} />
        ))}
        <MasterStrip seq={seq} level={levels.master} />
      </div>
    </div>
  );
}

function Loudness({ seq, lufs }: { seq: Sequence; lufs: { m: number; s: number; i: number; tp: number } | null }) {
  const f = (v: number | undefined) => (v == null || !Number.isFinite(v) || v < -70 ? '–' : v.toFixed(1).replace('-', '−'));
  const target = seq.master.loudnessTarget;
  const off = lufs && Number.isFinite(lufs.i) && lufs.i > -70 ? lufs.i - target : null;
  return (
    <div className="lufs tnum" data-tip={`Loudness (ITU-R BS.1770). Integrated is measured since playback started. Target ${target} LUFS.`}>
      <span>M {f(lufs?.m)}</span>
      <span>S {f(lufs?.s)}</span>
      <span className={cx(off != null && Math.abs(off) > 1 && 'warn')}>I {f(lufs?.i)} LUFS</span>
      <span className={cx(lufs && lufs.tp > -1 && 'warn')}>TP {f(lufs?.tp)} dB</span>
    </div>
  );
}

function Fader({ db, onChange, label }: { db: number; onChange: (db: number) => void; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const pos = dbToPos(db);
  return (
    <div
      ref={ref}
      className="fader"
      role="slider"
      aria-label={label}
      aria-valuenow={db}
      tabIndex={0}
      onDoubleClick={() => onChange(0)}
      onKeyDown={(e) => {
        if (e.key === 'ArrowUp') onChange(Math.min(FADER_MAX, (Number.isFinite(db) ? db : MIN_DB) + (e.shiftKey ? 0.1 : 1)));
        else if (e.key === 'ArrowDown') onChange(Math.max(MIN_DB - 1, db - (e.shiftKey ? 0.1 : 1)));
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
      onPointerDown={(e) => {
        if (e.detail > 1) return;
        const el = ref.current!;
        el.setPointerCapture(e.pointerId);
        const r = el.getBoundingClientRect();
        const y0 = e.clientY;
        const p0 = pos;
        const g = `fader-${label}-${Date.now()}`;
        const mv = (ev: PointerEvent) => {
          const scale = ev.shiftKey ? 0.15 : 1;
          const p = Math.max(0, Math.min(1, p0 - ((ev.clientY - y0) / r.height) * scale));
          const v = posToDb(p);
          onChange(Number.isFinite(v) ? Math.round(v * 10) / 10 : MIN_DB - 1);
          void g;
        };
        const up = () => {
          el.removeEventListener('pointermove', mv);
          el.removeEventListener('pointerup', up);
        };
        el.addEventListener('pointermove', mv);
        el.addEventListener('pointerup', up);
      }}
    >
      <div className="fader-track" />
      {[12, 6, 0, -6, -12, -24, -40].map((m) => (
        <span key={m} className="fader-mark tnum" style={{ bottom: `${dbToPos(m) * 100}%` }}>
          {m > 0 ? `+${m}` : m}
        </span>
      ))}
      <div className="fader-cap" style={{ bottom: `${pos * 100}%` }} />
    </div>
  );
}

function Meter({ peaks }: { peaks: number[] }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const hold = useRef<number[]>([]);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    const W = c.clientWidth;
    const H = c.clientHeight;
    c.width = Math.round(W * dpr);
    c.height = Math.round(H * dpr);
    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const n = peaks.length;
    const bw = Math.floor((W - (n - 1)) / n);
    peaks.forEach((p, i) => {
      const db = p > 0 ? gainToDb(p) : -100;
      hold.current[i] = Math.max(db, (hold.current[i] ?? -100) - 0.4);
      drawMeter(g, i * (bw + 1), 0, bw, H, db, -100, hold.current[i]);
    });
  });
  return <canvas ref={ref} className="strip-meter" />;
}

function Strip({ seq, track, name, level }: { seq: Sequence; track: Track; name: string; level: number }) {
  const upd = (label: string, fn: (t: Track) => void, gesture?: string) =>
    act(
      label,
      (p) => {
        const t = p.sequences[seq.id].audioTracks.find((x) => x.id === track.id);
        if (t) fn(t as Track);
      },
      gesture ? { gesture } : {},
    );
  return (
    <div className={cx('strip', track.muted && 'muted')}>
      <div className="strip-name" title={track.name}>
        <b>{name}</b> {/^[VA]\d+$/.test(track.name) ? '' : track.name}
      </div>
      <FxSlots seq={seq} track={track} />
      <div className="strip-pan">
        <NumberField value={track.pan * 100} min={-100} max={100} step={1} format={(v) => (Math.round(v) === 0 ? 'C' : v < 0 ? `L${Math.round(-v)}` : `R${Math.round(v)}`)} onChange={(v) => upd('Track pan', (t) => void (t.pan = Math.round(v) / 100), `pan-${track.id}`)} defaultValue={0} title="Pan" width={52} />
      </div>
      <div className="strip-body">
        <Fader db={track.volume} label={name} onChange={(v) => upd('Track volume', (t) => void (t.volume = v), `vol-${track.id}`)} />
        <Meter peaks={[level]} />
      </div>
      <div className="strip-db tnum">{track.volume <= MIN_DB ? '−∞' : `${track.volume > 0 ? '+' : ''}${track.volume.toFixed(1)}`} dB</div>
      <div className="strip-btns">
        <button type="button" className={cx('tl-ms', track.muted && 'on mute')} onClick={() => upd(track.muted ? 'Unmute' : 'Mute', (t) => void (t.muted = !t.muted))}>
          M
        </button>
        <button type="button" className={cx('tl-ms', track.solo && 'on solo')} onClick={() => upd(track.solo ? 'Unsolo' : 'Solo', (t) => void (t.solo = !t.solo))}>
          S
        </button>
      </div>
    </div>
  );
}

function FxSlots({ seq, track }: { seq: Sequence; track: Track }) {
  return (
    <div className="strip-fx">
      {track.effects.map((fx, i) => (
        <button
          key={fx.id}
          type="button"
          className={cx('fx-slot', !fx.enabled && 'off')}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            showMenu(
              [
                { label: fx.enabled ? 'Bypass' : 'Enable', run: () => actSeq('Track effect', (s) => { const t = s.audioTracks.find((x) => x.id === track.id)!; t.effects[i].enabled = !t.effects[i].enabled; }) },
                { label: 'Remove', danger: true, run: () => actSeq('Remove track effect', (s) => { const t = s.audioTracks.find((x) => x.id === track.id)!; t.effects.splice(i, 1); }) },
              ],
              r.left,
              r.bottom,
            );
          }}
        >
          {EFFECT_MAP[fx.type]?.name ?? fx.type}
        </button>
      ))}
      <IconButton
        icon="plus"
        tip="Add track effect"
        size={12}
        onClick={(e) => {
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          showMenu(
            EFFECTS.filter((x) => x.target === 'audio').map((x) => ({ label: x.name, run: () => actSeq(`Add ${x.name}`, (s) => void s.audioTracks.find((t) => t.id === track.id)!.effects.push(createEffect(x.type))) })),
            r.left,
            r.bottom,
          );
        }}
      />
      {void seq}
    </div>
  );
}

function MasterStrip({ seq, level }: { seq: Sequence; level: [number, number] }) {
  return (
    <div className="strip master">
      <div className="strip-name">
        <b>Master</b>
      </div>
      <div className="strip-fx">
        {seq.master.effects.map((fx, i) => (
          <button key={fx.id} type="button" className={cx('fx-slot', !fx.enabled && 'off')} onClick={() => actSeq('Master effect', (s) => void (s.master.effects[i].enabled = !s.master.effects[i].enabled))} data-tip="Click to bypass">
            {EFFECT_MAP[fx.type]?.name ?? fx.type}
          </button>
        ))}
        <IconButton
          icon="plus"
          tip="Add master effect"
          size={12}
          onClick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            showMenu(
              EFFECTS.filter((x) => x.target === 'audio').map((x) => ({ label: x.name, run: () => actSeq(`Add ${x.name}`, (s) => void s.master.effects.push(createEffect(x.type))) })),
              r.left,
              r.bottom,
            );
          }}
        />
      </div>
      <div className="strip-pan" />
      <div className="strip-body">
        <Fader db={seq.master.volume} label="Master" onChange={(v) => actSeq('Master volume', (s) => void (s.master.volume = v), { gesture: `master-${seq.id}` })} />
        <Meter peaks={level} />
      </div>
      <div className="strip-db tnum">{seq.master.volume <= MIN_DB ? '−∞' : `${seq.master.volume > 0 ? '+' : ''}${seq.master.volume.toFixed(1)}`} dB</div>
      <div className="strip-btns" />
    </div>
  );
}
