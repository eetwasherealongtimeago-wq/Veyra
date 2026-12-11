/**
 * Composite page: a clip's node composition. The graph builds the clip's picture from nodes
 * (its own picture, other media, text, shapes, merges, masks, effects, tracker-following
 * transforms); the result replaces the clip's picture on the timeline. The program viewer shows
 * the node being viewed, or the program.
 */
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { Draft } from 'immer';
import type { Clip, Comp, CompNode, CompNodeType, Param, Sequence } from '@core/model';
import { COMP_EFFECTS, COMP_NODES, compNodeSpec, connect, createComp, createCompNode, disconnect, insertNode, isSourceNode, nextNodeName, outputNode, removeNodes } from '@core/comp';
import type { ParamSpec } from '@core/effects';
import { isAnimated, setParamAt } from '@core/params';
import { frameDuration } from '@core/time';
import { trackedFrames } from '@core/tracking';
import { actSeq, useProject, useSequence } from '../state/project';
import { useEditor, toast } from '../state/editor';
import { useCompUi, useFocusClip } from '../state/focus';
import { frameAt } from '../services/tracker';
import { viewerEngine } from './Viewer';
import { EffectParam } from './Inspector';
import { Button, Checkbox, IconButton, Switch, TextField, cx, showMenu, contextMenu, type MenuItem } from '../ui/controls';
import { Icon } from '../ui/Icon';


const NODE_W = 152;
const HEAD_H = 24;
const ROW_H = 18;

function nodeHeight(node: CompNode): number {
  const n = compNodeSpec(node)?.inputs.length ?? 0;
  return HEAD_H + Math.max(1, n) * ROW_H + 6;
}
const inPortY = (i: number) => HEAD_H + ROW_H * i + ROW_H / 2 + 2;
const outPortY = HEAD_H / 2;

/** The clip the page works on and its composition. */
function useTarget(): { seq: Sequence; clip: Clip; comp: Comp | undefined } | null {
  const seq = useSequence();
  const clip = useFocusClip(seq);
  return seq && clip ? { seq, clip, comp: clip.video?.comp } : null;
}

function editComp(clipId: string, label: string, fn: (comp: Draft<Comp>) => void, gesture?: string) {
  actSeq(
    label,
    (s) => {
      const comp = s.clips[clipId]?.video?.comp;
      if (comp) fn(comp);
    },
    gesture ? { gesture } : {},
  );
}

/** One line under a source node's name: what it shows. */
function nodeDetail(node: CompNode, mediaName: (id: string) => string | undefined): string {
  const v = (k: string) => node.params[k]?.value;
  switch (node.type) {
    case 'clip':
      return 'This clip';
    case 'media':
      return mediaName(String(v('media') ?? '')) ?? 'No media chosen';
    case 'solid':
      return String(v('color') ?? '');
    case 'text':
      return String(v('text') ?? '').split('\n')[0] || 'Empty';
    case 'shape':
      return v('shape') === 'ellipse' ? 'Ellipse' : 'Rectangle';
    default:
      return '';
  }
}

/** The add-node menu. `add` gets the new node's type (and effect). */
function addItems(add: (type: CompNodeType, effect?: string) => void): MenuItem[] {
  const item = (type: Exclude<CompNodeType, 'effect'>): MenuItem => ({ label: COMP_NODES[type].name, run: () => add(type) });
  const cats = [...new Set(COMP_EFFECTS.map((e) => e.category))];
  return [
    { label: 'Sources', heading: true },
    item('clip'),
    item('media'),
    item('solid'),
    item('text'),
    item('shape'),
    { separator: true },
    { label: 'Combine', heading: true },
    item('merge'),
    item('matte'),
    item('transform'),
    { separator: true },
    { label: 'Effects', heading: true },
    ...cats.map((cat): MenuItem => ({ label: cat, submenu: COMP_EFFECTS.filter((e) => e.category === cat).map((e) => ({ label: e.name, run: () => add('effect', e.type) })) })),
  ];
}

type Drag =
  | { kind: 'pan'; x0: number; y0: number; vx: number; vy: number; moved: boolean }
  | { kind: 'move'; ids: string[]; gx0: number; gy0: number; start: Record<string, [number, number]>; moved: boolean; gesture: string }
  | { kind: 'wire'; from: string; x: number; y: number; gesture: string };

