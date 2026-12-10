import { describe, expect, it } from 'vitest';
import { addLayer, canvas, createPhotoProject, duplicateLayer, layers, moveLayer, moveLayerTo, removeLayer, renameLayer, TRANSPARENT, MAX_CANVAS } from '@core/photo';
import { parseProject, serializeProject } from '@core/serialize';
import type { MediaItem } from '@core/model';
import { produce } from 'immer';

const image = (w: number, h: number): MediaItem =>
  ({ id: `med_${w}x${h}`, kind: 'image', name: `photo ${w}.jpg`, path: `/p/${w}.jpg`, duration: 0, label: 'none', video: { width: w, height: h } }) as unknown as MediaItem;

const names = (p: ReturnType<typeof createPhotoProject>) => layers(canvas(p)!).map((l) => l.track.name);

describe('photo documents', () => {
  it('starts as an empty canvas of the requested size and background, clamped to the limits', () => {
    const p = createPhotoProject('Poster', 2480, 3508, TRANSPARENT);
    const seq = canvas(p)!;
    expect(p.mode).toBe('photo');
    expect(seq.settings).toMatchObject({ width: 2480, height: 3508, background: TRANSPARENT });
    expect(seq.videoTracks).toHaveLength(0);
    expect(seq.audioTracks).toHaveLength(0);
    expect(canvas(createPhotoProject('Big', 99999, 0.2, '#fff'))!.settings).toMatchObject({ width: MAX_CANVAS, height: 1 });
  });

  it('adds layers on top or above the selected one, listed top to bottom', () => {
    const p = createPhotoProject('Doc', 1000, 1000, '#ffffff');
    const seq = canvas(p)!;
    addLayer(seq, { kind: 'fill', color: '#ff0000' });
    const textId = addLayer(seq, { kind: 'text', text: 'Hello' });
    addLayer(seq, { kind: 'adjustment' }, seq.videoTracks[0].id);
    expect(names(p)).toEqual(['Hello', 'Adjustment', 'Color fill']);
    const l = layers(seq);
    expect(l.every((x) => x.clip && x.clip.start === 0 && x.clip.trackId === x.track.id)).toBe(true);
    expect(seq.clips[textId].type).toBe('text');
  });

  it('keeps an image at its pixel size, and fits one larger than the canvas', () => {
    const p = createPhotoProject('Doc', 1000, 800, '#ffffff');
    const seq = canvas(p)!;
    const small = addLayer(seq, { kind: 'image', media: image(400, 300), canvasW: 1000, canvasH: 800 });
    const big = addLayer(seq, { kind: 'image', media: image(4000, 3000), canvasW: 1000, canvasH: 800 });
    expect(seq.clips[small].video!.fit).toBe('none');
    expect(seq.clips[big].video!.fit).toBe('fit');
    expect(seq.clips[small].mediaId).toBe('med_400x300');
    expect(names(p)).toEqual(['photo 4000', 'photo 400']);
  });

  it('reorders, duplicates, renames and removes layers', () => {
    const p = createPhotoProject('Doc', 100, 100, '#ffffff');
    const seq = canvas(p)!;
    addLayer(seq, { kind: 'fill', color: '#111111' });
    addLayer(seq, { kind: 'text', text: 'B' });
    addLayer(seq, { kind: 'text', text: 'C' });
    expect(names(p)).toEqual(['C', 'B', 'Color fill']);
    const fill = layers(seq)[2].track.id;
    moveLayer(seq, fill, 1);
    expect(names(p)).toEqual(['C', 'Color fill', 'B']);
    moveLayerTo(seq, fill, 0);
    expect(names(p)).toEqual(['Color fill', 'C', 'B']);
    moveLayer(seq, fill, 1); // already on top
    expect(names(p)).toEqual(['Color fill', 'C', 'B']);
    const copy = duplicateLayer(seq, fill)!;
    expect(names(p)).toEqual(['Color fill copy', 'Color fill', 'C', 'B']);
    expect(seq.clips[copy].color).toBe('#111111');
    seq.clips[copy].color = '#222222';
    expect(layers(seq)[1].clip!.color).toBe('#111111'); // a real copy, not shared
    renameLayer(seq, fill, '  Base  ');
    expect(layers(seq)[1].track.name).toBe('Base');
    expect(layers(seq)[1].clip!.name).toBe('Base');
    removeLayer(seq, fill);
    expect(names(p)).toEqual(['Color fill copy', 'C', 'B']);
    expect(Object.keys(seq.clips)).toHaveLength(3);
  });

  it('survives saving and opening', () => {
    const p = createPhotoProject('Doc', 640, 480, '#000000');
    addLayer(canvas(p)!, { kind: 'text', text: 'Saved' });
    const { project, repairs } = parseProject(serializeProject(p));
    expect(repairs).toEqual([]);
    expect(project.mode).toBe('photo');
    expect(layers(canvas(project)!).map((l) => l.track.name)).toEqual(['Saved']);
  });
  it('duplicates inside an Immer recipe, the way the editor applies edits', () => {
    const p = createPhotoProject('Draft', 400, 300, '#ffffff');
    addLayer(canvas(p)!, { kind: 'fill', color: '#ff0000' });
    const fill = layers(canvas(p)!)[0].track.id;
    const next = produce(p, (d) => void duplicateLayer(canvas(d)!, fill));
    expect(names(next)).toEqual(['Color fill copy', 'Color fill']);
    expect(names(p)).toEqual(['Color fill']);
  });
});
