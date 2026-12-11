/** Inspector: properties of whatever is selected (clip, transition, media item or sequence). */
import { useEffect, useState, type ReactNode } from 'react';
import type { Draft } from 'immer';
import type { Clip, Effect, MediaAudioInfo, MediaItem, Param, Sequence, TextStyle, Transition, BlendMode, FitMode, Interp } from '@core/model';
import { colorDescription } from '@core/hdr';
import { EFFECTS, EFFECT_MAP, BLEND_MODES, TRANSITIONS, type ParamSpec } from '@core/effects';
import { createEffect } from '@core/effects';
import { isVisibleColor, parseColor, toHex } from '@core/color';
import { renameLayer } from '@core/photo';
import { audioStreamsToPlace, usableAudioCodec } from '@core/audiostreams';
import { evalParam, evalAny, isAnimated, setParamAt, toggleAnimation, removeKeyAt } from '@core/params';
import { FLICKS, formatTimecode, frameDuration, rateLabel, formatDuration, type Time } from '@core/time';
import { fixTransitions, clipEnd } from '@core/timeline';
import { act, actSeq, useProject, useSequence } from '../state/project';
import { useEditor } from '../state/editor';
import { removeDuck } from '../services/duck';
import { program } from '../services/transport';
import * as E from '../services/edit';
import { createProxy, ensurePlayable, baseName, codecLabel } from '../services/media';
import { analyzeMask, isAnalyzing, maskState, type MaskState } from '../services/matte';
import { analyzeStabilize, stabilizeState, useStabilizeProgress } from '../services/stabilize';
import { MAX_AUTO_ZOOM, trackedFrames, type Tracker } from '@core/tracking';
import { addTracker, clearTrack, deleteTracker, followCandidates, followTracker, frameAt, renameTracker, setActiveTracker, stopTracking, track, useTrackProgress, useTrackerUi } from '../services/tracker';
import { NumberField, Select, Checkbox, ColorField, IconButton, Button, Slider, showMenu, cx, Segmented, type MenuItem } from '../ui/controls';
import { Icon } from '../ui/Icon';

/** `tabs`: shown in place of the title, which moves beside them (photo mode's dock). */
export function Inspector({ tabs }: { tabs?: ReactNode } = {}) {
  const seq = useSequence();
  const selection = useEditor((s) => s.selection);
  const trId = useEditor((s) => s.selectedTransition);
  const focus = useEditor((s) => s.focus);
  const mediaId = useEditor((s) => s.inspectorMediaId);
  const media = useProject((p) => (mediaId ? (p.media[mediaId] ?? null) : null));
  const clips = seq ? selection.map((id) => seq.clips[id]).filter(Boolean) : [];
  let body: ReactNode;
  let title = 'Inspector';
  if (seq && trId && seq.transitions[trId]) {
    title = 'Transition';
    body = <TransitionProps seq={seq} tr={seq.transitions[trId]} />;
  } else if (focus === 'media' && media) {
    title = 'Media';
    body = <MediaInfo m={media} />;
  } else if (seq && clips.length) {
    const videoClips = clips.filter((c) => c.video || c.type === 'text' || c.type === 'color' || c.type === 'adjustment');
    const primary = videoClips[0] ?? clips[0];
    title = clips.length === 1 || isLinkedPair(clips) ? primary.name : `${clips.length} clips`;
    body = <ClipProps seq={seq} clips={clips} primary={primary} />;
  } else if (seq) {
    title = 'Sequence';
    body = <SequenceInfo seq={seq} />;
  } else body = <div className="insp-empty">Select a clip to edit its properties.</div>;
  return (
    <div className="panel inspector" onPointerDown={() => useEditor.setState({ focus: focus === 'media' ? 'media' : 'inspector' })}>
      <div className="panel-head">
        {tabs ? (
          <>
            {tabs}
            <span className="panel-sub">{title}</span>
          </>
        ) : (
          <span className="panel-title">{title}</span>
        )}
      </div>
      <div className="insp-scroll">{body}</div>
    </div>
  );
}

/** `count`: how many items the section lists; it opens when one is added, so the new one shows. */
function Section({ title, children, right, defaultOpen = true, id, count }: { title: string; children: ReactNode; right?: ReactNode; defaultOpen?: boolean; id?: string; count?: number }) {
  const key = `insp:${id ?? title}`;
  const [open, setOpen] = useState(() => (localStorage.getItem(key) ?? (defaultOpen ? '1' : '0')) === '1');
  const [seen, setSeen] = useState(count);
  if (count !== seen) {
    setSeen(count);
    if (count != null && seen != null && count > seen && !open) {
      localStorage.setItem(key, '1');
      setOpen(true);
    }
  }
  return (
    <section className={cx('insp-sec', !open && 'closed')}>
      <header
        onClick={() => {
          localStorage.setItem(key, open ? '0' : '1');
          setOpen(!open);
        }}
      >
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} />
        <span>{title}</span>
        <span className="grow" />
        <span onClick={(e) => e.stopPropagation()} className="insp-sec-right">
          {right}
        </span>
      </header>
      {open && <div className="insp-sec-body">{children}</div>}
    </section>
  );
}

export function Row({ label, children, keyframe }: { label: string; children: ReactNode; keyframe?: ReactNode }) {
  return (
    <div className="insp-row">
      <span className="insp-kf">{keyframe}</span>
      <label className="insp-label">{label}</label>
      <div className="insp-ctl">{children}</div>
    </div>
  );
}

export type Acc = (c: Draft<Clip>) => Param<number> | undefined;

const KEY_INTERPS: [Interp, string][] = [
  ['linear', 'Linear'],
  ['ease', 'Ease in and out'],
  ['easeIn', 'Ease in'],
  ['easeOut', 'Ease out'],
  ['hold', 'Hold'],
];