export function CompositeGraph() {
  const target = useTarget();
  const media = useProject((p) => p.media);
  const { selected, viewed } = useCompUi();
  const box = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ x: 40, y: 40, k: 1 });
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  dragRef.current = drag;
  const lastDown = useRef<{ id: string; at: number } | null>(null);
  const clip = target?.clip;
  const comp = target?.comp;
  const nodes = useMemo(() => (comp ? Object.values(comp.nodes) : []), [comp]);
  const out = comp ? outputNode(comp) : undefined;

  // What the viewer shows: the viewed node, or the program for the output (or nothing viewed).
  const shown = comp?.enabled && clip && viewed && comp.nodes[viewed] && viewed !== out?.id ? viewed : null;
  useEffect(() => {
    viewerEngine('program')?.compView(shown ? clip!.id : null, shown);
    useCompUi.setState({ shown });
  }, [shown, clip?.id]);
  useEffect(
    () => () => {
      viewerEngine('program')?.compView(null, null);
      useCompUi.setState({ shown: null });
    },
    [],
  );

  // Frame the graph when another clip comes up.
  const framed = useRef<string | null>(null);
  useEffect(() => {
    if (!clip || !comp || framed.current === clip.id) return;
    framed.current = clip.id;
    useCompUi.setState({ selected: [], viewed: null });
    requestAnimationFrame(() => frameAll());
  });

  const frameAll = () => {
    const el = box.current;
    const list = comp ? Object.values(comp.nodes) : [];
    if (!el || !list.length) return;
    const x0 = Math.min(...list.map((n) => n.x));
    const y0 = Math.min(...list.map((n) => n.y));
    const x1 = Math.max(...list.map((n) => n.x + NODE_W));
    const y1 = Math.max(...list.map((n) => n.y + nodeHeight(n)));
    const r = el.getBoundingClientRect();
    const k = Math.max(0.35, Math.min(1.25, Math.min((r.width - 60) / (x1 - x0 || 1), (r.height - 60) / (y1 - y0 || 1))));
    setView({ k, x: (r.width - (x1 - x0) * k) / 2 - x0 * k, y: (r.height - (y1 - y0) * k) / 2 - y0 * k });
  };

  if (!target)
    return (
      <div className="panel comp-graph">
        <div className="panel-head">
          <span className="panel-title">Composite</span>
        </div>
        <div className="viewer-empty">Move the playhead over a clip, or select one, to build its composition.</div>
      </div>
    );
  if (clip!.type === 'adjustment')
    return (
      <div className="panel comp-graph">
        <div className="panel-head">
          <span className="panel-title">Composite</span>
          <span className="panel-sub">{clip!.name}</span>
        </div>
        <div className="viewer-empty">Adjustment clips change the clips below them and have no picture of their own to composite. Select a video, title or color clip.</div>
      </div>
    );
  if (!comp)
    return (
      <div className="panel comp-graph">
        <div className="panel-head">
          <span className="panel-title">Composite</span>
          <span className="panel-sub">{clip!.name}</span>
        </div>
        <div className="comp-empty">
          <p>
            “{clip!.name}” has no composition. A composition builds the clip’s picture from nodes: lay other media, text and shapes over it, mask them, add effects, and pin graphics to a tracker.
          </p>
          <Button
            variant="primary"
            icon="merge"
            onClick={() =>
              actSeq('Create composition', (s) => {
                const c = s.clips[clip!.id];
                if (c?.video) c.video.comp = createComp(c.video.fit);
              })
            }
          >
            Create composition
          </Button>
        </div>
      </div>
    );

  const mediaName = (id: string) => media[id]?.name;
  const toGraph = (cx: number, cy: number): [number, number] => {
    const r = box.current!.getBoundingClientRect();
    return [(cx - r.left - view.x) / view.k, (cy - r.top - view.y) / view.k];
  };
  const centre = (): { x: number; y: number } => {
    const r = box.current?.getBoundingClientRect();
    if (!r) return { x: 0, y: 0 };
    const [x, y] = toGraph(r.left + r.width / 2, r.top + r.height / 2);
    return { x: Math.round(x - NODE_W / 2), y: Math.round(y - 30) };
  };

  const addNode = (type: CompNodeType, effect?: string, at?: { x: number; y: number }) => {
    let pick: string | null = null;
    const sel = at ? null : (selected.find((id) => comp.nodes[id]) ?? null);
    const spec = compNodeSpec({ type, effect });
    editComp(clip!.id, `Add ${spec?.name ?? 'node'}`, (c) => {
      const node = createCompNode(type, { effect, name: nextNodeName(c as Comp, type, effect) });
      pick = insertNode(c as Comp, node, sel, at ?? centre()).id;
    });
    if (pick) useCompUi.setState({ selected: [pick] });
  };

  const deleteNodes = (ids: string[]) => {
    const gone = ids.filter((id) => comp.nodes[id] && comp.nodes[id].type !== 'output');
    if (!gone.length) return;
    editComp(clip!.id, gone.length === 1 ? `Delete ${comp.nodes[gone[0]].name}` : `Delete ${gone.length} nodes`, (c) => removeNodes(c as Comp, gone));
    useCompUi.setState((s) => ({ selected: [], viewed: s.viewed && gone.includes(s.viewed) ? null : s.viewed }));
  };

  const nodeMenu = (e: React.MouseEvent, node: CompNode) => {
    e.stopPropagation();
    if (!selected.includes(node.id)) useCompUi.setState({ selected: [node.id] });
    contextMenu(e, [
      { label: viewed === node.id ? 'Show program' : 'View in viewer', run: () => useCompUi.setState({ viewed: viewed === node.id ? null : node.id }) },
      { label: node.enabled ? 'Bypass' : 'Turn on', disabled: node.type === 'output', run: () => editComp(clip!.id, node.enabled ? `Bypass ${node.name}` : `Turn on ${node.name}`, (c) => void (c.nodes[node.id].enabled = !node.enabled)) },
      { separator: true },
      { label: 'Delete', danger: true, keys: 'Delete', disabled: node.type === 'output', run: () => deleteNodes(selected.includes(node.id) ? selected : [node.id]) },
    ]);
  };

  // ── pointer handling ──
  const portAt = (x: number, y: number): { node: string; port: string | null } | null => {
    const el = (document.elementFromPoint(x, y) as Element | null)?.closest('[data-node]');
    if (!el) return null;
    return { node: el.getAttribute('data-node')!, port: el.getAttribute('data-in') };
  };
  const onBackgroundDown = (e: ReactPointerEvent) => {
    if (e.button === 2) return;
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    setDrag({ kind: 'pan', x0: e.clientX, y0: e.clientY, vx: view.x, vy: view.y, moved: false });
  };
  const onNodeDown = (e: ReactPointerEvent, node: CompNode) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    box.current?.focus();
    // A second press on the same node views it (the pointer capture below takes the browser's dblclick).
    const prev = lastDown.current;
    lastDown.current = { id: node.id, at: e.timeStamp };
    if (prev && prev.id === node.id && e.timeStamp - prev.at < 400) {
      lastDown.current = null;
      useCompUi.setState((s) => ({ selected: [node.id], viewed: s.viewed === node.id ? null : node.id }));
      return;
    }
    let ids = selected;
    if (e.shiftKey) ids = selected.includes(node.id) ? selected.filter((x) => x !== node.id) : [...selected, node.id];
    else if (!selected.includes(node.id)) ids = [node.id];
    useCompUi.setState({ selected: ids });
    const [gx, gy] = toGraph(e.clientX, e.clientY);
    const moving = ids.includes(node.id) ? ids : [node.id];
    (box.current as Element).setPointerCapture(e.pointerId);
    setDrag({ kind: 'move', ids: moving, gx0: gx, gy0: gy, start: Object.fromEntries(moving.map((id) => [id, [comp.nodes[id].x, comp.nodes[id].y]])), moved: false, gesture: `comp-move-${Date.now()}` });
  };
  const onOutDown = (e: ReactPointerEvent, node: CompNode) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const [x, y] = toGraph(e.clientX, e.clientY);
    (box.current as Element).setPointerCapture(e.pointerId);
    setDrag({ kind: 'wire', from: node.id, x, y, gesture: `comp-wire-${Date.now()}` });
  };
  const onInDown = (e: ReactPointerEvent, node: CompNode, port: string) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const src = node.inputs[port];
    if (!src) return;
    // Pick the wire up from its input: it can be dropped on another input, or let go to remove it.
    // Picking up and dropping are one undo step.
    const gesture = `comp-wire-${Date.now()}`;
    editComp(clip!.id, 'Disconnect', (c) => disconnect(c as Comp, node.id, port), gesture);
    const [x, y] = toGraph(e.clientX, e.clientY);
    (box.current as Element).setPointerCapture(e.pointerId);
    setDrag({ kind: 'wire', from: src, x, y, gesture });
  };
  const onMove = (e: ReactPointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    if (d.kind === 'pan') {
      const dx = e.clientX - d.x0;
      const dy = e.clientY - d.y0;
      setView((v) => ({ ...v, x: d.vx + dx, y: d.vy + dy }));
      if (!d.moved && Math.hypot(dx, dy) > 3) setDrag({ ...d, moved: true });
    } else if (d.kind === 'move') {
      const [gx, gy] = toGraph(e.clientX, e.clientY);
      const dx = Math.round(gx - d.gx0);
      const dy = Math.round(gy - d.gy0);
      if (!d.moved && Math.hypot(dx, dy) < 3) return;
      if (!d.moved) setDrag({ ...d, moved: true });
      editComp(
        clip!.id,
        d.ids.length === 1 ? 'Move node' : 'Move nodes',
        (c) => {
          for (const id of d.ids) {
            const n = c.nodes[id];
            if (n) [n.x, n.y] = [d.start[id][0] + dx, d.start[id][1] + dy];
          }
        },
        d.gesture,
      );
    } else {
      const [x, y] = toGraph(e.clientX, e.clientY);
      setDrag({ ...d, x, y });
    }
  };
  const onUp = (e: ReactPointerEvent) => {
    const d = dragRef.current;
    setDrag(null);
    if (!d) return;
    if (d.kind === 'pan' && !d.moved) useCompUi.setState({ selected: [] });
    if (d.kind !== 'wire') return;
    const hit = portAt(e.clientX, e.clientY);
    if (!hit || hit.node === d.from) return;
    const to = comp.nodes[hit.node];
    if (!to) return;
    // Dropped on a node but not a port: its first free input, else its main input.
    const ports = compNodeSpec(to)?.inputs.map((p) => p.key) ?? [];
    const port = hit.port ?? ports.find((k) => !to.inputs[k]) ?? ports[0];
    if (!port) return;
    let ok = true;
    editComp(clip!.id, 'Connect', (c) => void (ok = connect(c as Comp, d.from, to.id, port)), d.gesture);
    if (!ok) toast('That connection would make a loop, so it wasn’t made.', 'warn');
  };
  const onWheel = (e: React.WheelEvent) => {
    const r = box.current!.getBoundingClientRect();
    const k = Math.max(0.3, Math.min(2.5, view.k * Math.exp(-e.deltaY * 0.0015)));
    const mx = e.clientX - r.left;
    const my = e.clientY - r.top;
    setView({ k, x: mx - ((mx - view.x) / view.k) * k, y: my - ((my - view.y) / view.k) * k });
  };
  const onKey = (e: React.KeyboardEvent) => {
    if ((e.key === 'Delete' || e.key === 'Backspace') && selected.length) {
      e.preventDefault();
      deleteNodes(selected);
    } else if (e.key === 'f' && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      frameAll();
    } else if ((e.key === '1' || e.key === 'v') && !e.metaKey && !e.ctrlKey && selected.length === 1) {
      e.preventDefault();
      useCompUi.setState({ viewed: viewed === selected[0] ? null : selected[0] });
    }
  };

  const portPos = (node: CompNode, port: string): [number, number] => {
    const i = compNodeSpec(node)?.inputs.findIndex((p) => p.key === port) ?? 0;
    return [node.x, node.y + inPortY(Math.max(0, i))];
  };
  const outPos = (node: CompNode): [number, number] => [node.x + NODE_W, node.y + outPortY];
  const wire = (a: [number, number], b: [number, number]) => {
    const dx = Math.max(40, Math.abs(b[0] - a[0]) * 0.5);
    return `M${a[0]},${a[1]} C${a[0] + dx},${a[1]} ${b[0] - dx},${b[1]} ${b[0]},${b[1]}`;
  };
  const viewedName = shown ? comp.nodes[shown]?.name : null;

  return (
    <div className="panel comp-graph">
      <div className="panel-head">
        <span className="panel-title">Composite</span>
        <span className="panel-sub">{clip!.name}</span>
        <span className="grow" />
        {viewedName && (
          <span className="comp-viewing" data-tip="The viewer shows this node’s image. Click to show the program again.">
            <button type="button" onClick={() => useCompUi.setState({ viewed: null })}>
              Viewing {viewedName}
              <Icon name="close" size={11} />
            </button>
          </span>
        )}
        <Switch
          checked={comp.enabled}
          label="Use composition"
          onChange={(v) =>
            actSeq(v ? 'Use composition' : 'Turn off composition', (s) => {
              const c = s.clips[clip!.id]?.video?.comp;
              if (c) c.enabled = v;
            })
          }
        />
        <Button small icon="plus" onClick={(e) => {
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          showMenu(addItems((t, fx) => addNode(t, fx)), r.left, r.bottom + 2, { minWidth: 180 });
        }}>
          Add node
        </Button>
        <IconButton icon="fullscreen" tip="Frame all nodes" keys="F" onClick={frameAll} />
        <IconButton
          icon="trash"
          tip="Remove composition"
          onClick={() => {
            actSeq('Remove composition', (s) => {
              const v = s.clips[clip!.id]?.video;
              if (v) delete v.comp;
            });
            useCompUi.setState({ selected: [], viewed: null });
          }}
        />
      </div>
      <div
        ref={box}
        className={cx('comp-canvas', !comp.enabled && 'off', drag?.kind === 'pan' && drag.moved && 'panning')}
        tabIndex={0}
        aria-label="Node graph"
        onPointerDown={onBackgroundDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={() => setDrag(null)}
        onWheel={onWheel}
        onKeyDown={onKey}
        onContextMenu={(e) => {
          e.preventDefault();
          const [x, y] = toGraph(e.clientX, e.clientY);
          showMenu(addItems((t, fx) => addNode(t, fx, { x: Math.round(x), y: Math.round(y) })), e.clientX, e.clientY, { minWidth: 180 });
        }}
        style={{ backgroundPosition: `${view.x}px ${view.y}px`, backgroundSize: `${24 * view.k}px ${24 * view.k}px` }}
      >
        <svg className="comp-svg">
          <g transform={`translate(${view.x},${view.y}) scale(${view.k})`}>
            {nodes.flatMap((n) =>
              Object.entries(n.inputs).map(([port, src]) => {
                const from = src ? comp.nodes[src] : undefined;
                if (!from) return null;
                const hot = selected.includes(n.id) || selected.includes(from.id);
                return <path key={`${n.id}:${port}`} className={cx('comp-wire', port === 'mask' && 'mask', hot && 'hot')} d={wire(outPos(from), portPos(n, port))} />;
              }),
            )}
            {drag?.kind === 'wire' && comp.nodes[drag.from] && <path className="comp-wire hot dragging" d={wire(outPos(comp.nodes[drag.from]), [drag.x, drag.y])} />}
            {nodes.map((n) => {
              const spec = compNodeSpec(n);
              const h = nodeHeight(n);
              const sel = selected.includes(n.id);
              const isViewed = shown === n.id || (!shown && n.type === 'output');
              return (
                <g
                  key={n.id}
                  className={cx('comp-node', sel && 'sel', !n.enabled && 'bypassed', isSourceNode(n) && 'source', n.type === 'output' && 'output')}
                  transform={`translate(${n.x},${n.y})`}
                  data-node={n.id}
                  data-testid={`comp-node-${n.name}`}
                  onPointerDown={(e) => onNodeDown(e, n)}
                  onContextMenu={(e) => nodeMenu(e, n)}
                >
                  <title>{spec?.description ?? ''}</title>
                  <rect className="comp-body" width={NODE_W} height={h} rx={3} />
                  <rect className="comp-head" width={NODE_W} height={HEAD_H} rx={3} />
                  <rect className="comp-head-fill" y={HEAD_H - 3} width={NODE_W} height={3} />
                  <text className="comp-name" x={10} y={HEAD_H / 2 + 4}>
                    {n.name.length > 18 ? `${n.name.slice(0, 17)}…` : n.name}
                  </text>
                  {n.type !== 'output' && (
                    <g
                      className={cx('comp-eye', isViewed && 'on')}
                      transform={`translate(${NODE_W - 24},${HEAD_H / 2})`}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        useCompUi.setState({ viewed: viewed === n.id ? null : n.id });
                      }}
                    >
                      <title>{isViewed ? 'Shown in the viewer. Click to show the program' : 'Show in the viewer'}</title>
                      <rect x={-8} y={-8} width={16} height={16} fill="transparent" />
                      <circle r={3.5} />
                    </g>
                  )}
                  {spec?.inputs.length ? (
                    spec.inputs.map((p, i) => (
                      <g key={p.key} data-node={n.id} data-in={p.key} className="comp-port-row" onPointerDown={(e) => onInDown(e, n, p.key)}>
                        <text className="comp-port-label" x={12} y={inPortY(i) + 4}>
                          {p.label}
                        </text>
                        <circle className={cx('comp-port', n.inputs[p.key] && 'linked', p.key === 'mask' && 'mask')} cx={0} cy={inPortY(i)} r={4.5} />
                        <circle className="comp-port-hit" cx={0} cy={inPortY(i)} r={10} />
                      </g>
                    ))
                  ) : (
                    <text className="comp-detail" x={10} y={inPortY(0) + 4}>
                      {(() => {
                        const d = nodeDetail(n, mediaName);
                        return d.length > 22 ? `${d.slice(0, 21)}…` : d;
                      })()}
                    </text>
                  )}
                  {n.type === 'effect' && (
                    <text className="comp-kind" x={NODE_W - 8} y={inPortY(0) + 4} textAnchor="end">
                      Effect
                    </text>
                  )}
                  {n.type !== 'output' && (
                    <g className="comp-out" onPointerDown={(e) => onOutDown(e, n)}>
                      <circle className="comp-port out" cx={NODE_W} cy={outPortY} r={4.5} />
                      <circle className="comp-port-hit" cx={NODE_W} cy={outPortY} r={10} />
                    </g>
                  )}
                </g>
              );
            })}
          </g>
        </svg>
        {!comp.enabled && <div className="comp-off-note">The composition is off: the clip shows its own picture.</div>}
        <div className="comp-hint">Drag from a node’s right edge to an input to connect. Right-click to add a node. Double-click a node to view it.</div>
      </div>
    </div>
  );
}

