/** Photo mode actions: layers on the canvas, and exporting the picture. */
import { addLayer, canvas, duplicateLayer, layerOfClip, layers, moveLayer, moveLayerTo, removeLayer, renameLayer, TRANSPARENT, type Layer, type NewLayer } from '@core/photo';
import { actSeq, store } from '../state/project';
import { editor, toast, useEditor } from '../state/editor';
import { baseName, IMAGE_EXT, importMedia } from './media';
import * as rasters from '../photo/raster';
import { isRaw, RAW_EXT } from '../photo/raw';

export const IMAGE_FILTERS = [
  { name: 'Images and camera raw', extensions: [...IMAGE_EXT, ...RAW_EXT] },
  { name: 'Camera raw', extensions: RAW_EXT },
];

export function selectedLayer(): Layer | null {
  const seq = canvas(store.state);
  const id = editor().selection[0];
  return seq && id ? layerOfClip(seq, id) : null;
}

function select(clipId: string | null) {
  useEditor.setState({ selection: clipId ? [clipId] : [], selectedTransition: null, focus: 'program' });
}

function add(label: string, spec: NewLayer) {
  let id: string | null = null;
  actSeq(label, (s) => {
    id = addLayer(s, spec, selectedLayer()?.track.id);
  });
  select(id);
}

/** A name not used by another layer: "Layer 1", "Layer 2"… */
function nextName(base: string): string {
  const seq = canvas(store.state);
  const used = new Set(seq ? layers(seq).map((l) => l.track.name) : []);
  for (let i = 1; ; i++) if (!used.has(`${base} ${i}`)) return `${base} ${i}`;
}

/** An empty, transparent layer to paint on, the size of the canvas. */
export function addPixelLayer() {
  const seq = canvas(store.state);
  if (!seq) return;
  const raster = rasters.createRaster(seq.settings.width, seq.settings.height);
  add('New layer', { kind: 'pixels', raster, name: nextName('Layer') });
}

/** Give the selected layer a white mask (shows everything) to paint black into. */
export function addLayerMask(init?: (ctx: OffscreenCanvasRenderingContext2D) => void) {
  const l = selectedLayer();
  const seq = canvas(store.state);
  if (!l?.clip || !seq || l.clip.video?.mask) return;
  const raster = rasters.createRaster(seq.settings.width, seq.settings.height, (ctx) => {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, seq.settings.width, seq.settings.height);
    init?.(ctx);
  });
  const id = l.clip.id;
  actSeq('Add layer mask', (s) => {
    const c = s.clips[id];
    if (c.video) c.video.mask = { raster, enabled: true, invert: false, density: 1, feather: 0 };
  });
}

export function deleteLayerMask() {
  const l = selectedLayer();
  if (!l?.clip?.video?.mask) return;
  const id = l.clip.id;
  actSeq('Delete layer mask', (s) => {
    delete s.clips[id].video!.mask;
  });
}

export const addTextLayer = () => add('Add text layer', { kind: 'text', text: 'Text' });
export const addFillLayer = (color = '#ffffff') => add('Add color fill', { kind: 'fill', color });
export const addAdjustmentLayer = () => add('Add adjustment layer', { kind: 'adjustment' });

/** Add images as layers above the selected one (asks for files when none are given). */
export async function addImageLayers(paths?: string[]): Promise<void> {
  if (!paths) paths = await window.veyra.dialog.openFiles({ title: 'Add image', filters: IMAGE_FILTERS, multi: true });
  if (!paths.length) return;
  // Camera raw files are developed first, one at a time.
  const raws = paths.filter(isRaw);
  if (raws.length) {
    useEditor.setState({ dialog: { kind: 'raw', path: raws[0], mode: 'layer' } });
    if (raws.length > 1) toast(`Raw files are developed one at a time. Add ${baseName(raws[1])}${raws.length > 2 ? ` and ${raws.length - 2} more` : ''} after this one.`, 'info');
    paths = paths.filter((p) => !isRaw(p));
    if (!paths.length) return;
  }
  await importMedia(paths);
  const seq = canvas(store.state);
  if (!seq) return;
  const byPath = new Map(Object.values(store.state.media).map((m) => [m.path, m]));
  const images = paths.map((p) => byPath.get(p)).filter((m) => m?.kind === 'image');
  const skipped = paths.filter((p) => byPath.get(p)?.kind !== 'image');
  if (skipped.length) toast(`${baseName(skipped[0])}${skipped.length > 1 ? ` and ${skipped.length - 1} more` : ''} ${skipped.length > 1 ? "aren't images" : "isn't an image"}, so ${skipped.length > 1 ? 'they were' : 'it was'} not added.`, 'warn');
  if (!images.length) return;
  let id: string | null = null;
  actSeq(images.length > 1 ? 'Add image layers' : 'Add image layer', (s) => {
    let above = selectedLayer()?.track.id ?? null;
    for (const m of images) {
      id = addLayer(s, { kind: 'image', media: m!, canvasW: s.settings.width, canvasH: s.settings.height }, above);
      above = s.clips[id].trackId;
    }
  });
  select(id);
}