/** Keyframe controls: toggle animation, jump between keys, add/remove at playhead. */
function KeyframeButton({ seq, clip, acc, ids }: { seq: Sequence; clip: Clip; acc: Acc; ids: string[] }) {
  const playhead = useEditor((s) => s.playhead);
  const p = acc(clip as Draft<Clip>) as Param<number> | undefined;
  if (!p) return null;
  const tRel = playhead - clip.start;
  const animated = isAnimated(p);
  const frame = frameDuration(seq.settings.frameRate);
  const onKey = animated && p.keys!.some((k) => Math.abs(k.t - tRel) < frame / 2);
  const inside = playhead >= clip.start && playhead < clipEnd(clip);
  const keys = p.keys ?? [];
  const prev = [...keys].reverse().find((k) => k.t < tRel - frame / 2);
  const next = keys.find((k) => k.t > tRel + frame / 2);
  return (
    <span className="kf">
      {animated && <button type="button" className="kf-nav" disabled={!prev} data-tip="Previous keyframe" onClick={() => prev && program.seek(clip.start + prev.t)}>‹</button>}
      <button
        type="button"
        className={cx('kf-btn', animated && 'on', onKey && 'here')}
        data-tip={!animated ? 'Animate (adds a keyframe at the playhead)' : onKey ? 'Remove keyframe (Alt-click: stop animating, right-click: interpolation)' : 'Add keyframe'}
        disabled={!inside && !animated}
        onContextMenu={(e) => {
          e.preventDefault();
          const here = onKey ? keys.find((k) => Math.abs(k.t - tRel) < frame / 2) : null;
          if (!here) return;
          showMenu(
            [
              { label: 'Interpolation to the next keyframe', heading: true },
              ...KEY_INTERPS.map(([v, label]): MenuItem => ({
                label,
                checked: here.interp === v,
                run: () =>
                  actSeq('Keyframe interpolation', (s) => {
                    for (const id of ids) {
                      const c = s.clips[id];
                      const k = c && acc(c)?.keys?.find((k) => Math.abs(k.t - (playhead - c.start)) < frame / 2);
                      if (k) k.interp = v;
                    }
                  }),
              })),
            ],
            e.clientX,
            e.clientY,
          );
        }}
        onClick={(e) =>
          actSeq(!animated ? 'Animate' : onKey ? 'Remove keyframe' : 'Add keyframe', (s) => {
            for (const id of ids) {
              const c = s.clips[id];
              const pp = c && acc(c);
              if (!pp) continue;
              const tr = playhead - c.start;
              if (e.altKey && animated) {
                pp.value = evalParam(pp as Param<number>, tr, pp.value);
                delete pp.keys;
              } else if (!animated) toggleAnimation(pp as Param<number>, tr);
              else if (onKey) {
                removeKeyAt(pp, tr, frame / 2);
                if (!pp.keys?.length) delete pp.keys;
              } else setParamAt(pp, tr, evalParam(pp as Param<number>, tr, pp.value), 'linear', frame / 2);
            }
          })
        }
      >
        <Icon name={onKey ? 'keyframeFill' : 'keyframe'} size={12} />
      </button>
      {animated && <button type="button" className="kf-nav" disabled={!next} data-tip="Next keyframe" onClick={() => next && program.seek(clip.start + next.t)}>›</button>}
    </span>
  );
}

/** A numeric, animatable clip parameter. */
function ParamField({ seq, clip, ids, acc, label, min, max, step = 1, unit, def, precision, label2 }: { seq: Sequence; clip: Clip; ids: string[]; acc: Acc; label: string; min?: number; max?: number; step?: number; unit?: string; def?: number; precision?: number; label2?: string }) {
  const playhead = useEditor((s) => s.playhead);
  const p = acc(clip as Draft<Clip>);
  if (!p) return null;
  const tRel = Math.max(0, Math.min(clip.duration, playhead - clip.start));
  const v = evalParam(p, tRel, p.value);
  const set = (nv: number) =>
    actSeq(`Change ${label2 ?? label}`, (s) => {
      for (const id of ids) {
        const c = s.clips[id];
        const pp = c && acc(c);
        if (!pp) continue;
        if (isAnimated(pp)) setParamAt(pp, playhead - c.start, nv, 'linear', frameDuration(seq.settings.frameRate) / 2);
        else pp.value = nv;
      }
    });
  return (
    <Row label={label} keyframe={<KeyframeButton seq={seq} clip={clip} acc={acc} ids={ids} />}>
      <NumberField value={v} onChange={set} min={min} max={max} step={step} unit={unit} defaultValue={def} precision={precision} />
      {min != null && max != null && Number.isFinite(min) && Number.isFinite(max) && <Slider value={v} min={min} max={max} onChange={set} defaultValue={def} bipolar={min < 0 && max > 0} />}
    </Row>
  );
}

