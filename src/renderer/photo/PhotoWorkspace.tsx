/**
 * Photo mode's own workspace: a tool rail, a tool options bar, the canvas, and a dock with
 * properties, history and layers. The Develop workspace swaps the dock for photo adjustments.
 */
import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from 'react';
import { canvas, layerOfClip } from '@core/photo';
import { store, useProject } from '../state/project';
import { useEditor } from '../state/editor';
import { keysFor, runCommand } from '../services/commands';
import { Button, Checkbox, ColorField, IconButton, NumberField, Segmented, Select, Split, cx, showMenu } from '../ui/controls';
import { Icon } from '../ui/Icon';
import { Inspector } from '../panels/Inspector';
import { LayersPanel } from '../panels/Layers';
import { useSizes } from '../app/sizes';
import { PhotoCanvas, cropControl } from './PhotoCanvas';
import { isBrushTool, photoState, resetColors, setBrush, setOptions, setTool, swapColors, usePhoto, type BrushTool, type PhotoTool, type SelectOp } from './state';
import { getCloneSource, onCloneSource } from './paint';
import { zoomActual, zoomFit, zoomStep } from './view';

const Develop = lazy(() => import('./Develop').then((m) => ({ default: m.DevelopPanel })));

export function PhotoWorkspace() {
  const ws = usePhoto((s) => s.workspace);
  const [cols, setCols] = useSizes(`photo-${ws}:cols`, ws === 'develop' ? [0.72, 0.28] : [0.75, 0.25]);
  return (
    <div className="photo-ws">
      {ws === 'edit' && <OptionsBar />}
      <div className="photo-main">
        {ws === 'edit' && <ToolRail />}
        <Split dir="row" sizes={cols} onSizes={setCols} min={260}>
          <PhotoCanvas />
          {ws === 'develop' ? (
            <Suspense fallback={<div className="panel" />}>
              <Develop />
            </Suspense>
          ) : (
            <Dock />
          )}
        </Split>
      </div>
    </div>
  );
}

// ─── tool rail ─────────────────────────────────────────────────────────────

interface ToolInfo {
  tool: PhotoTool;
  label: string;
  icon: string;
  cmd: string;
}

const T = (tool: PhotoTool, label: string, icon: string, cmd: string): ToolInfo => ({ tool, label, icon, cmd });

/** Slots on the rail; tools sharing a slot share a key (pressing it again switches between them). */
const RAIL: (ToolInfo[] | null)[] = [
  [T('move', 'Move', 'move', 'ptool.move')],
  [T('marquee', 'Rectangle select', 'marquee', 'ptool.marquee'), T('ellipse', 'Ellipse select', 'ellipseSel', 'ptool.marquee')],
  [T('lasso', 'Lasso', 'lasso', 'ptool.lasso'), T('polygon', 'Polygon lasso', 'polygonSel', 'ptool.lasso')],
  [T('wand', 'Magic wand', 'wand', 'ptool.wand'), T('object', 'Object select', 'objectSel', 'ptool.wand')],
  [T('crop', 'Crop', 'crop', 'ptool.crop')],
  [T('eyedropper', 'Eyedropper', 'eyedropper', 'ptool.eyedropper')],
  null,
  [T('heal', 'Healing brush', 'heal', 'ptool.heal'), T('remove', 'Remove tool', 'removeTool', 'ptool.heal')],
  [T('clone', 'Clone stamp', 'stamp', 'ptool.clone')],
  [T('brush', 'Brush', 'brush', 'ptool.brush')],
  [T('eraser', 'Eraser', 'eraser', 'ptool.eraser')],
  [T('gradient', 'Gradient', 'gradient', 'ptool.gradient'), T('fill', 'Paint bucket', 'bucket', 'ptool.gradient')],
  [T('text', 'Text', 'text', 'ptool.text')],
  null,
  [T('hand', 'Hand', 'hand', 'ptool.hand')],
  [T('zoom', 'Zoom', 'zoom', 'ptool.zoom')],
];

