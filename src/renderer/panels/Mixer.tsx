/** Audio mixer: per-track faders, pan, mute/solo, meters; master with loudness. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Draft } from 'immer';
import type { Effect, Sequence, Track } from '@core/model';
import { gainToDb } from '@core/params';
import { act, actSeq, useSequence } from '../state/project';
import { program } from '../services/transport';
import { createEffect, EFFECTS, EFFECT_MAP } from '@core/effects';
import type { ParamSpec } from '@core/effects';
import { Checkbox, cx, IconButton, NumberField, Select, Slider, showMenu } from '../ui/controls';
import { drawMeter } from './Meters';

const MIN_DB = -60;
const FADER_MAX = 12;
// fader travel: more resolution near 0 dB
const dbToPos = (db: number) => (db <= MIN_DB ? 0 : Math.pow((db - MIN_DB) / (FADER_MAX - MIN_DB), 2.2));
const posToDb = (p: number) => (p <= 0.001 ? -Infinity : MIN_DB + Math.pow(p, 1 / 2.2) * (FADER_MAX - MIN_DB));

/** The bus effect being edited: on an audio track, or on the master when `trackId` is null. */
interface FxEdit {
  trackId: string | null;
  fxId: string;
  x: number;
  y: number;
}

export function Mixer() {
  const seq = useSequence();
  const [edit, setEdit] = useState<FxEdit | null>(null);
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
          <Strip key={t.id} seq={seq} track={t} name={`A${i + 1}`} level={levels.tracks[t.id] ?? 0} onEdit={setEdit} editing={edit?.fxId} />
        ))}
        <MasterStrip seq={seq} level={levels.master} onEdit={setEdit} editing={edit?.fxId} />
      </div>
      {edit && <BusEffectPanel seq={seq} edit={edit} onClose={() => setEdit(null)} />}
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

function Strip({ seq, track, name, level, onEdit, editing }: { seq: Sequence; track: Track; name: string; level: number; onEdit: (e: FxEdit) => void; editing?: string }) {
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
      <FxSlots seq={seq} track={track} onEdit={onEdit} editing={editing} />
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

function FxSlots({ seq, track, onEdit, editing }: { seq: Sequence; track: Track; onEdit: (e: FxEdit) => void; editing?: string }) {
  return (
    <div className="strip-fx">
      {track.effects.map((fx) => (
        <FxSlot key={fx.id} fx={fx} open={editing === fx.id} onOpen={(r) => onEdit({ trackId: track.id, fxId: fx.id, x: r.left, y: r.bottom + 2 })} />
      ))}
      <IconButton
        icon="plus"
        tip="Add track effect"
        size={12}
        onClick={(e) => {
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          showMenu(
            EFFECTS.filter((x) => x.target === 'audio').map((x) => ({
              label: x.name,
              run: () => {
                const fx = createEffect(x.type);
                actSeq(`Add ${x.name}`, (s) => void s.audioTracks.find((t) => t.id === track.id)!.effects.push(fx));
                onEdit({ trackId: track.id, fxId: fx.id, x: r.left, y: r.bottom + 2 });
              },
            })),
            r.left,
            r.bottom,
          );
        }}
      />
      {void seq}
    </div>
  );
}

function FxSlot({ fx, open, onOpen }: { fx: Effect; open: boolean; onOpen: (r: DOMRect) => void }) {
  return (
    <button type="button" className={cx('fx-slot', !fx.enabled && 'off', open && 'open')} data-tip={fx.enabled ? 'Edit effect' : 'Edit effect (bypassed)'} onClick={(e) => onOpen(e.currentTarget.getBoundingClientRect())}>
      {EFFECT_MAP[fx.type]?.name ?? fx.type}
    </button>
  );
}

/** Floating editor for a track or master effect. It stays open while you play and listen. */
function BusEffectPanel({ seq, edit, onClose }: { seq: Sequence; edit: FxEdit; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: edit.x, y: edit.y });
  const list = (s: Sequence | Draft<Sequence>) => (edit.trackId ? s.audioTracks.find((t) => t.id === edit.trackId)?.effects : s.master.effects);
  const fx = list(seq)?.find((f) => f.id === edit.fxId);
  const spec = fx ? EFFECT_MAP[fx.type] : undefined;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  // Keep the panel on screen.
  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    const x = Math.max(6, Math.min(edit.x, window.innerWidth - r.width - 6));
    const y = edit.y + r.height > window.innerHeight - 6 ? Math.max(6, edit.y - r.height - 24) : edit.y;
    setPos({ x, y });
  }, [edit.x, edit.y, edit.fxId]);
  // Removed (or undone away): nothing to edit.
  useEffect(() => {
    if (!fx) onClose();
  }, [fx, onClose]);
  if (!fx || !spec) return null;
  const where = edit.trackId ? `A${seq.audioTracks.findIndex((t) => t.id === edit.trackId) + 1}` : 'Master';
  const update = (label: string, fn: (e: Draft<Effect>) => void) =>
    actSeq(label, (s) => {
      const e = list(s)?.find((f) => f.id === edit.fxId);
      if (e) fn(e);
    });
  const remove = () => {
    actSeq(`Remove ${spec.name}`, (s) => {
      const l = list(s);
      const i = l?.findIndex((f) => f.id === edit.fxId) ?? -1;
      if (l && i >= 0) l.splice(i, 1);
    });
    onClose();
  };
  return createPortal(
    <div ref={ref} className="fx-pop" style={{ left: pos.x, top: pos.y }} role="dialog" aria-label={`${spec.name} on ${where}`}>
      <div className="fx-pop-head">
        <Checkbox checked={fx.enabled} onChange={(v) => update(v ? 'Enable effect' : 'Bypass effect', (e) => void (e.enabled = v))} title={fx.enabled ? 'On, click to bypass' : 'Bypassed, click to turn on'} />
        <span className="fx-pop-title" title={spec.description}>
          {spec.name}
        </span>
        <span className="fx-pop-where">{where}</span>
        <IconButton icon="trash" tip="Remove effect" size={12} onClick={remove} />
        <IconButton icon="close" tip="Close" size={12} onClick={onClose} />
      </div>
      <div className="fx-pop-body">
        {spec.params.map((ps) => (
          <BusParam key={ps.key} ps={ps} value={fx.params[ps.key]?.value ?? ps.default} set={(v) => update(`Change ${spec.name}`, (e) => void (e.params[ps.key] = { ...(e.params[ps.key] ?? {}), value: v }))} />
        ))}
      </div>
    </div>,
    document.body,
  );
}