function ClipProps({ seq, clips, primary }: { seq: Sequence; clips: Clip[]; primary: Clip }) {
  const photo = useProject((p) => p.mode === 'photo');
  const media = useProject((p) => (primary.mediaId ? p.media[primary.mediaId] : undefined));
  const isVideo = !!primary.video;
  const vIds = clips.filter((c) => c.video).map((c) => c.id);
  const audioClip = clips.find((c) => c.audio);
  const aIds = clips.filter((c) => c.audio).map((c) => c.id);
  const W = seq.settings.width;
  const H = seq.settings.height;
  return (
    <>
      {(clips.length === 1 || isLinkedPair(clips)) && (
        <div className="insp-title">
          <input
            className="field insp-name"
            defaultValue={primary.name}
            key={primary.id + primary.name}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
            onBlur={(e) => e.target.value.trim() && e.target.value !== primary.name && (photo ? actSeq('Rename layer', (s) => renameLayer(s, primary.trackId, e.target.value)) : actSeq('Rename clip', (s) => {
              for (const c of clips) s.clips[c.id].name = e.target.value.trim();
            }))}
          />
          <div className="insp-meta tnum">
            {photo ? (
              <>
                {primary.type === 'text' ? 'Text layer' : primary.type === 'color' ? 'Color fill layer' : primary.type === 'adjustment' ? 'Adjustment layer' : primary.raster ? 'Pixel layer' : 'Image layer'}
                {media?.video && `, ${media.video.width}×${media.video.height}`}
                {media && `, ${baseName(media.path)}`}
              </>
            ) : (
              <>
                Starts {formatTimecode(primary.start, seq.settings.frameRate)}, length {formatTimecode(primary.duration, seq.settings.frameRate)}
                {media && `, ${baseName(media.path)}`}
                {clips.length === 2 && ', video and audio linked'}
              </>
            )}
          </div>
        </div>
      )}
      {primary.type === 'text' && primary.text && <TextProps seq={seq} clip={primary} />}
      {primary.type === 'color' && (
        <Section title="Color matte">
          <Row label="Color">
            <ColorField value={primary.color ?? '#000000'} onChange={(v) => actSeq('Matte color', (s) => void (s.clips[primary.id].color = v), { gesture: `matte-${primary.id}` })} />
          </Row>
        </Section>
      )}
      {isVideo && (
        <Section title="Transform" right={<IconButton icon="undo" tip="Reset transform" size={12} onClick={() => actSeq('Reset transform', (s) => { for (const id of vIds) { const v = s.clips[id].video!; const t = v.transform; t.x = { value: 0 }; t.y = { value: 0 }; t.scale = { value: 100 }; t.scaleX = { value: 100 }; t.scaleY = { value: 100 }; t.rotation = { value: 0 }; t.anchorX = { value: 0 }; t.anchorY = { value: 0 }; t.flipH = false; t.flipV = false; } })} />}>
          <ParamField seq={seq} clip={primary} ids={vIds} acc={(c) => c.video?.transform.x} label="Position X" min={-W} max={W} unit=" px" def={0} />
          <ParamField seq={seq} clip={primary} ids={vIds} acc={(c) => c.video?.transform.y} label="Position Y" min={-H} max={H} unit=" px" def={0} />
          <ParamField seq={seq} clip={primary} ids={vIds} acc={(c) => c.video?.transform.scale} label="Scale" min={0} max={400} unit="%" def={100} step={0.5} precision={1} />
          <ParamField seq={seq} clip={primary} ids={vIds} acc={(c) => c.video?.transform.rotation} label="Rotation" min={-180} max={180} unit="°" def={0} step={0.5} precision={1} />
          <ParamField seq={seq} clip={primary} ids={vIds} acc={(c) => c.video?.transform.anchorX} label="Anchor X" unit=" px" def={0} />
          <ParamField seq={seq} clip={primary} ids={vIds} acc={(c) => c.video?.transform.anchorY} label="Anchor Y" unit=" px" def={0} />
          <Row label="Fit">
            <Select<FitMode> value={primary.video!.fit} options={[{ value: 'fit', label: 'Fit' }, { value: 'fill', label: 'Fill' }, { value: 'stretch', label: 'Stretch' }, { value: 'none', label: 'Original size' }]} onChange={(v) => actSeq('Fit mode', (s) => { for (const id of vIds) s.clips[id].video!.fit = v; })} />
          </Row>
          <Row label="Flip">
            <Checkbox label="Horizontal" checked={primary.video!.transform.flipH} onChange={(v) => actSeq('Flip', (s) => { for (const id of vIds) s.clips[id].video!.transform.flipH = v; })} />
            <Checkbox label="Vertical" checked={primary.video!.transform.flipV} onChange={(v) => actSeq('Flip', (s) => { for (const id of vIds) s.clips[id].video!.transform.flipV = v; })} />
          </Row>
        </Section>
      )}
      {isVideo && (
        <Section title="Crop" defaultOpen={false}>
          <ParamField seq={seq} clip={primary} ids={vIds} acc={(c) => c.video?.transform.cropLeft} label="Left" min={0} max={100} unit="%" def={0} step={0.1} precision={1} label2="crop" />
          <ParamField seq={seq} clip={primary} ids={vIds} acc={(c) => c.video?.transform.cropRight} label="Right" min={0} max={100} unit="%" def={0} step={0.1} precision={1} label2="crop" />
          <ParamField seq={seq} clip={primary} ids={vIds} acc={(c) => c.video?.transform.cropTop} label="Top" min={0} max={100} unit="%" def={0} step={0.1} precision={1} label2="crop" />
          <ParamField seq={seq} clip={primary} ids={vIds} acc={(c) => c.video?.transform.cropBottom} label="Bottom" min={0} max={100} unit="%" def={0} step={0.1} precision={1} label2="crop" />
        </Section>
      )}
      {isVideo && (
        <Section title="Compositing">
          <ParamField seq={seq} clip={primary} ids={vIds} acc={(c) => c.video?.opacity} label="Opacity" min={0} max={100} unit="%" def={100} />
          <Row label="Blend mode">
            <Select<string> value={primary.video!.blendMode} options={BLEND_MODES.map((b) => ({ value: b.value, label: b.label }))} onChange={(v) => actSeq('Blend mode', (s) => { for (const id of vIds) s.clips[id].video!.blendMode = v as BlendMode; })} />
          </Row>
        </Section>
      )}
      {!photo && (primary.type === 'media' || primary.type === 'nested') && <SpeedProps seq={seq} clips={clips} primary={primary} media={media} />}
      {audioClip && (
        <Section title="Audio">
          <ParamField seq={seq} clip={audioClip} ids={aIds} acc={(c) => c.audio?.gain} label="Gain" min={-60} max={24} unit=" dB" def={0} step={0.1} precision={1} />
          <ParamField seq={seq} clip={audioClip} ids={aIds} acc={(c) => c.audio?.pan} label="Pan" min={-1} max={1} def={0} step={0.01} precision={2} />
          {audioClip.audio?.duck?.keys?.length ? (
            <Row label="Ducking">
              <span className="form-inline duck-row">
                <span className="muted">Down to {Math.min(...audioClip.audio.duck.keys.map((k) => k.v))} dB under speech</span>
                <Button small onClick={() => removeDuck(seq.id, aIds)}>
                  Remove
                </Button>
              </span>
            </Row>
          ) : null}
          {media?.audio && streamChannels(media.audio, audioClip.audio!.stream) > 1 && (
            <Row label="Channels">
              <Select<number> value={audioClip.audio!.channel} options={[{ value: -1, label: 'Stereo (as recorded)' }, ...Array.from({ length: Math.min(8, streamChannels(media.audio, audioClip.audio!.stream)) }, (_, i) => ({ value: i, label: `Channel ${i + 1} only (mono)` }))]} onChange={(v) => actSeq('Audio channels', (s) => { for (const id of aIds) s.clips[id].audio!.channel = v; })} />
            </Row>
          )}
          {media?.audio && media.audio.streams > 1 && (
            <Row label="Stream">
              <Select<number> value={audioClip.audio!.stream} options={Array.from({ length: media.audio.streams }, (_, i) => ({ value: i, label: streamLabel(media.audio!, i) }))} onChange={(v) => actSeq('Audio stream', (s) => { for (const id of aIds) s.clips[id].audio!.stream = v; })} />
            </Row>
          )}
        </Section>
      )}
      {isVideo && <EffectStack seq={seq} clip={primary} target="video" />}
      {!photo && isVideo && media?.kind === 'video' && <TrackingSection seq={seq} clip={primary} media={media} />}
      {audioClip && <EffectStack seq={seq} clip={audioClip} target="audio" />}
    </>
  );
}

/** Object trackers on a video clip: place a box on the program viewer, track it, make things follow it. */
function TrackingSection({ seq, clip, media }: { seq: Sequence; clip: Clip; media: MediaItem }) {
  const trackers = clip.video?.trackers ?? [];
  const active = useTrackerUi((s) => s.active);
  return (
    <Section title="Tracking" id="tracking" defaultOpen={trackers.length > 0} count={trackers.length} right={<IconButton icon="plus" tip="Add tracker" size={14} onClick={() => addTracker(seq.id, clip.id)} />}>
      {!trackers.length && <div className="insp-hint">Add a tracker, put its box on something in the program viewer and track it. Titles, graphics and Color windows can then follow it.</div>}
      {trackers.map((t) => (
        <TrackerBlock key={t.id} seq={seq} clip={clip} media={media} t={t} active={active?.clipId === clip.id && active.id === t.id} />
      ))}
    </Section>
  );
}

