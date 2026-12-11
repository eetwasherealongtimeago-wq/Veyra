/**
 * Node compositions (the Composite page). A clip's composition is a graph of nodes evaluated
 * at the sequence's size; its output replaces the clip's picture. Node parameters are stored
 * and described exactly like effect parameters, so the same controls, keyframes and undo apply.
 *
 * Positions and sizes are in sequence pixels at 100 %, measured from the frame's centre with y
 * down, like a clip's transform.
 */
import { uid } from './ids';
import { BLEND_MODES, EFFECTS, EFFECT_MAP, type ParamSpec } from './effects';
import type { Comp, CompNode, CompNodeType, Param } from './model';

export interface CompPort {
  key: string;
  label: string;
}

export interface CompNodeSpec {
  type: CompNodeType;
  name: string;
  description: string;
  inputs: CompPort[];
  params: ParamSpec[];
}

type Value = number | string | boolean | number[];

const n = (key: string, label: string, def: number, min: number, max: number, extra: Partial<ParamSpec> = {}): ParamSpec => ({ key, label, kind: 'number', default: def, min, max, animatable: true, ...extra });
const pos = (key: string, label: string) => n(key, label, 0, -20000, 20000, { softMin: -1000, softMax: 1000, unit: 'px' });
const bool = (key: string, label: string, def: boolean): ParamSpec => ({ key, label, kind: 'bool', default: def, animatable: false });
const color = (key: string, label: string, def: string): ParamSpec => ({ key, label, kind: 'color', default: def, animatable: false });
const choice = (key: string, label: string, def: string, options: { value: string; label: string }[]): ParamSpec => ({ key, label, kind: 'enum', default: def, options, animatable: false });

const FIT = choice('fit', 'Fit', 'fit', [
  { value: 'fit', label: 'Fit' },
  { value: 'fill', label: 'Fill' },
  { value: 'stretch', label: 'Stretch' },
  { value: 'none', label: 'Original size' },
]);
const IMAGE: CompPort = { key: 'image', label: 'Image' };

export const COMP_NODES: Record<Exclude<CompNodeType, 'effect'>, CompNodeSpec> = {
  clip: { type: 'clip', name: 'Clip', description: 'The clip’s own picture, fitted to the frame.', inputs: [], params: [FIT] },
  media: {
    type: 'media',
    name: 'Media',
    description: 'Another video or still from the project, playing from the start of the clip.',
    inputs: [],
    // `media` options are the project's media, filled in by the page.
    params: [choice('media', 'Media', '', []), n('offset', 'Start at', 0, 0, 36000, { unit: 's', step: 0.01, animatable: false, softMax: 60 }), FIT],
  },
  solid: { type: 'solid', name: 'Background', description: 'A solid color filling the frame.', inputs: [], params: [color('color', 'Color', '#1f2a44')] },
  text: {
    type: 'text',
    name: 'Text',
    description: 'A line or paragraph of text.',
    inputs: [],
    params: [{ key: 'text', label: 'Text', kind: 'text', default: 'Title', animatable: false }, n('size', 'Size', 96, 4, 1000, { softMax: 300, unit: 'px' }), color('color', 'Color', '#ffffff'), bool('bold', 'Bold', true), pos('x', 'Position x'), pos('y', 'Position y')],
  },
  transform: {
    type: 'transform',
    name: 'Transform',
    description: 'Move, scale, rotate and fade its input, or make it follow a tracker.',
    inputs: [IMAGE],
    params: [
      pos('x', 'Position x'),
      pos('y', 'Position y'),
      n('scale', 'Scale', 100, 0, 2000, { softMax: 400, unit: '%' }),
      n('rotation', 'Rotation', 0, -3600, 3600, { softMin: -180, softMax: 180, unit: '°' }),
      n('opacity', 'Opacity', 100, 0, 100, { unit: '%' }),
      bool('flipH', 'Flip horizontally', false),
      bool('flipV', 'Flip vertically', false),
      // `tracker` options are the clip's trackers, filled in by the page.
      choice('tracker', 'Follow tracker', '', []),
      { key: 'trackFrom', label: 'Reference frame', kind: 'data', default: 0, animatable: false },
      bool('followScale', 'Follow scale', false),
      bool('followRotation', 'Follow rotation', false),
    ],
  },
  merge: {
    type: 'merge',
    name: 'Merge',
    description: 'Lays the foreground over the background, optionally through a mask.',
    inputs: [
      { key: 'bg', label: 'Background' },
      { key: 'fg', label: 'Foreground' },
      { key: 'mask', label: 'Mask' },
    ],
    params: [
      choice('blend', 'Blend mode', 'normal', BLEND_MODES.map((b) => ({ value: b.value, label: b.label }))),
      n('opacity', 'Opacity', 100, 0, 100, { unit: '%' }),
      pos('x', 'Foreground x'),
      pos('y', 'Foreground y'),
      n('scale', 'Foreground scale', 100, 0, 2000, { softMax: 400, unit: '%' }),
      n('rotation', 'Foreground rotation', 0, -3600, 3600, { softMin: -180, softMax: 180, unit: '°' }),
      bool('invertMask', 'Invert mask', false),
    ],
  },
  shape: {
    type: 'shape',
    name: 'Shape',
    description: 'A rectangle or ellipse, for masks or flat graphics.',
    inputs: [],
    params: [
      choice('shape', 'Shape', 'rectangle', [
        { value: 'rectangle', label: 'Rectangle' },
        { value: 'ellipse', label: 'Ellipse' },
      ]),
      pos('x', 'Center x'),
      pos('y', 'Center y'),
      n('width', 'Width', 640, 0, 20000, { softMax: 3840, unit: 'px' }),
      n('height', 'Height', 360, 0, 20000, { softMax: 2160, unit: 'px' }),
      n('rotation', 'Rotation', 0, -3600, 3600, { softMin: -180, softMax: 180, unit: '°' }),
      n('roundness', 'Corner roundness', 0, 0, 100, { unit: '%' }),
      n('feather', 'Soft edge', 0, 0, 2000, { softMax: 300, unit: 'px' }),
      color('color', 'Color', '#ffffff'),
      bool('invert', 'Invert', false),
    ],
  },
  matte: {
    type: 'matte',
    name: 'Matte',
    description: 'Cuts its image out with a mask: the image keeps only where the mask is.',
    inputs: [IMAGE, { key: 'mask', label: 'Mask' }],
    params: [
      choice('channel', 'Use the mask’s', 'alpha', [
        { value: 'alpha', label: 'Alpha' },
        { value: 'luma', label: 'Brightness' },
      ]),
      bool('invert', 'Invert', false),
    ],
  },
  output: { type: 'output', name: 'Output', description: 'What the clip shows.', inputs: [IMAGE], params: [] },
};