/** Options for parameters whose choices come from the project: media and the clip’s trackers. */
function withOptions(ps: ParamSpec, node: CompNode, clip: Clip, media: Record<string, { name: string; kind: string }>): ParamSpec {
  if (node.type === 'media' && ps.key === 'media')
    return {
      ...ps,
      options: [
        { value: '', label: 'Choose media' },
        ...Object.entries(media)
          .filter(([, m]) => m.kind === 'video' || m.kind === 'image')
          .map(([id, m]) => ({ value: id, label: m.name })),
      ],
    };
  if (node.type === 'transform' && ps.key === 'tracker')
    return { ...ps, options: [{ value: '', label: 'None' }, ...(clip.video?.trackers ?? []).map((t) => ({ value: t.id, label: `${t.name}${trackedFrames(t).length < 2 ? ' (not tracked)' : ''}` }))] };
  return ps;
}

export function CompositeInspector() {
  const target = useTarget();
  const media = useProject((p) => p.media);
  const playhead = useEditor((s) => s.playhead);
  const { selected, viewed } = useCompUi();
  const comp = target?.comp;
  const node = comp && selected.length === 1 ? comp.nodes[selected[0]] : undefined;
  const head = (
    <div className="panel-head">
      <span className="panel-title">Node</span>
      {node && <span className="panel-sub">{compNodeSpec(node)?.name}</span>}
    </div>
  );
  if (!target || !comp)
    return (
      <div className="panel comp-insp">
        {head}
        <div className="viewer-empty">Create a composition for a clip to edit its nodes here.</div>
      </div>
    );
  const { seq, clip } = target;
  if (!node)
    return (
      <div className="panel comp-insp">
        {head}
        <div className="viewer-empty">{selected.length > 1 ? `${selected.length} nodes selected. Select one to change its settings.` : 'Select a node to change its settings.'}</div>
      </div>
    );
  const spec = compNodeSpec(node);
  if (!spec)
    return (
      <div className="panel comp-insp">
        {head}
        <div className="insp-hint">This node was made by a newer version of Veyra and can’t be edited here.</div>
      </div>
    );
  const tRel = playhead - clip.start;
  const frame = frameDuration(seq.settings.frameRate);
  const fx = { id: node.id, type: node.effect ?? `comp-${node.type}`, enabled: node.enabled, params: node.params };
  const setVal = (key: string, v: number | string | boolean) =>
    editComp(clip.id, `Change ${node.name}`, (c) => {
      const n = c.nodes[node.id];
      if (!n) return;
      const p = (n.params[key] ??= { value: v }) as Param<number | string | boolean>;
      if (typeof v === 'number' && isAnimated(p)) setParamAt(p as Param<number>, tRel, v, 'linear', frame / 2);
      else p.value = v;
      // A tracker is followed from the frame it was picked on: the graphic stays where it is now.
      if (n.type === 'transform' && key === 'tracker') {
        const m = clip.mediaId ? media[clip.mediaId] : undefined;
        const t = Math.max(clip.start, Math.min(playhead, clip.start + clip.duration - frame));
        n.params.trackFrom = { value: v && m ? frameAt(clip, m, t) : 0 };
      }
    });
  const tracking = node.type === 'transform' && !!node.params.tracker?.value;
  return (
    <div className="panel comp-insp">
      {head}
      <div className="comp-insp-body">
        <div className="comp-insp-title">
          <Checkbox checked={node.enabled} disabled={node.type === 'output'} title={node.enabled ? 'On (uncheck to bypass)' : 'Bypassed'} onChange={(v) => editComp(clip.id, v ? `Turn on ${node.name}` : `Bypass ${node.name}`, (c) => void (c.nodes[node.id].enabled = v))} />
          <TextField value={node.name} onCommit={(v) => v.trim() && editComp(clip.id, 'Rename node', (c) => void (c.nodes[node.id].name = v.trim()))} />
        </div>
        <div className="insp-hint">{spec.description}</div>
        {node.type === 'transform' && !(clip.video?.trackers ?? []).length && <div className="insp-hint">To follow something that moves, add a tracker in the Inspector’s Tracking section on the Edit page, track it, then pick it below.</div>}
        {spec.params.map((ps) => {
          if (ps.kind === 'text')
            return (
              <textarea
                key={`${node.id}:${ps.key}`}
                className="field insp-textarea"
                defaultValue={String(node.params[ps.key]?.value ?? '')}
                rows={3}
                spellCheck
                aria-label={ps.label}
                onKeyDown={(e) => e.stopPropagation()}
                onChange={(e) => {
                  const v = e.target.value;
                  editComp(clip.id, `Change ${node.name}`, (c) => void (c.nodes[node.id].params[ps.key] = { value: v }), `comp-text-${node.id}`);
                }}
              />
            );
          if ((ps.key === 'followScale' || ps.key === 'followRotation') && !tracking) return null;
          if (node.type === 'media' && ps.key === 'offset' && media[String(node.params.media?.value ?? '')]?.kind === 'image') return null;
          return <EffectParam key={ps.key} seq={seq} clip={clip} fx={fx} ps={withOptions(ps, node, clip, media)} setVal={setVal} acc={(c) => c.video?.comp?.nodes[node.id]?.params[ps.key] as Param<number> | undefined} />;
        })}
        {node.type !== 'output' && (
          <div className="comp-insp-actions">
            <Button small onClick={() => useCompUi.setState((s) => ({ viewed: s.viewed === node.id ? null : node.id }))}>
              {viewed === node.id ? 'Show program' : 'View in viewer'}
            </Button>
            <Button
              small
              icon="trash"
              onClick={() => {
                editComp(clip.id, `Delete ${node.name}`, (c) => removeNodes(c as Comp, [node.id]));
                useCompUi.setState({ selected: [] });
              }}
            >
              Delete node
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