export const TOOL_INFO: Record<PhotoTool, ToolInfo> = Object.fromEntries(RAIL.flatMap((s) => s ?? []).map((t) => [t.tool, t])) as Record<PhotoTool, ToolInfo>;

function ToolRail() {
  const tool = usePhoto((s) => s.tool);
  // the tool each shared slot shows when another slot is active
  const [last, setLast] = useState<Record<number, PhotoTool>>({});
  useEffect(() => {
    RAIL.forEach((slot, i) => {
      if (slot && slot.length > 1 && slot.some((t) => t.tool === tool)) setLast((l) => (l[i] === tool ? l : { ...l, [i]: tool }));
    });
  }, [tool]);
  return (
    <nav className="ptools" aria-label="Tools" onPointerDown={() => useEditor.setState({ focus: 'program' })}>
      {RAIL.map((slot, i) => {
        if (!slot) return <span key={i} className="ptools-sep" />;
        const active = slot.find((t) => t.tool === tool);
        const shown = active ?? slot.find((t) => t.tool === last[i]) ?? slot[0];
        const more = slot.length > 1;
        const menu = (e: React.MouseEvent<HTMLButtonElement>) => {
          e.preventDefault();
          const r = e.currentTarget.getBoundingClientRect();
          showMenu(
            slot.map((t) => ({ label: t.label, icon: t.icon, keys: keysFor(t.cmd)[0], checked: t.tool === tool, run: () => setTool(t.tool) })),
            r.right + 4,
            r.top,
          );
        };
        return (
          <button
            key={i}
            type="button"
            className={cx('ptool', active && 'on', more && 'more')}
            aria-label={shown.label}
            aria-pressed={!!active}
            data-tool={shown.tool}
            data-tip={`${shown.label}${more ? ' (right-click for more)' : ''}\u0000${keysFor(shown.cmd)[0] ?? ''}`}
            onClick={() => setTool(shown.tool)}
            onContextMenu={more ? menu : undefined}
          >
            <Icon name={shown.icon} size={18} />
          </button>
        );
      })}
      <span className="grow" />
      <Swatches />
    </nav>
  );
}

function Swatches() {
  const fg = usePhoto((s) => s.fg);
  const bg = usePhoto((s) => s.bg);
  return (
    <div className="pswatch">
      <span className="pswatch-bg" data-tip="Background color">
        <ColorField value={bg} onChange={(c) => usePhoto.setState({ bg: c })} title="Background color" />
      </span>
      <span className="pswatch-fg" data-tip="Foreground color">
        <ColorField value={fg} onChange={(c) => usePhoto.setState({ fg: c })} title="Foreground color" />
      </span>
      <button type="button" className="pswatch-swap" aria-label="Swap colors" data-tip={`Swap colors\u0000${keysFor('color.swap')[0] ?? ''}`} onClick={swapColors}>
        <Icon name="swap" size={11} />
      </button>
      <button type="button" className="pswatch-reset" aria-label="Default colors" data-tip={`Default colors\u0000${keysFor('color.reset')[0] ?? ''}`} onClick={resetColors}>
        <span />
        <span />
      </button>
    </div>
  );
}

// ─── options bar ───────────────────────────────────────────────────────────