/** Effects that need a whole clip's analysis (stabilize, subject mask) stay on the clip. */
const CLIP_ONLY_EFFECTS = new Set(['stabilize', 'aiMask']);

export const COMP_EFFECTS = EFFECTS.filter((e) => e.target === 'video' && !CLIP_ONLY_EFFECTS.has(e.type));

export function compNodeSpec(node: Pick<CompNode, 'type' | 'effect'>): CompNodeSpec | null {
  if (node.type !== 'effect') return COMP_NODES[node.type] ?? null;
  const fx = node.effect ? EFFECT_MAP[node.effect] : undefined;
  if (!fx || CLIP_ONLY_EFFECTS.has(fx.type)) return null;
  return { type: 'effect', name: fx.name, description: fx.description, inputs: [IMAGE], params: fx.params };
}

/** The port a chain flows through: a new node is wired here, and bypassed through here. */
export function mainInput(node: Pick<CompNode, 'type' | 'effect'>): string | null {
  return compNodeSpec(node)?.inputs[0]?.key ?? null;
}

export function createCompNode(type: CompNodeType, opts: { effect?: string; x?: number; y?: number; name?: string } = {}): CompNode {
  const spec = compNodeSpec({ type, effect: opts.effect });
  if (!spec) throw new Error(`Unknown node ${type}${opts.effect ? ` ${opts.effect}` : ''}`);
  const params: Record<string, Param<Value>> = {};
  for (const p of spec.params) params[p.key] = { value: Array.isArray(p.default) ? [...p.default] : p.default };
  return {
    id: uid('node'),
    type,
    ...(opts.effect ? { effect: opts.effect } : {}),
    name: opts.name ?? spec.name,
    x: opts.x ?? 0,
    y: opts.y ?? 0,
    enabled: true,
    inputs: Object.fromEntries(spec.inputs.map((p) => [p.key, null])),
    params,
  };
}