function TrackerBlock({ seq, clip, media, t, active }: { seq: Sequence; clip: Clip; media: MediaItem; t: Tracker; active: boolean }) {
  const progress = useTrackProgress(t.id);
  const playhead = useEditor((s) => s.playhead);
  const [target, setTarget] = useState('');
  const [scale, setScale] = useState(true);
  const [rotation, setRotation] = useState(false);
  const frames = trackedFrames(t);
  const span = frames.length > 1 ? `${frames.length} frames` : 'Not tracked';
  const candidates = followCandidates(seq, clip);
  const tgt = candidates.find((c) => c.id === target) ?? candidates[0];
  const frame = playhead >= clip.start && playhead < clipEnd(clip) ? frameAt(clip, media, playhead) : null;
  const menu = (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    showMenu(
      [
        { label: 'Clear track before the playhead', disabled: frame == null, run: () => frame != null && clearTrack(clip.id, t.id, frame, 'before') },
        { label: 'Clear track after the playhead', disabled: frame == null, run: () => frame != null && clearTrack(clip.id, t.id, frame, 'after') },
        { label: 'Delete tracker', run: () => deleteTracker(seq.id, clip.id, t.id) },
      ],
      r.right - 200,
      r.bottom + 2,
      { minWidth: 200 },
    );
  };
  return (
    <div className={cx('trk', active && 'active')} onPointerDown={() => !active && setActiveTracker(clip.id, t.id)}>
      <div className="trk-head">
        <IconButton
          icon="tracker"
          size={14}
          active={active}
          tip={active ? 'Hide the box on the viewer' : 'Show the box on the viewer, to place it'}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => setActiveTracker(active ? null : clip.id, t.id)}
        />
        <input
          className="field trk-name"
          aria-label="Tracker name"
          defaultValue={t.name}
          key={t.name}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
          onBlur={(e) => e.target.value.trim() && e.target.value !== t.name && renameTracker(clip.id, t.id, e.target.value)}
        />
        <span className="insp-meta tnum trk-status" data-tip={progress == null && frames.length > 1 ? `${frames.length} frames tracked` : undefined}>
          {progress != null ? `${Math.round(progress * 100)}%` : span}
        </span>
        {progress != null ? (
          <Button small onClick={() => stopTracking(t.id)}>
            Stop
          </Button>
        ) : (
          <>
            <IconButton icon="trackBack" tip="Track backward from the playhead" size={14} onClick={() => { setActiveTracker(clip.id, t.id); void track(seq.id, clip.id, t.id, -1); }} />
            <IconButton icon="trackFwd" tip="Track forward from the playhead" size={14} onClick={() => { setActiveTracker(clip.id, t.id); void track(seq.id, clip.id, t.id, 1); }} />
          </>
        )}
        <IconButton icon="more" tip="Tracker options" size={14} onClick={menu} />
      </div>
      {frames.length > 1 && candidates.length > 0 && (
        <div className="trk-follow">
          <Row label="Make follow">
            <Select<string> value={tgt?.id ?? ''} options={candidates.map((c) => ({ value: c.id, label: c.name }))} onChange={setTarget} />
          </Row>
          <Row label="">
            <Checkbox label="Scale" checked={scale} onChange={setScale} />
            <Checkbox label="Rotation" checked={rotation} onChange={setRotation} />
            <span className="grow" />
            <Button small disabled={!tgt || progress != null} onClick={() => tgt && followTracker(seq.id, clip.id, t.id, tgt.id, { scale, rotation })}>
              Follow
            </Button>
          </Row>
        </div>
      )}
    </div>
  );
}

function SpeedProps({ seq, clips, primary, media }: { seq: Sequence; clips: Clip[]; primary: Clip; media?: MediaItem }) {
  const ids = clips.map((c) => c.id);
  const [ripple, setRipple] = useState(true);
  const stillish = media?.kind === 'image';
  if (stillish) return null;
  return (
    <Section title="Speed" defaultOpen={primary.speed !== 1 || primary.freezeAt != null}>
      <Row label="Speed">
        <NumberField value={Math.abs(primary.speed) * 100} min={1} max={10000} step={1} unit="%" onChange={(v) => E.setSpeed(ids, (primary.speed < 0 ? -1 : 1) * (v / 100), ripple)} gesture={false} defaultValue={100} />
        <Checkbox label="Reverse" checked={primary.speed < 0} onChange={(v) => E.setSpeed(ids, (v ? -1 : 1) * Math.abs(primary.speed), ripple)} />
      </Row>
      <Row label="">
        <Checkbox label="Ripple following clips" checked={ripple} onChange={setRipple} />
      </Row>
      <Row label="Pitch">
        <Checkbox label="Keep audio pitch" checked={primary.preservePitch} onChange={(v) => actSeq('Keep pitch', (s) => { for (const id of ids) s.clips[id].preservePitch = v; })} />
      </Row>
      <Row label="Freeze frame">
        <Checkbox
          label={primary.freezeAt != null ? `Holding ${formatTimecode(primary.freezeAt, seq.settings.frameRate)}` : 'Hold the frame at the playhead'}
          checked={primary.freezeAt != null}
          onChange={(v) =>
            actSeq(v ? 'Freeze frame' : 'Unfreeze', (s) => {
              for (const id of ids) {
                const c = s.clips[id];
                const ph = program.t;
                c.freezeAt = v ? c.in + Math.round(Math.max(0, Math.min(c.duration - 1, ph - c.start)) * Math.abs(c.speed)) : null;
              }
            })
          }
        />
      </Row>
    </Section>
  );
}

/** The same color with a new alpha; showing a hidden color uses `a`, an already visible one keeps its alpha. */
function withAlpha(value: string, a: number): string {
  const c = parseColor(value) ?? { r: 0, g: 0, b: 0, a: 0 };
  return toHex({ ...c, a: a > 0 && c.a > 0 ? c.a : a });
}

const FONTS = ['IBM Plex Sans', 'IBM Plex Sans Condensed', 'IBM Plex Serif', 'IBM Plex Mono', 'Arial', 'Helvetica', 'Georgia', 'Times New Roman', 'Verdana', 'Courier New', 'Impact'];

