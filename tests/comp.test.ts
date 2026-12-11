import { describe, it, expect } from 'vitest';
import { addNodeAfter, canConnect, compMedia, compNodeSpec, connect, createComp, createCompNode, evalOrder, insertNode, nextNodeName, outputNode, removeNodes, repairComp, COMP_EFFECTS, COMP_STEP_X } from '../src/core/comp';

const clipOf = (c: ReturnType<typeof createComp>) => Object.values(c.nodes).find((n) => n.type === 'clip')!;

describe('compositions', () => {
  it('start as the clip straight to the output', () => {
    const c = createComp();
    const out = outputNode(c)!;
    expect(out.inputs.image).toBe(clipOf(c).id);
    expect(evalOrder(c, out.id)).toEqual([clipOf(c).id, out.id]);
  });

  it('give every node its parameters with their defaults', () => {
    const t = createCompNode('transform');
    expect(t.params.scale.value).toBe(100);
    expect(t.inputs).toEqual({ image: null });
    const m = createCompNode('merge');
    expect(Object.keys(m.inputs)).toEqual(['bg', 'fg', 'mask']);
    const blur = createCompNode('effect', { effect: 'gaussianBlur' });
    expect(blur.name).toBe('Gaussian blur');
    expect(Object.keys(blur.params)).toEqual(compNodeSpec(blur)!.params.map((p) => p.key));
    // effects that analyze a whole clip stay on the clip
    expect(COMP_EFFECTS.some((e) => e.type === 'stabilize' || e.type === 'aiMask')).toBe(false);
    expect(() => createCompNode('effect', { effect: 'stabilize' })).toThrow();
  });

  it('insert a node into the chain after the selected one', () => {
    const c = createComp();
    const clip = clipOf(c);
    const out = outputNode(c)!;
    const blur = createCompNode('effect', { effect: 'gaussianBlur' });
    addNodeAfter(c, blur, clip.id);
    expect(blur.inputs.image).toBe(clip.id);
    expect(out.inputs.image).toBe(blur.id);
    expect(evalOrder(c, out.id)).toEqual([clip.id, blur.id, out.id]);
  });

  it('refuse loops and connections out of the output', () => {
    const c = createComp();
    const clip = clipOf(c);
    const out = outputNode(c)!;
    const a = createCompNode('transform');
    const b = createCompNode('transform');
    addNodeAfter(c, a, clip.id);
    addNodeAfter(c, b, a.id);
    expect(canConnect(c, b.id, a.id)).toBe(false);
    expect(connect(c, b.id, a.id, 'image')).toBe(false);
    expect(a.inputs.image).toBe(clip.id);
    expect(canConnect(c, out.id, a.id)).toBe(false);
    expect(canConnect(c, a.id, a.id)).toBe(false);
    expect(connect(c, clip.id, b.id, 'nope')).toBe(false);
  });

  it('keep the chain whole when nodes in it are removed, and never remove the output', () => {
    const c = createComp();
    const clip = clipOf(c);
    const out = outputNode(c)!;
    const a = createCompNode('transform');
    const b = createCompNode('effect', { effect: 'gaussianBlur' });
    addNodeAfter(c, a, clip.id);
    addNodeAfter(c, b, a.id);
    removeNodes(c, [a.id, b.id, out.id]);
    expect(c.nodes[out.id]).toBeDefined();
    expect(out.inputs.image).toBe(clip.id);
    expect(Object.keys(c.nodes)).toHaveLength(2);
  });

  it('merge two sources and list the media they need', () => {
    const c = createComp();
    const clip = clipOf(c);
    const out = outputNode(c)!;
    const media = createCompNode('media');
    media.params.media.value = 'm1';
    const merge = createCompNode('merge');
    addNodeAfter(c, merge, clip.id);
    // the chain flows through the background
    expect(merge.inputs.bg).toBe(clip.id);
    c.nodes[media.id] = media;
    expect(connect(c, media.id, merge.id, 'fg')).toBe(true);
    expect(evalOrder(c, out.id)).toEqual([clip.id, media.id, merge.id, out.id]);
    expect(compMedia(c)).toEqual(['m1']);
    // an unused or disabled node plays nothing
    media.enabled = false;
    expect(compMedia(c)).toEqual([]);
    c.enabled = false;
    expect(compMedia(c)).toEqual([]);
  });
});