/** A new composition: the clip straight to the output, fitted as the clip is, so nothing changes yet. */
export function createComp(fit: string = 'fit'): Comp {
  const clip = createCompNode('clip', { x: 80, y: 120 });
  clip.params.fit = { value: fit };
  const out = createCompNode('output', { x: 420, y: 120 });
  out.inputs.image = clip.id;
  return { enabled: true, nodes: { [clip.id]: clip, [out.id]: out } };
}

export function outputNode(comp: Comp): CompNode | undefined {
  return Object.values(comp.nodes).find((x) => x.type === 'output');
}

/** Every node `id` reads from, directly or not. */
export function upstream(comp: Comp, id: string): Set<string> {
  const seen = new Set<string>();
  const stack = [id];
  while (stack.length) {
    const cur = comp.nodes[stack.pop()!];
    if (!cur) continue;
    for (const src of Object.values(cur.inputs))
      if (src && !seen.has(src)) {
        seen.add(src);
        stack.push(src);
      }
  }
  return seen;
}

/** Whether `from` can feed `to` without making a loop. */
export function canConnect(comp: Comp, from: string, to: string): boolean {
  if (from === to || !comp.nodes[from] || !comp.nodes[to]) return false;
  if (comp.nodes[from].type === 'output') return false;
  return !upstream(comp, from).has(to);
}

/** Wire `from` into `to`'s `port`. Returns false (and changes nothing) for a loop or unknown port. */
export function connect(comp: Comp, from: string, to: string, port: string): boolean {
  const target = comp.nodes[to];
  if (!target || !(port in target.inputs) || !canConnect(comp, from, to)) return false;
  target.inputs[port] = from;
  return true;
}

export function disconnect(comp: Comp, to: string, port: string) {
  const target = comp.nodes[to];
  if (target && port in target.inputs) target.inputs[port] = null;
}

/**
 * Add `node` after `after`: it reads from `after` through its main input and takes over
 * whatever `after` fed, so it lands in the chain. Without `after` it is only added.
 */
export function addNodeAfter(comp: Comp, node: CompNode, after: string | null) {
  comp.nodes[node.id] = node;
  const prev = after ? comp.nodes[after] : undefined;
  const port = mainInput(node);
  if (!prev || prev.type === 'output' || !port) return;
  for (const other of Object.values(comp.nodes)) {
    if (other.id === node.id) continue;
    for (const [k, src] of Object.entries(other.inputs)) if (src === prev.id) other.inputs[k] = node.id;
  }
  node.inputs[port] = prev.id;
}

/**
 * Remove nodes (never the output). Whatever read from a removed node reads from that node's
 * main input instead, so deleting a node in a chain keeps the chain whole.
 */
export function removeNodes(comp: Comp, ids: string[]) {
  const gone = new Set(ids.filter((id) => comp.nodes[id] && comp.nodes[id].type !== 'output'));
  const through = (id: string | null): string | null => {
    let cur = id;
    for (let i = 0; cur && gone.has(cur) && i < 1000; i++) {
      const node = comp.nodes[cur];
      const port = mainInput(node);
      cur = port ? node.inputs[port] : null;
    }
    return cur && gone.has(cur) ? null : cur;
  };
  for (const node of Object.values(comp.nodes)) {
    if (gone.has(node.id)) continue;
    for (const [k, src] of Object.entries(node.inputs)) if (src && gone.has(src)) node.inputs[k] = through(src);
  }
  for (const id of gone) delete comp.nodes[id];
}

/** The nodes `id` depends on and `id` itself, each after its inputs. Loops are cut. */
export function evalOrder(comp: Comp, id: string): string[] {
  const order: string[] = [];
  const state = new Map<string, 1 | 2>();
  const visit = (cur: string) => {
    const node = comp.nodes[cur];
    if (!node || state.get(cur) === 2) return;
    if (state.get(cur) === 1) return;
    state.set(cur, 1);
    for (const src of Object.values(node.inputs)) if (src) visit(src);
    state.set(cur, 2);
    order.push(cur);
  };
  visit(id);
  return order;
}

/** Media a composition plays besides its clip's own (for decoding ahead and export). */
export function compMedia(comp: Comp | undefined): string[] {
  if (!comp?.enabled) return [];
  const out = outputNode(comp);
  if (!out) return [];
  const ids: string[] = [];
  for (const id of evalOrder(comp, out.id)) {
    const node = comp.nodes[id];
    const m = node.type === 'media' && node.enabled ? String(node.params.media?.value ?? '') : '';
    if (m) ids.push(m);
  }
  return ids;
}