function TextProps({ seq, clip }: { seq: Sequence; clip: Clip }) {
  const t = clip.text!;
  const photo = useProject((p) => p.mode === 'photo');
  const set = <K extends keyof TextStyle>(k: K, v: TextStyle[K], gesture = false) => actSeq('Edit title', (s) => void ((s.clips[clip.id].text as TextStyle)[k] = v as never), gesture ? { gesture: `text-${clip.id}-${k}` } : {});
  return (
    <>
      <Section title="Text">
        <textarea
          className="field insp-textarea"
          defaultValue={t.text}
          key={clip.id}
          rows={3}
          spellCheck
          onKeyDown={(e) => e.stopPropagation()}
          onChange={(e) => set('text', e.target.value, true)}
          onBlur={() => useEditor.setState({})}
        />
        <Row label="Font">
          <Select<string> value={FONTS.includes(t.font) ? t.font : FONTS[0]} options={FONTS.map((f) => ({ value: f, label: f }))} onChange={(v) => set('font', v)} />
        </Row>
        <Row label="Weight">
          <Select<number> value={t.weight} options={[300, 400, 500, 600, 700, 800].map((w) => ({ value: w, label: String(w) }))} onChange={(v) => set('weight', v)} />
          <Checkbox label="Italic" checked={t.italic} onChange={(v) => set('italic', v)} />
        </Row>
        <Row label="Size">
          <NumberField value={t.size} min={4} max={1000} unit=" px" onChange={(v) => set('size', v)} />
          <Slider value={t.size} min={8} max={400} onChange={(v) => set('size', Math.round(v))} />
        </Row>
        <Row label="Color">
          <ColorField value={t.color} onChange={(v) => set('color', v, true)} />
        </Row>
        <Row label="Align">
          <Segmented value={t.align} onChange={(v) => set('align', v)} options={[{ value: 'left', label: 'Left' }, { value: 'center', label: 'Center' }, { value: 'right', label: 'Right' }]} />
        </Row>
        <Row label="Tracking">
          <NumberField value={t.tracking} min={-50} max={200} onChange={(v) => set('tracking', v)} />
        </Row>
        <Row label="Line height">
          <NumberField value={t.lineHeight} min={0.5} max={4} step={0.05} onChange={(v) => set('lineHeight', v)} />
        </Row>
      </Section>
      <Section title="Outline and shadow" defaultOpen={false}>
        <Row label="Outline">
          <ColorField value={t.strokeColor} onChange={(v) => set('strokeColor', v, true)} />
          <NumberField value={t.strokeWidth} min={0} max={50} unit=" px" onChange={(v) => set('strokeWidth', v)} />
        </Row>
        <Row label="Shadow">
          <ColorField value={t.shadowColor} onChange={(v) => set('shadowColor', v, true)} />
          <NumberField value={t.shadowBlur} min={0} max={100} unit=" px" onChange={(v) => set('shadowBlur', v)} title="Blur" />
        </Row>
        <Row label="Offset">
          <NumberField value={t.shadowX} min={-100} max={100} onChange={(v) => set('shadowX', v)} title="X" />
          <NumberField value={t.shadowY} min={-100} max={100} onChange={(v) => set('shadowY', v)} title="Y" />
        </Row>
        <Row label="Background">
          <ColorField value={t.background} onChange={(v) => set('background', v, true)} />
          <Checkbox label="Show" checked={isVisibleColor(t.background)} onChange={(v) => set('background', withAlpha(t.background, v ? 0.7 : 0))} />
        </Row>
        <Row label="Padding">
          <NumberField value={t.backgroundPadding} min={0} max={200} unit=" px" onChange={(v) => set('backgroundPadding', v)} />
        </Row>
      </Section>
      {!photo && <Section title="Animation" defaultOpen={t.animIn !== 'none' || t.animOut !== 'none'}>
        <Row label="In">
          <Select value={t.animIn} options={[{ value: 'none', label: 'None' }, { value: 'fade', label: 'Fade' }, { value: 'rise', label: 'Rise' }, { value: 'pop', label: 'Pop' }, { value: 'typewriter', label: 'Typewriter' }]} onChange={(v) => set('animIn', v)} />
        </Row>
        <Row label="Out">
          <Select value={t.animOut} options={[{ value: 'none', label: 'None' }, { value: 'fade', label: 'Fade' }, { value: 'fall', label: 'Fall' }, { value: 'pop', label: 'Pop' }]} onChange={(v) => set('animOut', v)} />
        </Row>
        <Row label="Duration">
          <NumberField value={t.animDuration / FLICKS} min={0.05} max={10} step={0.05} unit=" s" onChange={(v) => set('animDuration', Math.round(v * FLICKS))} />
        </Row>
      </Section>}
    </>
  );
}

function EffectStack({ seq, clip, target }: { seq: Sequence; clip: Clip; target: 'video' | 'audio' }) {
  const effects = (target === 'video' ? clip.video?.effects : clip.audio?.effects) ?? [];
  const listOf = (c: Draft<Clip>) => (target === 'video' ? c.video!.effects : c.audio!.effects);
  const add = (type: string) => actSeq(`Add ${EFFECT_MAP[type].name}`, (s) => void listOf(s.clips[clip.id]).push(createEffect(type)));
  const addMenu = (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const cats = [...new Set(EFFECTS.filter((x) => x.target === target).map((x) => x.category))];
    const items: MenuItem[] = cats.map((cat) => ({ label: cat, submenu: EFFECTS.filter((x) => x.target === target && x.category === cat).map((x) => ({ label: x.name, run: () => add(x.type) })) }));
    showMenu(target === 'audio' ? (items[0]?.submenu ?? []) : items, r.left, r.bottom + 2, { minWidth: 200 });
  };
  return (
    <Section title={target === 'video' ? 'Video effects' : 'Audio effects'} id={`fx-${target}`} count={effects.length} right={<IconButton icon="plus" tip="Add effect" size={14} onClick={addMenu} />}>
      {!effects.length && <div className="insp-hint">No effects. Use + to add one.</div>}
      {effects.map((fx, i) => (
        <EffectBlock key={fx.id} seq={seq} clip={clip} fx={fx} index={i} count={effects.length} listOf={listOf} />
      ))}
    </Section>
  );
}