export function deleteSelectedLayer() {
  const l = selectedLayer();
  if (!l) return;
  const list = layers(canvas(store.state)!);
  const i = list.findIndex((x) => x.track.id === l.track.id);
  actSeq('Delete layer', (s) => removeLayer(s, l.track.id));
  const rest = layers(canvas(store.state)!);
  select(rest[Math.min(i, rest.length - 1)]?.clip?.id ?? null);
}

export function duplicateSelectedLayer() {
  const l = selectedLayer();
  if (!l) return;
  let id: string | null = null;
  // The copy gets its own pixels and mask, so painting on one doesn't change the other.
  const pixels = l.clip?.raster ? rasters.cloneRaster(l.clip.raster) : null;
  const mask = l.clip?.video?.mask ? rasters.cloneRaster(l.clip.video.mask.raster) : null;
  actSeq('Duplicate layer', (s) => {
    id = duplicateLayer(s, l.track.id);
    const c = id ? s.clips[id] : null;
    if (c && pixels) c.raster = pixels;
    if (c?.video?.mask && mask) c.video.mask.raster = mask;
  });
  select(id);
}

/** Select the layer above (1) or below (-1) the selected one; with none selected, the top layer. */
export function selectNeighbour(dir: 1 | -1) {
  const seq = canvas(store.state);
  if (!seq) return;
  const list = layers(seq).filter((l) => l.clip);
  const cur = selectedLayer();
  const i = cur ? list.findIndex((l) => l.track.id === cur.track.id) : -1;
  const next = i < 0 ? list[0] : list[Math.min(list.length - 1, Math.max(0, i - dir))];
  if (next?.clip) select(next.clip.id);
}

export function moveSelectedLayer(dir: 1 | -1) {
  const l = selectedLayer();
  if (l) actSeq(dir > 0 ? 'Move layer up' : 'Move layer down', (s) => moveLayer(s, l.track.id, dir));
}

export function moveLayerToIndex(trackId: string, index: number) {
  actSeq('Move layer', (s) => moveLayerTo(s, trackId, index));
}

export function setLayerVisible(trackId: string, visible: boolean) {
  actSeq(visible ? 'Show layer' : 'Hide layer', (s) => {
    const t = s.videoTracks.find((x) => x.id === trackId);
    if (t) t.muted = !visible;
  });
}

export function setLayerLocked(trackId: string, locked: boolean) {
  actSeq(locked ? 'Lock layer' : 'Unlock layer', (s) => {
    const t = s.videoTracks.find((x) => x.id === trackId);
    if (t) t.locked = locked;
  });
}

export function renameLayerTo(trackId: string, name: string) {
  actSeq('Rename layer', (s) => renameLayer(s, trackId, name));
}

export type ImageFormat = 'png' | 'jpeg' | 'webp';
export const FORMATS: { value: ImageFormat; label: string; ext: string; mime: string; lossy: boolean; alpha: boolean }[] = [
  { value: 'png', label: 'PNG', ext: 'png', mime: 'image/png', lossy: false, alpha: true },
  { value: 'jpeg', label: 'JPEG', ext: 'jpg', mime: 'image/jpeg', lossy: true, alpha: false },
  { value: 'webp', label: 'WebP', ext: 'webp', mime: 'image/webp', lossy: true, alpha: true },
];

/** Render the canvas at `scale` (at most 1), encode it and write it where the user chooses. */
export async function exportImage(opts: { format: ImageFormat; quality: number; scale: number }): Promise<string | null> {
  const seq = canvas(store.state);
  if (!seq) return null;
  const f = FORMATS.find((x) => x.value === opts.format)!;
  const path = await window.veyra.dialog.saveFile({ title: 'Export image', defaultPath: `${store.state.name}.${f.ext}`, filters: [{ name: f.label, extensions: [f.ext] }] });
  if (!path) return null;
  const { viewerEngine } = await import('../panels/Viewer');
  const engine = viewerEngine('program');
  if (!engine) {
    toast("Couldn't export: the canvas isn't showing. Open the photo and try again.", 'error');
    return null;
  }
  const width = Math.max(1, Math.round(seq.settings.width * Math.min(1, opts.scale)));
  const bitmap = await engine.grab(0, width, seq.id);
  if (!bitmap) {
    toast("Couldn't export: the canvas couldn't be rendered. Check that every image layer's file is still there.", 'error');
    return null;
  }
  const out = new OffscreenCanvas(bitmap.width, bitmap.height);
  const g = out.getContext('2d')!;
  // JPEG has no transparency: transparent areas become white, as in other editors.
  if (!f.alpha && seq.settings.background === TRANSPARENT) {
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, out.width, out.height);
  }
  g.drawImage(bitmap, 0, 0);
  bitmap.close();
  const blob = await out.convertToBlob({ type: f.mime, quality: f.lossy ? opts.quality / 100 : undefined });
  try {
    await window.veyra.fs.writeBinary(path, new Uint8Array(await blob.arrayBuffer()));
  } catch (e) {
    toast(`Couldn't write ${baseName(path)}: ${(e as Error).message}`, 'error');
    return null;
  }
  toast(`Exported ${baseName(path)}, ${out.width} × ${out.height}`, 'ok', { label: 'Show', run: () => void window.veyra.app.showItemInFolder(path) });
  return path;
}
