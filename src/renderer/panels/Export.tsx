/** Deliver page: export settings with live preflight, and the render queue. */
import { useEffect, useMemo, useState } from 'react';
import { FLICKS, formatTimecode, rateLabel, rateToFloat } from '@core/time';
import { getProject, useProject } from '../state/project';
import { useEditor } from '../state/editor';
import { setSettings, useSettings } from '../state/settings';
import { Button, Checkbox, cx, IconButton, NumberField, Segmented, Select, TextField, contextMenu } from '../ui/controls';
import { Icon } from '../ui/Icon';
import { cancelAllExports, cancelExport, clearFinished, defaultBitrate, enqueue, exportRange, outputPath, preflight, presetAvailability, presetById, PRESETS, removeExport, retryExport, useExports, type ExportItem, type ExportSettings, type Issue, type PresetId } from '../services/export';

const LAST_PRESET = 'veyra.export.preset';

/** Approximate bits per pixel per frame for size estimates of intraframe codecs. */
const INTRA_BPP: Partial<Record<PresetId, number>> = { 'prores-hq': 3.54, prores: 2.37, 'dnxhr-hq': 3.54 };

function fmtBytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(n < 100 * 1024 ** 2 ? 1 : 0)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

function fmtEta(sec: number | null): string {
  if (sec == null || !Number.isFinite(sec)) return '';
  const s = Math.round(sec);
  if (s < 60) return `${s} s left`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${s % 60} s left`;
  return `${Math.floor(m / 60)} h ${m % 60} min left`;
}

function even(n: number) {
  return Math.max(2, Math.round(n / 2) * 2);
}

export function ExportPanel() {
  const seqs = useProject((p) => Object.values(p.sequences).map((s) => ({ id: s.id, name: s.name })));
  const activeId = useProject((p) => p.activeSequenceId);
  const [seqId, setSeqId] = useState<string | null>(activeId);
  useEffect(() => {
    if (!seqId || !seqs.some((s) => s.id === seqId)) setSeqId(activeId ?? seqs[0]?.id ?? null);
  }, [activeId, seqs, seqId]);
  const seq = useProject((p) => (seqId ? (p.sequences[seqId] ?? null) : null));
  const offline = useEditor((s) => s.offline);
  const media = useProject((p) => p.media);
  const exportFolder = useSettings((s) => s.exportFolder);
  const [videosDir, setVideosDir] = useState('');
  useEffect(() => {
    void window.veyra.app.info().then((i) => setVideosDir(i.videos));
  }, []);

  const [availability, setAvailability] = useState<Record<PresetId, string | null> | null>(null);
  useEffect(() => {
    void presetAvailability().then(setAvailability);
  }, []);

  const [presetId, setPresetId] = useState<PresetId>(() => (localStorage.getItem(LAST_PRESET) as PresetId) || 'h264-high');
  const preset = presetById(presetId);
  const [range, setRange] = useState<'all' | 'inout'>('all');
  const [size, setSize] = useState<{ w: number; h: number; custom?: boolean } | null>(null);
  const [bitrate, setBitrate] = useState<number | null>(null);
  const [hw, setHw] = useState<ExportSettings['hw']>('no-preference');
  const [audio, setAudio] = useState(true);
  const [sampleRate, setSampleRate] = useState<number | null>(null);
  const [channels, setChannels] = useState(2);
  const [name, setName] = useState<string | null>(null);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [checking, setChecking] = useState(false);
  const running = useExports((s) => s.items.some((i) => i.status === 'rendering' || i.status === 'verifying'));

  // In/Out on the sequence → default to that range
  const hasInOut = !!seq && (seq.inPoint != null || seq.outPoint != null);
  useEffect(() => {
    setRange(hasInOut ? 'inout' : 'all');
  }, [seqId, hasInOut]);

  const folder = exportFolder ?? videosDir;
  const w = size?.w ?? seq?.settings.width ?? 1920;
  const h = size?.h ?? seq?.settings.height ?? 1080;
  const fps = seq ? rateToFloat(seq.settings.frameRate) : 25;
  const br = bitrate ?? defaultBitrate(preset, w, h, fps);
  const sr = sampleRate ?? seq?.settings.sampleRate ?? 48000;
  const fileName = name ?? seq?.name ?? 'Export';

  const settings: ExportSettings | null = seq
    ? { presetId, seqId: seq.id, range, width: w, height: h, bitrate: br, hw, audio: preset.hasVideo ? audio : true, sampleRate: preset.audioCodec === 'opus' ? 48000 : sr, channels, folder, name: fileName.trim() }
    : null;

  const key = JSON.stringify(settings);
  useEffect(() => {
    if (!settings || !availability) return;
    let live = true;
    setChecking(true);
    const t = setTimeout(() => {
      void preflight(settings, availability).then((r) => {
        if (!live) return;
        setIssues(r);
        setChecking(false);
      });
    }, 120);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // seq and media changes also invalidate (clips moved, media relinked)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, availability, seq, media, offline]);

  const sizeOptions = useMemo(() => {
    if (!seq) return [];
    const sw = seq.settings.width;
    const sh = seq.settings.height;
    const aspect = sw / sh;
    const opts = [{ value: `${sw}x${sh}`, label: `${sw} × ${sh} (sequence)` }];
    for (const hh of [2160, 1440, 1080, 720, 540, 360]) {
      if (hh >= sh * 2) continue;
      const ww = even(hh * aspect);
      const v = `${ww}x${hh}`;
      if (!opts.some((o) => o.value === v)) opts.push({ value: v, label: `${ww} × ${hh}` });
    }
    opts.push({ value: 'custom', label: 'Custom' });
    return opts;
  }, [seq]);
  const sizeValue = sizeOptions.some((o) => o.value === `${w}x${h}`) && !size?.custom ? `${w}x${h}` : 'custom';

  if (!seq || !settings)
    return (
      <div className="panel export">
        <div className="panel-head">
          <span className="panel-title">Export</span>
        </div>
        <div className="viewer-empty">Create or open a sequence to export it.</div>
      </div>
    );

  const { start, end } = exportRange(seq, range);
  const durationSec = Math.max(0, (end - start) / FLICKS);
  const estBits = preset.kind === 'wav' ? sr * channels * 24 * durationSec : preset.bpp ? (br + (settings.audio ? (preset.audioBitrate ?? 0) : 0)) * durationSec : INTRA_BPP[preset.id] ? w * h * fps * INTRA_BPP[preset.id]! * durationSec + (settings.audio ? sr * channels * 24 * durationSec : 0) : preset.audioBitrate && !preset.hasVideo ? preset.audioBitrate * durationSec : NaN;
  const errors = issues.filter((i) => i.level === 'error');

  const choosePreset = (id: PresetId) => {
    setPresetId(id);
    localStorage.setItem(LAST_PRESET, id);
    setBitrate(null);
  };
  const chooseFolder = async () => {
    const [dir] = await window.veyra.dialog.openFiles({ title: 'Export folder', directory: true, defaultPath: folder });
    if (dir) setSettings({ exportFolder: dir });
  };
  const submit = () => {
    if (errors.length || checking) return;
    enqueue(settings, getProject());
  };

  const groups = ['Delivery', 'Mastering', 'Audio only'] as const;

  return (
    <div className="panel export">
      <div className="panel-head">
        <span className="panel-title">Export</span>
        <span className="grow" />
        <span className="export-tc" title="Length of the export">
          {formatTimecode(end - start, seq.settings.frameRate)}
        </span>
      </div>
      <div className="export-form">
          <label className="ef-label">Sequence</label>
          <div className="ef-row">
            <Select value={seq.id} options={seqs.map((s) => ({ value: s.id, label: s.name }))} onChange={(v) => setSeqId(v)} style={{ flex: 1 }} />
          </div>

          <label className="ef-label">Range</label>
          <div className="ef-row">
            <Segmented
              value={range}
              onChange={setRange}
              options={[
                { value: 'all', label: 'Whole sequence' },
                { value: 'inout', label: 'In to Out' },
              ]}
            />
            <span className="ef-note">
              {formatTimecode(start, seq.settings.frameRate)} to {formatTimecode(end, seq.settings.frameRate)}
            </span>
          </div>

          <label className="ef-label">Format</label>
          <div className="ef-presets" role="listbox" aria-label="Format">
            {groups.map((g) => (
              <div key={g} className="ef-group">
                <div className="ef-group-name">{g}</div>
                {PRESETS.filter((p) => p.group === g).map((p) => {
                  const reason = availability?.[p.id] ?? null;
                  return (
                    <button key={p.id} role="option" aria-selected={p.id === presetId} className={cx('ef-preset', p.id === presetId && 'on', reason && 'unavailable')} onClick={() => choosePreset(p.id)} data-tip={reason ?? p.description}>
                      <span className="ef-preset-name">{p.name}</span>
                      <span className="ef-preset-ext">.{p.ext}</span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
          <div />
          <div className="ef-desc">{availability?.[preset.id] ? <span className="ef-unavail">{availability[preset.id]}</span> : preset.description}</div>

          <label className="ef-label">File</label>
          <div className="ef-row">
            <TextField value={fileName} onCommit={(v) => setName(v)} className="ef-name" />
            <span className="ef-ext">.{preset.ext}</span>
          </div>
          <label className="ef-label">Folder</label>
          <div className="ef-row">
            <button className="ef-folder" onClick={chooseFolder} data-tip="Choose the export folder">
              <Icon name="folder" />
              <span>
                <bdi>{folder || 'Choose…'}</bdi>
              </span>
            </button>
          </div>

          {preset.hasVideo && (
            <>
              <label className="ef-label">Frame size</label>
              <div className="ef-row">
                <Select
                  value={sizeValue}
                  options={sizeOptions}
                  onChange={(v) => {
                    if (v === 'custom') setSize({ w, h, custom: true });
                    else {
                      const [ww, hh] = v.split('x').map(Number);
                      setSize({ w: ww, h: hh });
                    }
                    setBitrate(null);
                  }}
                />
                {sizeValue === 'custom' && (
                  <>
                    <NumberField value={w} min={16} max={8192} step={2} precision={0} width={58} gesture={false} onChange={(v) => setSize({ w: Math.round(v), h, custom: true })} />
                    <span className="ef-x">×</span>
                    <NumberField value={h} min={16} max={8192} step={2} precision={0} width={58} gesture={false} onChange={(v) => setSize({ w, h: Math.round(v), custom: true })} />
                  </>
                )}
              </div>
              <label className="ef-label">Frame rate</label>
              <div className="ef-row">
                <span className="ef-value">{rateLabel(seq.settings.frameRate)} fps</span>
                <span className="ef-note">from the sequence</span>
              </div>
              {preset.bpp && (
                <>
                  <label className="ef-label">Bitrate</label>
                  <div className="ef-row">
                    <NumberField value={br / 1e6} min={0.2} max={400} step={0.5} precision={1} unit=" Mb/s" width={86} gesture={false} defaultValue={defaultBitrate(preset, w, h, fps) / 1e6} onChange={(v) => setBitrate(Math.round(v * 1e6))} title="Average video bitrate. Double-click to reset." />
                    <Select
                      value={hw}
                      onChange={setHw}
                      title="Which encoder to use"
                      options={[
                        { value: 'no-preference', label: 'Encoder: automatic' },
                        { value: 'prefer-hardware', label: 'Encoder: hardware' },
                        { value: 'prefer-software', label: 'Encoder: software' },
                      ]}
                    />
                  </div>
                </>
              )}
            </>
          )}

          <label className="ef-label">Audio</label>
          <div className="ef-row">
            {preset.hasVideo && <Checkbox checked={audio} onChange={setAudio} label="Include" />}
            <Select
              value={preset.audioCodec === 'opus' ? 48000 : sr}
              disabled={preset.audioCodec === 'opus' || (preset.hasVideo && !audio)}
              onChange={(v) => setSampleRate(v)}
              options={[
                { value: 44100, label: '44.1 kHz' },
                { value: 48000, label: '48 kHz' },
                { value: 96000, label: '96 kHz' },
              ]}
            />
            <Select
              value={channels}
              disabled={preset.hasVideo && !audio}
              onChange={setChannels}
              options={[
                { value: 1, label: 'Mono' },
                { value: 2, label: 'Stereo' },
              ]}
            />
          </div>

          <label className="ef-label">Estimate</label>
          <div className="ef-row">
            <span className="ef-value">{Number.isFinite(estBits) && durationSec > 0 ? `About ${fmtBytes(estBits / 8)}` : 'Depends on the picture'}</span>
          </div>

          <div />
          <div className="ef-issues" aria-live="polite">
            {issues.map((i, k) => (
              <div key={k} className={cx('ef-issue', i.level)}>
                <Icon name={i.level === 'error' ? 'warn' : 'info'} size={14} />
                <span>{i.text}</span>
              </div>
            ))}
          </div>

          <div />
          <div className="ef-actions">
            <Button variant="primary" icon="export" disabled={!!errors.length || checking || !availability} onClick={submit}>
              {running ? 'Add to queue' : 'Export'}
            </Button>
        </div>
      </div>
    </div>
  );
}

/** Render queue panel (Deliver layout, right of the viewer). */
export function ExportQueue() {
  const items = useExports((s) => s.items);
  const active = items.some((i) => i.status === 'queued' || i.status === 'rendering' || i.status === 'verifying');
  const finished = items.some((i) => i.status === 'done' || i.status === 'failed' || i.status === 'cancelled');
  return (
    <div className="panel export-queue">
      <div className="panel-head">
        <span className="panel-title">Render queue</span>
        <span className="panel-sub tnum">{items.length ? items.length : ''}</span>
        <span className="grow" />
        {active && (
          <Button small onClick={cancelAllExports}>
            Cancel all
          </Button>
        )}
        {finished && (
          <Button small onClick={clearFinished}>
            Clear finished
          </Button>
        )}
      </div>
      {items.length === 0 ? (
        <div className="eq-empty">Exports you start appear here with their progress. Each file is checked after rendering before it is marked as verified.</div>
      ) : (
        <div className="eq-list">
          {items.map((it) => (
            <QueueRow key={it.id} it={it} />
          ))}
        </div>
      )}
    </div>
  );
}

function QueueRow({ it }: { it: ExportItem }) {
  const busy = it.status === 'rendering' || it.status === 'verifying';
  const file = it.path.split(/[\\/]/).pop();
  const rate = it.snapshot.sequences[it.settings.seqId]?.settings.frameRate;
  const menu = (e: React.MouseEvent) =>
    contextMenu(e, [
      { label: 'Show in folder', disabled: it.status !== 'done', run: () => void window.veyra.app.showItemInFolder(it.path) },
      { label: 'Copy path', run: () => void navigator.clipboard.writeText(it.path) },
      { separator: true },
      { label: 'Retry', disabled: it.status !== 'failed' && it.status !== 'cancelled', run: () => retryExport(it.id) },
      { label: 'Cancel', disabled: !busy && it.status !== 'queued', run: () => cancelExport(it.id) },
      { label: 'Remove from list', disabled: busy, run: () => removeExport(it.id) },
    ]);
  return (
    <div className={cx('eq-row', it.status)} onContextMenu={menu}>
      <div className="eq-main">
        <span className="eq-file" title={it.path}>
          {file}
        </span>
        <span className="eq-meta">{it.preset.name}</span>
        <span className="eq-meta">{it.seqName}</span>
        {rate && <span className="eq-meta tnum">{formatTimecode(it.end - it.start, rate)}</span>}
        <span className="grow" />
        {it.status === 'done' && <IconButton icon="folder" tip="Show in folder" onClick={() => void window.veyra.app.showItemInFolder(it.path)} />}
        {(it.status === 'failed' || it.status === 'cancelled') && <IconButton icon="redo" tip="Retry" onClick={() => retryExport(it.id)} />}
        {busy || it.status === 'queued' ? <IconButton icon="close" tip="Cancel" onClick={() => cancelExport(it.id)} /> : <IconButton icon="close" tip="Remove from list" onClick={() => removeExport(it.id)} />}
      </div>
      {(busy || it.status === 'queued') && (
        <div className="eq-progress">
          <div className="eq-bar">
            <div className={cx('eq-fill', it.status === 'verifying' && 'indeterminate')} style={{ width: `${Math.round(it.progress * 100)}%` }} />
          </div>
          <span className="eq-stage">
            {it.stage}
            {it.status === 'rendering' && it.progress > 0 && ` ${Math.floor(it.progress * 100)} %`}
          </span>
          {it.status === 'rendering' && it.fps > 0 && <span className="eq-stat tnum">{it.fps.toFixed(1)} fps</span>}
          {it.status === 'rendering' && <span className="eq-stat tnum">{fmtEta(it.eta)}</span>}
        </div>
      )}
      {it.status === 'done' && it.verified && (
        <div className="eq-result ok">
          <Icon name="check" size={14} />
          <span>Verified</span>
          <span className="eq-detail">{it.verified.summary}</span>
          <span className="eq-detail tnum">{it.verified.durationSec.toFixed(2)} s</span>
          <span className="eq-detail tnum">{fmtBytes(it.verified.size)}</span>
          {it.verified.fullDecode ? <span className="eq-detail">{it.preset.hasVideo ? 'every frame decoded' : 'fully decoded'}</span> : it.verified.decodedFrames > 0 && <span className="eq-detail">test frames decoded</span>}
          {it.startedAt && it.finishedAt && <span className="eq-detail tnum">took {Math.max(1, Math.round((it.finishedAt - it.startedAt) / 1000))} s</span>}
        </div>
      )}
      {it.status === 'failed' && (
        <div className="eq-result error">
          <Icon name="warn" size={14} />
          <pre className="eq-error">{it.error}</pre>
        </div>
      )}
      {it.status === 'cancelled' && <div className="eq-result muted">Cancelled. Nothing was written.</div>}
    </div>
  );
}