function EffectBlock({ seq, clip, fx, index, count, listOf }: { seq: Sequence; clip: Clip; fx: Effect; index: number; count: number; listOf: (c: Draft<Clip>) => Draft<Effect>[] }) {
  const spec = EFFECT_MAP[fx.type];
  const [open, setOpen] = useState(true);
  const playhead = useEditor((s) => s.playhead);
  if (!spec) return <div className="insp-hint">Unknown effect “{fx.type}” (made by a newer version?)</div>;
  const find = (c: Draft<Clip>) => listOf(c).find((x) => x.id === fx.id);
  const tRel = playhead - clip.start;
  const setVal = (key: string, v: number | string | boolean) =>
    actSeq(`Change ${spec.name}`, (s) => {
      const e = find(s.clips[clip.id]);
      if (!e) return;
      const p = e.params[key] as Param<number | string | boolean>;
      if (typeof v === 'number' && isAnimated(p)) setParamAt(p as Param<number>, tRel, v, 'linear', frameDuration(seq.settings.frameRate) / 2);
      else p.value = v;
    });
  return (
    <div className={cx('fx', !fx.enabled && 'off')}>
      <div className="fx-head">
        <IconButton icon={open ? 'chevronDown' : 'chevronRight'} tip={open ? 'Collapse' : 'Expand'} size={12} onClick={() => setOpen(!open)} />
        <Checkbox checked={fx.enabled} onChange={(v) => actSeq(v ? 'Enable effect' : 'Disable effect', (s) => void (find(s.clips[clip.id])!.enabled = v))} title="Enabled" />
        <span className="fx-name" title={spec.description}>
          {spec.name}
        </span>
        <IconButton icon="chevronUp" tip="Move up" size={12} disabled={index === 0} onClick={() => actSeq('Reorder effects', (s) => { const l = listOf(s.clips[clip.id]); const [x] = l.splice(index, 1); l.splice(index - 1, 0, x); })} />
        <IconButton icon="chevronDown" tip="Move down" size={12} disabled={index === count - 1} onClick={() => actSeq('Reorder effects', (s) => { const l = listOf(s.clips[clip.id]); const [x] = l.splice(index, 1); l.splice(index + 1, 0, x); })} />
        <IconButton icon="trash" tip="Remove effect" size={12} onClick={() => actSeq(`Remove ${spec.name}`, (s) => { const l = listOf(s.clips[clip.id]); l.splice(l.findIndex((x) => x.id === fx.id), 1); })} />
      </div>
      {open && (
        <div className="fx-body">
          {spec.params.map((ps) => (
            <EffectParam key={ps.key} seq={seq} clip={clip} fx={fx} ps={ps} setVal={setVal} acc={(c) => find(c)?.params[ps.key] as Param<number> | undefined} />
          ))}
        </div>
      )}
    </div>
  );
}

export function EffectParam({ seq, clip, fx, ps, setVal, acc }: { seq: Sequence; clip: Clip; fx: Effect; ps: ParamSpec; setVal: (k: string, v: number | string | boolean) => void; acc: Acc }) {
  const playhead = useEditor((s) => s.playhead);
  const p = fx.params[ps.key] ?? { value: ps.default };
  const tRel = playhead - clip.start;
  if (fx.type === 'stabilize' && ps.key === 'motion') return <StabilizeAnalysisRow seq={seq} clip={clip} fx={fx} />;
  if (fx.type === 'stabilize' && ps.key === 'smoothness' && fx.params.method?.value === 'lock') return null;
  if (fx.type === 'stabilize' && ps.key === 'crop') {
    // How far it zooms in to keep the moved frame's edges out of view.
    const st = stabilizeState(seq, clip, fx);
    return (
      <Row label={ps.label}>
        <Checkbox checked={!!p.value} onChange={(v) => setVal(ps.key, v)} />
        {st.kind === 'ok' && !!p.value && <span className="insp-meta tnum stab-zoom">{`Zooms to ${Math.round(Math.min(st.needed, MAX_AUTO_ZOOM) * 100)}%`}</span>}
      </Row>
    );
  }
  if (ps.kind === 'data') return null;
  if (ps.kind === 'bool') return <Row label={ps.label}><Checkbox checked={!!p.value} onChange={(v) => setVal(ps.key, v)} /></Row>;
  if (ps.kind === 'color') return <Row label={ps.label}><ColorField value={String(p.value)} onChange={(v) => setVal(ps.key, v)} /></Row>;
  if (fx.type === 'aiMask' && ps.key === 'mask') return <MaskAnalysisRow seq={seq} clip={clip} fx={fx} />;
  if (ps.kind === 'enum' && ps.key === 'file')
    return (
      <Row label={ps.label}>
        <Button
          small
          icon="folderOpen"
          onClick={async () => {
            const [f] = await window.veyra.dialog.openFiles({ title: 'Choose a LUT', filters: [{ name: '3D LUT', extensions: ['cube'] }] });
            if (f) setVal(ps.key, f);
          }}
        >
          {p.value ? baseName(String(p.value)) : 'Choose .cube file'}
        </Button>
      </Row>
    );
  if (ps.kind === 'enum') return <Row label={ps.label}><Select<string> value={String(p.value)} options={ps.options ?? []} onChange={(v) => setVal(ps.key, v)} /></Row>;
  const v = evalAny(p as Param<number>, tRel, p.value as number);
  const lo = ps.softMin ?? ps.min ?? -100;
  const hi = ps.softMax ?? ps.max ?? 100;
  return (
    <Row label={ps.label} keyframe={ps.animatable ? <KeyframeButton seq={seq} clip={clip} acc={acc} ids={[clip.id]} /> : undefined}>
      <NumberField value={v} onChange={(x) => setVal(ps.key, x)} min={ps.min} max={ps.max} step={ps.step ?? (hi - lo > 20 ? 1 : 0.01)} unit={ps.unit ? (ps.unit === '%' || ps.unit === '°' ? ps.unit : ` ${ps.unit}`) : ''} defaultValue={ps.default as number} />
      <Slider value={v} min={lo} max={hi} onChange={(x) => setVal(ps.key, Number(x.toFixed(3)))} defaultValue={ps.default as number} bipolar={lo < 0 && hi > 0} />
    </Row>
  );
}