function BusParam({ ps, value, set }: { ps: ParamSpec; value: unknown; set: (v: number | string | boolean) => void }) {
  let ctl;
  if (ps.kind === 'bool') ctl = <Checkbox checked={!!value} onChange={set} />;
  else if (ps.kind === 'enum') ctl = <Select<string> value={String(value)} options={ps.options ?? []} onChange={set} />;
  else {
    const v = Number(value);
    const lo = ps.softMin ?? ps.min ?? -100;
    const hi = ps.softMax ?? ps.max ?? 100;
    ctl = (
      <>
        <NumberField value={v} onChange={set} min={ps.min} max={ps.max} step={ps.step ?? (hi - lo > 20 ? 1 : 0.01)} unit={ps.unit ? (ps.unit === '%' ? '%' : ` ${ps.unit}`) : ''} defaultValue={ps.default as number} width={76} />
        <Slider value={v} min={lo} max={hi} onChange={(x) => set(Number(x.toFixed(3)))} defaultValue={ps.default as number} bipolar={lo < 0 && hi > 0} />
      </>
    );
  }
  return (
    <div className="fx-pop-row">
      <label>{ps.label}</label>
      <div className="insp-ctl">{ctl}</div>
    </div>
  );
}

function MasterStrip({ seq, level, onEdit, editing }: { seq: Sequence; level: [number, number]; onEdit: (e: FxEdit) => void; editing?: string }) {
  return (
    <div className="strip master">
      <div className="strip-name">
        <b>Master</b>
      </div>
      <div className="strip-fx">
        {seq.master.effects.map((fx) => (
          <FxSlot key={fx.id} fx={fx} open={editing === fx.id} onOpen={(r) => onEdit({ trackId: null, fxId: fx.id, x: r.left, y: r.bottom + 2 })} />
        ))}
        <IconButton
          icon="plus"
          tip="Add master effect"
          size={12}
          onClick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            showMenu(
              EFFECTS.filter((x) => x.target === 'audio').map((x) => ({
                label: x.name,
                run: () => {
                  const fx = createEffect(x.type);
                  actSeq(`Add ${x.name}`, (s) => void s.master.effects.push(fx));
                  onEdit({ trackId: null, fxId: fx.id, x: r.left, y: r.bottom + 2 });
                },
              })),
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