const RATIOS = ['free', '1:1', '4:5', '5:4', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16'].map((r) => ({ value: r, label: r === 'free' ? 'Free ratio' : r }));

function OptionsBar() {
  const tool = usePhoto((s) => s.tool);
  const info = TOOL_INFO[tool];
  return (
    <div className="popts" onPointerDown={() => useEditor.setState({ focus: 'program' })}>
      <span className="popts-tool">
        <Icon name={info.icon} size={16} />
        <span>{info.label}</span>
      </span>
      <span className="popts-sep" />
      <ToolOptions tool={tool} />
      <span className="grow" />
      <TargetSwitch />
    </div>
  );
}

function ToolOptions({ tool }: { tool: PhotoTool }) {
  const o = usePhoto((s) => s.options);
  if (isBrushTool(tool)) return <BrushOpts tool={tool} />;
  switch (tool) {
    case 'marquee':
    case 'ellipse':
    case 'lasso':
    case 'polygon':
    case 'wand':
      return (
        <>
          <SelectOpSwitch />
          {tool !== 'wand' && (
            <Opt label="Feather">
              <NumberField value={o.feather} min={0} max={500} unit=" px" width={64} onChange={(v) => setOptions({ feather: v })} />
            </Opt>
          )}
          {tool !== 'marquee' && tool !== 'wand' && <Checkbox label="Smooth edges" checked={o.antiAlias} onChange={(v) => setOptions({ antiAlias: v })} />}
          {(tool === 'marquee' || tool === 'ellipse') && (
            <Opt label="Ratio">
              <Select value={o.marqueeRatio} options={RATIOS} onChange={(v) => setOptions({ marqueeRatio: v })} />
            </Opt>
          )}
          {tool === 'wand' && (
            <>
              <Opt label="Tolerance">
                <NumberField value={o.wandTolerance} min={0} max={255} width={56} onChange={(v) => setOptions({ wandTolerance: v })} />
              </Opt>
              <Checkbox label="Contiguous" checked={o.wandContiguous} onChange={(v) => setOptions({ wandContiguous: v })} />
              <Checkbox label="All layers" checked={o.wandSampleAll} onChange={(v) => setOptions({ wandSampleAll: v })} />
            </>
          )}
          {tool === 'polygon' && <span className="popts-hint">Click to add corners, double-click or Enter to close</span>}
        </>
      );
    case 'object':
      return <ObjectOpts />;
    case 'remove':
      return <RemoveOpts />;
    case 'fill':
      return (
        <>
          <Opt label="Tolerance">
            <NumberField value={o.fillTolerance} min={0} max={255} width={56} onChange={(v) => setOptions({ fillTolerance: v })} />
          </Opt>
          <Checkbox label="Contiguous" checked={o.fillContiguous} onChange={(v) => setOptions({ fillContiguous: v })} />
          <Checkbox label="All layers" checked={o.fillSampleAll} onChange={(v) => setOptions({ fillSampleAll: v })} />
        </>
      );
    case 'gradient':
      return (
        <>
          <Segmented
            value={o.gradientKind}
            options={[
              { value: 'linear', label: 'Linear' },
              { value: 'radial', label: 'Radial' },
            ]}
            onChange={(v) => setOptions({ gradientKind: v })}
          />
          <Opt label="To">
            <Select
              value={o.gradientTo}
              options={[
                { value: 'background', label: 'Background color' },
                { value: 'transparent', label: 'Transparent' },
              ]}
              onChange={(v) => setOptions({ gradientTo: v })}
            />
          </Opt>
          <span className="popts-hint">Drag across the canvas. Shift keeps the angle to 45° steps</span>
        </>
      );
    case 'eyedropper':
      return (
        <>
          <Opt label="Sample">
            <Select
              value={o.sampleSize}
              options={[
                { value: 1, label: 'Point' },
                { value: 3, label: '3 by 3 average' },
                { value: 5, label: '5 by 5 average' },
                { value: 11, label: '11 by 11 average' },
              ]}
              onChange={(v) => setOptions({ sampleSize: v })}
            />
          </Opt>
          <span className="popts-hint">Click to pick the foreground color, Alt-click for the background</span>
        </>
      );
    case 'crop':
      return (
        <>
          <Opt label="Ratio">
            <Select value={o.cropRatio} options={RATIOS} onChange={(v) => setOptions({ cropRatio: v })} />
          </Opt>
          <Checkbox label="Delete cropped pixels" checked={o.cropDelete} onChange={(v) => setOptions({ cropDelete: v })} />
          <Button small variant="ghost" onClick={() => cropControl.reset?.()}>
            Reset
          </Button>
          <Button small variant="primary" icon="check" onClick={() => cropControl.apply?.()}>
            Crop
          </Button>
        </>
      );
    case 'move':
      return <span className="popts-hint">Drag the layer or its handles. Arrow keys nudge by 1 px, with Shift by 10 px</span>;
    case 'text':
      return <span className="popts-hint">Click on the canvas to add text. Edit the words and font in Properties</span>;
    case 'hand':
    case 'zoom':
      return <ZoomOpts />;
  }
  return null;
}

function ObjectOpts() {
  const o = usePhoto((s) => s.options);
  const hint = usePhoto((s) => s.aiHint);
  return (
    <>
      <SelectOpSwitch />
      <Opt label="Feather">
        <NumberField value={o.feather} min={0} max={500} unit=" px" width={64} onChange={(v) => setOptions({ feather: v })} />
      </Opt>
      <Checkbox label="Show objects under the pointer" checked={o.objectHover} onChange={(v) => setOptions({ objectHover: v })} />
      <Button small variant="ghost" icon="sparkle" onClick={() => void runCommand('select.subject')}>
        Select subject
      </Button>
      <Select
        value={o.subjectModel}
        title="What Select subject and Remove background look for"
        options={[
          { value: 'auto', label: 'Automatic' },
          { value: 'birefnet-lite', label: 'Any subject, needs a GPU' },
          { value: 'modnet', label: 'People, quick' },
        ]}
        onChange={(v) => setOptions({ subjectModel: v })}
      />
      <span className="popts-hint">{hint ? `${hint}…` : 'Click an object, or drag a box around it. Shift adds, Alt subtracts'}</span>
    </>
  );
}

function RemoveOpts() {
  const o = usePhoto((s) => s.options);
  return (
    <>
      <Opt label="Size">
        <NumberField value={o.removeSize} min={1} max={2500} unit=" px" width={70} onChange={(v) => setOptions({ removeSize: Math.round(v) })} />
      </Opt>
      <Opt label="Fill">
        <Segmented
          value={o.removeModel}
          options={[
            { value: 'migan', label: 'Fast', tip: 'MI-GAN: quick, best for small things' },
            { value: 'lama', label: 'Detailed', tip: 'LaMa: better for larger areas, slower' },
          ]}
          onChange={(v) => setOptions({ removeModel: v })}
        />
      </Opt>
      <Checkbox label="All layers" checked={o.removeSampleAll} onChange={(v) => setOptions({ removeSampleAll: v })} />
      <span className="popts-hint">Paint over what to remove. It goes on a new layer unless a pixel layer is selected</span>
    </>
  );
}

function ZoomOpts() {
  const z = usePhoto((s) => s.scale);
  const dpr = window.devicePixelRatio || 1;
  return (
    <>
      <IconButton icon="zoomOut" tip="Zoom out" keys={keysFor('pview.zoomOut')[0]} onClick={() => zoomStep(-1)} />
      <span className="popts-zoom tnum">{Math.round((z / dpr) * 100)} %</span>
      <IconButton icon="zoom" tip="Zoom in" keys={keysFor('pview.zoomIn')[0]} onClick={() => zoomStep(1)} />
      <Button small variant="ghost" onClick={zoomFit}>
        Fit on screen
      </Button>
      <Button small variant="ghost" onClick={zoomActual}>
        Actual pixels
      </Button>
    </>
  );
}

function Opt({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="popt">
      <span>{label}</span>
      {children}
    </label>
  );
}

function SelectOpSwitch() {
  const op = usePhoto((s) => s.options.selectOp);
  return (
    <Segmented<SelectOp>
      className="popts-ops"
      value={op}
      options={[
        { value: 'new', icon: 'marquee', tip: 'New selection' },
        { value: 'add', icon: 'plus', tip: 'Add to selection (Shift)' },
        { value: 'subtract', icon: 'minus', tip: 'Subtract from selection (Alt)' },
        { value: 'intersect', icon: 'merge', tip: 'Intersect with selection (Shift+Alt)' },
      ]}
      onChange={(v) => setOptions({ selectOp: v })}
    />
  );
}

function BrushOpts({ tool }: { tool: BrushTool }) {
  const b = usePhoto((s) => s.options[tool]);
  const o = usePhoto((s) => s.options);
  const src = useSyncExternalStore(onCloneSource, getCloneSource);
  return (
    <>
      <Opt label="Size">
        <NumberField value={b.size} min={1} max={2500} unit=" px" width={70} onChange={(v) => setBrush(tool, { size: Math.round(v) })} />
      </Opt>
      <Opt label="Hardness">
        <NumberField value={b.hardness} min={0} max={100} unit=" %" width={60} onChange={(v) => setBrush(tool, { hardness: v })} />
      </Opt>
      {tool !== 'heal' && (
        <Opt label="Opacity">
          <NumberField value={b.opacity} min={1} max={100} unit=" %" width={60} onChange={(v) => setBrush(tool, { opacity: v })} />
        </Opt>
      )}
      <Opt label="Flow">
        <NumberField value={b.flow} min={1} max={100} unit=" %" width={60} onChange={(v) => setBrush(tool, { flow: v })} />
      </Opt>
      <Opt label="Spacing">
        <NumberField value={b.spacing} min={1} max={200} unit=" %" width={60} onChange={(v) => setBrush(tool, { spacing: v })} />
      </Opt>
      <Checkbox label="Pressure sets size" checked={b.pressureSize} onChange={(v) => setBrush(tool, { pressureSize: v })} />
      {(tool === 'clone' || tool === 'heal') && (
        <>
          <Checkbox label="Aligned" checked={o.aligned} onChange={(v) => setOptions({ aligned: v })} />
          <Checkbox label="All layers" checked={o.sampleAll} onChange={(v) => setOptions({ sampleAll: v })} />
          <span className="popts-hint">{src ? `Source at ${Math.floor(src.x)}, ${Math.floor(src.y)}. Alt-click to move it` : 'Alt-click to set the source'}</span>
        </>
      )}
    </>
  );
}

/** Paint on the layer or its mask, when the selected layer has one. */
function TargetSwitch() {
  const target = usePhoto((s) => s.target);
  const hasMask = useProject((p) => {
    const seq = canvas(p);
    const id = useEditor.getState().selection[0];
    return !!(seq && id && seq.clips[id]?.video?.mask);
  });
  useEditor((s) => s.selection);
  useEffect(() => {
    if (!hasMask && photoState().target === 'mask') usePhoto.setState({ target: 'pixels' });
  }, [hasMask]);
  if (!hasMask) return null;
  return (
    <span className="popt" data-tip={`Where painting goes\u0000${keysFor('paint.target')[0] ?? ''}`}>
      <span>Paint on</span>
      <Segmented
        value={target}
        options={[
          { value: 'pixels', label: 'Layer' },
          { value: 'mask', label: 'Mask' },
        ]}
        onChange={(v) => usePhoto.setState({ target: v })}
      />
    </span>
  );
}

// ─── dock ──────────────────────────────────────────────────────────────────

function Dock() {
  const [rows, setRows] = useSizes('photo-dock:rows', [0.52, 0.48]);
  const tab = usePhoto((s) => s.dockTab);
  const tabs = (
    <div className="panel-tabs" role="tablist">
      {(
        [
          ['properties', 'Properties'],
          ['history', 'History'],
        ] as const
      ).map(([id, label]) => (
        <button key={id} type="button" role="tab" aria-selected={tab === id} className={cx(tab === id && 'on')} onClick={() => usePhoto.setState({ dockTab: id })}>
          {label}
        </button>
      ))}
    </div>
  );
  return (
    <Split dir="col" sizes={rows} onSizes={setRows} min={140}>
      {tab === 'history' ? <HistoryPanel tabs={tabs} /> : <Inspector tabs={tabs} />}
      <LayersPanel />
    </Split>
  );
}

function useHistory() {
  return useSyncExternalStore(
    (fn) => store.subscribe(fn),
    () => store.state,
  );
}

function HistoryPanel({ tabs }: { tabs: React.ReactNode }) {
  useHistory();
  const past = store.entries();
  const future = store.redoEntries();
  const name = useProject((p) => p.name);
  const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return (
    <div className="panel phistory">
      <div className="panel-head">{tabs}</div>
      <div className="phistory-list" role="listbox" aria-label="History">
        <button type="button" role="option" aria-selected={past.length === 0} className={cx('phistory-row', past.length === 0 && 'on')} onClick={() => store.jumpTo(-1)}>
          <Icon name="image" size={13} />
          <span className="grow">{name || 'Opened'}</span>
        </button>
        {past.map((e) => (
          <button key={`p${e.index}`} type="button" role="option" aria-selected={e.index === past.length - 1} className={cx('phistory-row', e.index === past.length - 1 && 'on')} onClick={() => store.jumpTo(e.index)}>
            <Icon name="history" size={13} />
            <span className="grow">{e.label}</span>
            <span className="phistory-at tnum">{time(e.at)}</span>
          </button>
        ))}
        {future.map((e, k) => (
          <button key={`f${k}`} type="button" role="option" aria-selected={false} className="phistory-row undone" onClick={() => store.jumpTo(past.length + k)}>
            <Icon name="history" size={13} />
            <span className="grow">{e.label}</span>
            <span className="phistory-at tnum">{time(e.at)}</span>
          </button>
        ))}
      </div>
      <div className="phistory-foot">
        {past.length + future.length === 0 ? 'Changes appear here. Click one to go back to it.' : `${past.length} ${past.length === 1 ? 'step' : 'steps'}${future.length ? `, ${future.length} undone` : ''}`}
      </div>
    </div>
  );
}

/** Zoom, pointer position and the selected layer for the status bar. */
export function PhotoStatus() {
  const z = usePhoto((s) => s.scale);
  const cur = usePhoto((s) => s.cursor);
  const ws = usePhoto((s) => s.workspace);
  const dpr = window.devicePixelRatio || 1;
  const layer = useProject((p) => {
    const seq = canvas(p);
    const id = useEditor.getState().selection[0];
    return seq && id ? (layerOfClip(seq, id)?.track.name ?? null) : null;
  });
  useEditor((s) => s.selection);
  return (
    <>
      {ws === 'edit' && layer && <span className="sb-item">{layer}</span>}
      <span className="sb-item tnum" data-tip="Pointer position in pixels">
        {cur ? `${cur.x}, ${cur.y}` : '–'}
      </span>
      <button type="button" className="sb-item sb-btn tnum" data-tip="Zoom. Click to fit on screen" onClick={zoomFit}>
        {Math.round((z / dpr) * 100)} %
      </button>
    </>
  );
}

/** Edit and Develop switcher for the title bar. */
export function PhotoWorkspaces() {
  const ws = usePhoto((s) => s.workspace);
  return (
    <nav className="tb-layouts" aria-label="Workspaces">
      {(
        [
          ['edit', 'Edit', 'pws.edit'],
          ['develop', 'Develop', 'pws.develop'],
        ] as const
      ).map(([id, label, cmd]) => (
        <button key={id} type="button" className={cx(ws === id && 'on')} data-tip={`${label} workspace\u0000${keysFor(cmd)[0] ?? ''}`} onClick={() => usePhoto.setState({ workspace: id })}>
          {label}
        </button>
      ))}
    </nav>
  );
}