/** Graph spacing between a node and the next one in a chain, in graph pixels. */
export const COMP_STEP_X = 190;
export const COMP_STEP_Y = 96;

const SOURCE_TYPES = new Set<CompNodeType>(['clip', 'media', 'solid', 'text', 'shape']);

export function isSourceNode(node: Pick<CompNode, 'type'>): boolean {
  return SOURCE_TYPES.has(node.type);
}

/** A name not used by another node: “Merge 1”, “Merge 2”… (the clip and the output keep theirs). */
export function nextNodeName(comp: Comp, type: CompNodeType, effect?: string): string {
  const base = compNodeSpec({ type, effect })?.name ?? type;
  if (type === 'clip' || type === 'output') return base;
  const used = new Set(Object.values(comp.nodes).map((x) => x.name));
  for (let i = 1; ; i++) if (!used.has(`${base} ${i}`)) return `${base} ${i}`;
}

/** Move the nodes downstream of `id` (that sit right of `x`) one step right, to make room after it. */
function makeRoom(comp: Comp, id: string, x: number) {
  for (const other of Object.values(comp.nodes)) if (other.id !== id && other.x >= x - 20 && upstream(comp, other.id).has(id)) other.x += COMP_STEP_X;
}

/**
 * Insert `node` into the chain after the selected node, the way it is most often wanted, and
 * return the node to select:
 * - an operator (transform, effect, merge, matte) goes after it, reading from it;
 * - a shape goes into the selected node's mask input when it has one;
 * - any other source is laid over it with a new Merge (the source as its foreground).
 * With nothing selected (or the output), the node is only added at `at`.
 */
export function insertNode(comp: Comp, node: CompNode, selected: string | null, at: { x: number; y: number }): CompNode {
  const sel = selected ? comp.nodes[selected] : undefined;
  if (!sel || sel.type === 'output') {
    node.x = at.x;
    node.y = at.y;
    comp.nodes[node.id] = node;
    return node;
  }
  if (!isSourceNode(node)) {
    node.x = sel.x + COMP_STEP_X;
    node.y = sel.y;
    addNodeAfter(comp, node, sel.id);
    makeRoom(comp, node.id, node.x);
    return node;
  }
  if (node.type === 'shape' && 'mask' in sel.inputs) {
    node.x = sel.x - COMP_STEP_X;
    node.y = sel.y + COMP_STEP_Y;
    comp.nodes[node.id] = node;
    sel.inputs.mask = node.id;
    return node;
  }
  const merge = createCompNode('merge', { name: nextNodeName(comp, 'merge') });
  merge.x = sel.x + COMP_STEP_X;
  merge.y = sel.y;
  addNodeAfter(comp, merge, sel.id);
  makeRoom(comp, merge.id, merge.x);
  node.x = sel.x;
  node.y = sel.y - COMP_STEP_Y;
  comp.nodes[node.id] = node;
  merge.inputs.fg = node.id;
  return merge;
}

/**
 * Make a loaded composition safe to evaluate: drop wires to missing nodes and give every node
 * its inputs and parameters. Returns a note when it had to be removed (no output node).
 */
export function repairComp(comp: Comp): string | null {
  if (!comp || typeof comp.nodes !== 'object' || comp.nodes === null) return 'Removed a damaged composition from "{clip}".';
  for (const [id, node] of Object.entries(comp.nodes)) {
    if (!node || typeof node !== 'object') {
      delete comp.nodes[id];
      continue;
    }
    node.id = id;
    node.inputs = node.inputs && typeof node.inputs === 'object' ? node.inputs : {};
    node.params = node.params && typeof node.params === 'object' ? node.params : {};
    node.enabled ??= true;
    node.x = Number.isFinite(node.x) ? node.x : 0;
    node.y = Number.isFinite(node.y) ? node.y : 0;
    const spec = compNodeSpec(node);
    // Nodes from a newer version keep their data and evaluate as nothing.
    if (!spec) continue;
    for (const p of spec.inputs) if (!(p.key in node.inputs)) node.inputs[p.key] = null;
    for (const p of spec.params) node.params[p.key] ??= { value: Array.isArray(p.default) ? [...p.default] : p.default };
  }
  for (const node of Object.values(comp.nodes)) for (const [k, src] of Object.entries(node.inputs)) if (src && !comp.nodes[src]) node.inputs[k] = null;
  if (!outputNode(comp)) return 'Removed a composition without an output from "{clip}".';
  comp.enabled ??= true;
  return null;
}