/** Status of a Subject mask's analysis, with the button that runs it. */
function MaskAnalysisRow({ seq, clip, fx }: { seq: Sequence; clip: Clip; fx: Effect }) {
  const path = String(fx.params.mask?.value ?? '');
  const model = String(fx.params.model?.value ?? 'modnet');
  const [st, setSt] = useState<MaskState | null>(null);
  const [busy, setBusy] = useState(isAnalyzing(clip.id));
  useEffect(() => {
    let live = true;
    void maskState(seq, clip, path, model).then((r) => live && setSt(r));
    return () => {
      live = false;
    };
  }, [seq, clip, path, model]);
  const [text, tip] = !st
    ? ['', '']
    : st.kind === 'ok'
      ? [`${st.frames} ${st.frames === 1 ? 'frame' : 'frames'}`, 'Masks for every frame the clip shows are ready.']
      : st.kind === 'none'
        ? ['Not analyzed', 'Analyze the clip once to find the subject in each frame.']
        : st.kind === 'missing'
          ? ['Not found', 'The analysis isn’t on this computer, or the AI cache was cleared. Analyze the clip again.']
          : [st.short, st.reason];
  return (
    <Row label="Analysis">
      <span className={cx('mask-status', st && st.kind !== 'ok' && 'warn')} data-tip={busy ? undefined : tip}>
        {busy ? 'Analyzing…' : text}
      </span>
      <Button
        small
        variant={st?.kind === 'ok' ? 'default' : 'primary'}
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await analyzeMask(seq.id, clip.id, fx.id);
          } finally {
            setBusy(false);
          }
        }}
      >
        {st?.kind === 'ok' ? 'Analyze again' : 'Analyze'}
      </Button>
    </Row>
  );
}

/** Status of a Stabilize effect's analysis, with the button that runs it. */
function StabilizeAnalysisRow({ seq, clip, fx }: { seq: Sequence; clip: Clip; fx: Effect }) {
  const progress = useStabilizeProgress(clip.id);
  const st = stabilizeState(seq, clip, fx);
  const pct = (z: number) => `${Math.round(z * 100)}%`;
  const [text, tip, warn] =
    st.kind === 'ok'
      ? [
          `${st.frames} ${st.frames === 1 ? 'frame' : 'frames'}`,
          st.needed > MAX_AUTO_ZOOM ? `Hiding every edge would take ${pct(st.needed)} zoom, so edges show on the shakiest frames. More smoothing or Hold still with less shake helps.` : 'Motion for every frame the clip shows is measured.',
          st.needed > MAX_AUTO_ZOOM,
        ]
      : st.kind === 'none'
        ? ['Not analyzed', 'Analyze the clip once to measure how the camera moves.', true]
        : ['Out of date', st.reason, true];
  return (
    <Row label="Analysis">
      <span className={cx('mask-status', warn && progress == null && 'warn')} data-tip={progress != null ? undefined : tip}>
        {progress != null ? `Analyzing ${Math.round(progress * 100)}%` : text}
      </span>
      {progress != null ? (
        <Button small onClick={() => useEditor.getState().jobs[`stabilize-${clip.id}`]?.cancel?.()}>
          Cancel
        </Button>
      ) : (
        <Button small variant={st.kind === 'ok' ? 'default' : 'primary'} onClick={() => void analyzeStabilize(seq.id, clip.id, fx.id)}>
          {st.kind === 'ok' ? 'Analyze again' : 'Analyze'}
        </Button>
      )}
    </Row>
  );
}

function TransitionProps({ seq, tr }: { seq: Sequence; tr: Transition }) {
  const f = frameDuration(seq.settings.frameRate);
  const isAudio = seq.audioTracks.some((t) => t.id === tr.trackId);
  const upd = (label: string, fn: (t: Draft<Transition>) => void) =>
    act(label, (p) => {
      const s = p.sequences[seq.id];
      const t = s.transitions[tr.id];
      if (t) fn(t);
      fixTransitions(s as Sequence);
    });
  return (
    <Section title="Transition">
      <Row label="Type">
        <Select<string> value={tr.kind} options={TRANSITIONS.filter((x) => isAudio === (x.kind === 'crossfade')).map((x) => ({ value: x.kind, label: x.name }))} onChange={(v) => upd('Change transition', (t) => void (t.kind = v as Transition['kind']))} />
      </Row>
      <Row label="Duration">
        <NumberField value={Math.round(tr.duration / f)} min={1} max={600} unit=" fr" onChange={(v) => upd('Transition duration', (t) => void (t.duration = Math.round(v) * f))} />
        <span className="insp-meta tnum">{formatTimecode(tr.duration, seq.settings.frameRate)}</span>
      </Row>
      {/* A fade has one placement: it starts at the clip's start or ends at its end. */}
      {tr.fromClipId && tr.toClipId && (
        <Row label="Alignment">
          <Segmented value={tr.align === 1 ? 'end' : tr.align === 0 ? 'start' : 'center'} onChange={(v) => upd('Transition alignment', (t) => void (t.align = v === 'end' ? 1 : v === 'start' ? 0 : 0.5))} options={[{ value: 'end', label: 'End at cut' }, { value: 'center', label: 'Center' }, { value: 'start', label: 'Start at cut' }]} />
        </Row>
      )}
      <Row label="Easing">
        <Select<Interp> value={tr.easing} options={[{ value: 'linear', label: 'Linear' }, { value: 'ease', label: 'Ease in and out' }, { value: 'easeIn', label: 'Ease in' }, { value: 'easeOut', label: 'Ease out' }]} onChange={(v) => upd('Transition easing', (t) => void (t.easing = v))} />
      </Row>
    </Section>
  );
}

/** A video clip and its linked audio, selected together by a click: treat them as one. */
function isLinkedPair(clips: Clip[]): boolean {
  return clips.length === 2 && !!clips[0].linkId && clips[0].linkId === clips[1].linkId;
}

/** ffprobe reports demuxer families ("mov,mp4,m4a,…"); show the format people know. */
function containerLabel(container: string, path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  const byExt: Record<string, string> = { mov: 'QuickTime', mp4: 'MPEG-4', m4v: 'MPEG-4', m4a: 'MPEG-4 audio', '3gp': '3GPP', mxf: 'MXF', mkv: 'Matroska', webm: 'WebM', avi: 'AVI', mts: 'AVCHD', m2ts: 'AVCHD', ts: 'MPEG transport stream', wav: 'WAVE', aif: 'AIFF', aiff: 'AIFF', mp3: 'MP3', flac: 'FLAC', ogg: 'Ogg', png: 'PNG', jpg: 'JPEG', jpeg: 'JPEG', tif: 'TIFF', tiff: 'TIFF', exr: 'OpenEXR', dpx: 'DPX', gif: 'GIF', webp: 'WebP', heic: 'HEIF' };
  return byExt[ext] ?? container.split(',')[0].toUpperCase();
}

