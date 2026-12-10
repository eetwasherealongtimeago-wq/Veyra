import { describe, expect, it } from 'vitest';
import { hitTest, layoutTracks, RULER_H, type View } from '../src/renderer/panels/timeline/geometry';
import { put, setup } from './helpers';

describe('timeline hit test', () => {
  const view: View = { pxPerSec: 100, scrollSec: 0, scrollY: 0, width: 1000, height: 400 };
  const at = (x: number) => {
    const { project, seq, v1 } = setup();
    const a = put(project, seq, 'm10', v1, 0, 2);
    const b = put(project, seq, 'm10', v1, 2, 2);
    const l = layoutTracks(seq);
    const row = l.byId.get(v1)!;
    const h = hitTest(seq, l, view, x, RULER_H + row.y + row.h / 2);
    return h.kind === 'clip' ? `${h.clip.id === a.id ? 'a' : h.clip.id === b.id ? 'b' : '?'} ${h.zone}` : h.kind;
  };

  it('picks the edge on the side of the cut the pointer is on', () => {
    expect(at(197)).toBe('a end');
    expect(at(199.5)).toBe('a end');
    expect(at(200)).toBe('b start');
    expect(at(203)).toBe('b start');
  });

  it('finds clip bodies, outer edges and empty track', () => {
    expect(at(100)).toBe('a body');
    expect(at(2)).toBe('a start');
    expect(at(398)).toBe('b end');
    expect(at(403)).toBe('b end');
    expect(at(420)).toBe('track');
  });
});