describe('inserting nodes', () => {
  it('names nodes uniquely', () => {
    const comp = createComp();
    expect(nextNodeName(comp, 'merge')).toBe('Merge 1');
    const m = createCompNode('merge', { name: nextNodeName(comp, 'merge') });
    comp.nodes[m.id] = m;
    expect(nextNodeName(comp, 'merge')).toBe('Merge 2');
    expect(nextNodeName(comp, 'clip')).toBe('Clip');
  });

  it('puts an operator after the selected node and makes room downstream', () => {
    const comp = createComp();
    const clip = Object.values(comp.nodes).find((n) => n.type === 'clip')!;
    const out = outputNode(comp)!;
    const x0 = out.x;
    const blur = createCompNode('effect', { effect: 'gaussianBlur' });
    const sel = insertNode(comp, blur, clip.id, { x: 0, y: 0 });
    expect(sel).toBe(blur);
    expect(blur.inputs.image).toBe(clip.id);
    expect(out.inputs.image).toBe(blur.id);
    expect(out.x).toBe(x0 + COMP_STEP_X);
  });

  it('lays a source over the selected node with a new merge', () => {
    const comp = createComp();
    const clip = Object.values(comp.nodes).find((n) => n.type === 'clip')!;
    const text = createCompNode('text');
    const merge = insertNode(comp, text, clip.id, { x: 0, y: 0 });
    expect(merge.type).toBe('merge');
    expect(merge.inputs.bg).toBe(clip.id);
    expect(merge.inputs.fg).toBe(text.id);
    expect(outputNode(comp)!.inputs.image).toBe(merge.id);
  });

  it('wires a shape into the selected node’s mask', () => {
    const comp = createComp();
    const clip = Object.values(comp.nodes).find((n) => n.type === 'clip')!;
    const merge = insertNode(comp, createCompNode('solid'), clip.id, { x: 0, y: 0 });
    const shape = createCompNode('shape');
    expect(insertNode(comp, shape, merge.id, { x: 0, y: 0 })).toBe(shape);
    expect(merge.inputs.mask).toBe(shape.id);
  });

  it('only adds a node when nothing is selected', () => {
    const comp = createComp();
    const solid = createCompNode('solid');
    insertNode(comp, solid, null, { x: 5, y: 6 });
    expect([solid.x, solid.y]).toEqual([5, 6]);
    expect(Object.values(comp.nodes).some((n) => Object.values(n.inputs).includes(solid.id))).toBe(false);
  });
});

describe('loading compositions', () => {
  it('drops wires to missing nodes and fills in missing settings', () => {
    const comp = createComp();
    const clip = clipOf(comp);
    const merge = createCompNode('merge');
    merge.inputs.bg = clip.id;
    merge.inputs.fg = 'gone';
    delete (merge.params as Record<string, unknown>).opacity;
    comp.nodes[merge.id] = merge;
    expect(repairComp(comp)).toBeNull();
    expect(merge.inputs.fg).toBeNull();
    expect(merge.params.opacity.value).toBe(100);
  });

  it('reports a composition without an output', () => {
    const comp = createComp();
    removeNodes(comp, []);
    delete comp.nodes[outputNode(comp)!.id];
    expect(repairComp(comp)).toMatch(/without an output/);
  });

  it('keeps nodes from a newer version as they are', () => {
    const comp = createComp();
    comp.nodes.future = { id: 'future', type: 'particles' as never, name: 'Particles', x: 0, y: 0, enabled: true, inputs: { thing: null }, params: { rate: { value: 3 } } };
    expect(repairComp(comp)).toBeNull();
    expect(comp.nodes.future.params.rate.value).toBe(3);
  });
});

describe('new compositions', () => {
  it('fit the clip the way the clip is fitted', () => {
    expect(clipOf(createComp()).params.fit.value).toBe('fit');
    expect(clipOf(createComp('fill')).params.fit.value).toBe('fill');
    expect(compNodeSpec({ type: 'clip' })!.params[0].options!.map((o) => o.value)).toEqual(['fit', 'fill', 'stretch', 'none']);
  });
});