function MediaInfo({ m }: { m: MediaItem }) {
  const folder = m.path.replace(/[\\/][^\\/]*$/, '');
  const rows: [string, ReactNode][] = [
    [
      'Folder',
      <span className="kv-path" key="p">
        <span className="sel-text" title={m.path}>
          <bdi>{folder}</bdi>
        </span>
        <IconButton icon="folder" tip="Show in folder" onClick={() => void window.veyra.app.showItemInFolder(m.path)} />
      </span>,
    ],
    ['Type', m.kind === 'video' ? 'Video' : m.kind === 'audio' ? 'Audio' : 'Still image'],
    ['Format', containerLabel(m.container, m.path)],
  ];
  if (m.kind !== 'image') rows.push(['Duration', formatDuration(m.duration)]);
  if (m.video) {
    rows.push(['Resolution', `${m.video.width} × ${m.video.height}${m.video.rotation ? ` (rotated ${m.video.rotation}°)` : ''}`]);
    if (m.kind === 'video') rows.push(['Frame rate', `${rateLabel(m.video.frameRate)} fps${m.video.vfr ? ' (variable)' : ''}`]);
    rows.push(['Codec', `${codecLabel(m.video.codec)}${m.video.bitDepth > 8 ? `, ${m.video.bitDepth}-bit` : ''}${m.video.hasAlpha ? ', alpha' : ''}`]);
    if (m.video.colorTransfer || m.video.colorPrimaries) rows.push(['Color', colorDescription(m.video) ?? [m.video.colorPrimaries, m.video.colorTransfer].filter(Boolean).join(' / ')]);
  }
  if (m.audio) {
    rows.push(['Audio', `${codecLabel(m.audio.codec)}, ${m.audio.sampleRate / 1000} kHz, ${m.audio.channels} ch${m.audio.streams > 1 ? `, ${m.audio.streams} streams` : ''}`]);
    const placed = audioStreamsToPlace(m.audio);
    if (m.audio.streams > placed.length) rows.push(['Left out', m.audio.tracks!.map((_, i) => i).filter((i) => !placed.includes(i)).map((i) => streamLabel(m.audio!, i)).join(', ')]);
  }
  rows.push(['Size', `${(m.size / 1048576).toFixed(1)} MB`]);
  if (m.timecodeStart) rows.push(['Start timecode', m.timecodeStart]);
  return (
    <>
      <div className="insp-title">
        <div className="insp-name-static">{m.name}</div>
      </div>
      <Section title="File">
        <dl className="kv">
          {rows.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </Section>
      <Section title="Playback">
        {!m.decodable && (
          <p className="insp-hint">
            {m.optimized ? 'Plays from an optimized copy because the GPU decoder can’t read the original codec. Exports use the optimized copy at full resolution.' : 'This format needs an optimized copy before it can play.'}
          </p>
        )}
        {!m.decodable && !m.optimized && (
          <Button icon="wand" onClick={() => void ensurePlayable(m.id)}>
            Create optimized media
          </Button>
        )}
        {m.kind === 'video' && (
          <Row label="Proxy">
            {m.proxy ? <span className="insp-meta">{m.proxy.width}×{m.proxy.height} proxy ready</span> : <span className="insp-meta">None</span>}
            <Button small onClick={() => void createProxy(m.id)}>
              {m.proxy ? 'Rebuild' : 'Create proxy'}
            </Button>
          </Row>
        )}
      </Section>
      <Section title="Notes" defaultOpen={!!m.notes}>
        <textarea className="field insp-textarea" defaultValue={m.notes} key={m.id} rows={3} placeholder="Notes for this clip" onKeyDown={(e) => e.stopPropagation()} onBlur={(e) => e.target.value !== m.notes && act('Media notes', (p) => void (p.media[m.id].notes = e.target.value))} />
      </Section>
    </>
  );
}

function SequenceInfo({ seq }: { seq: Sequence }) {
  const s = seq.settings;
  const clipCount = Object.keys(seq.clips).length;
  const photo = useProject((p) => p.mode === 'photo');
  if (photo)
    return (
      <>
        <div className="insp-title">
          <div className="insp-name-static">Canvas</div>
          <div className="insp-meta tnum">
            {s.width}×{s.height} px, {seq.videoTracks.length} layer{seq.videoTracks.length === 1 ? '' : 's'}
          </div>
        </div>
        <Section title="Canvas">
          <Button icon="settings" onClick={() => useEditor.setState({ dialog: { kind: 'canvas' } })}>
            Canvas size and background…
          </Button>
          <p className="insp-hint">Select a layer to edit its position, size, crop, opacity, blend mode and effects. Every change stays editable: nothing is baked into the pixels until you export.</p>
        </Section>
      </>
    );
  return (
    <>
      <div className="insp-title">
        <div className="insp-name-static">{seq.name}</div>
        <div className="insp-meta tnum">
          {s.width}×{s.height}, {rateLabel(s.frameRate)} fps, {s.sampleRate / 1000} kHz, {clipCount} clip{clipCount === 1 ? '' : 's'}
        </div>
      </div>
      <Section title="Sequence">
        <Button icon="settings" onClick={() => useEditor.setState({ dialog: { kind: 'sequenceSettings', sequenceId: seq.id } })}>
          Sequence settings…
        </Button>
        <p className="insp-hint">Select a clip in the timeline to edit its transform, opacity, speed, audio and effects. Select a transition to change its type and duration.</p>
      </Section>
      <Section title="Master audio">
        <Row label="Volume">
          <NumberField value={seq.master.volume} min={-60} max={12} step={0.1} unit=" dB" onChange={(v) => actSeq('Master volume', (d) => void (d.master.volume = v))} defaultValue={0} />
          <Slider value={seq.master.volume} min={-60} max={12} defaultValue={0} onChange={(v) => actSeq('Master volume', (d) => void (d.master.volume = Math.round(v * 10) / 10))} />
        </Row>
        <Row label="Loudness target">
          <Select<number> value={seq.master.loudnessTarget} options={[{ value: -14, label: '−14 LUFS (streaming)' }, { value: -16, label: '−16 LUFS (podcast)' }, { value: -23, label: '−23 LUFS (EBU R128)' }, { value: -24, label: '−24 LUFS (ATSC A/85)' }]} onChange={(v) => actSeq('Loudness target', (d) => void (d.master.loudnessTarget = v))} />
        </Row>
      </Section>
    </>
  );
}

export type { Time };

/** Channel count of one audio stream of a file. */
function streamChannels(a: MediaAudioInfo, stream: number): number {
  return a.tracks?.[stream]?.channels ?? a.channels;
}

/** "Stream 2: AAC, 4 ch" with a note when nothing can decode it. */
function streamLabel(a: MediaAudioInfo, i: number): string {
  const t = a.tracks?.[i];
  if (!t) return `Stream ${i + 1}`;
  const codec = usableAudioCodec(t.codec) ? codecLabel(t.codec) : 'unsupported codec';
  return `Stream ${i + 1}: ${codec}, ${t.channels} ch${t.language ? `, ${t.language}` : ''}`;
}
