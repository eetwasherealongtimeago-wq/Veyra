/** Copy and paste pixels through the system clipboard (PNG), so they move between apps too. */
import { addLayer, canvas, layerOfClip } from '@core/photo';
import { actSeq, store } from '../state/project';
import { editor, toast, useEditor } from '../state/editor';
import * as rasters from './raster';
import * as selection from './selection';
import { clearSelected } from './ops';
import { renderLayers, compositePixels } from './render';

/** The selected pixels of the current layer (or with `merged`, of the picture) as a PNG on the clipboard. */
export async function copy(merged = false): Promise<boolean> {
  const seq = canvas(store.state);
  if (!seq) return false;
  const id = editor().selection[0];
  if (!merged && (!id || !layerOfClip(seq, id))) {
    toast('Select a layer to copy from, or use Copy merged.', 'info');
    return false;
  }
  const W = seq.settings.width;
  const H = seq.settings.height;
  const c = new OffscreenCanvas(W, H);
  const g = c.getContext('2d')!;
  if (merged) g.putImageData(await compositePixels(), 0, 0);
  else {
    const bmp = await renderLayers([id], true);
    g.drawImage(bmp, 0, 0);
    bmp.close();
  }
  selection.clipTo(g, new DOMMatrix());
  // Only the selected area (or the whole canvas without a selection).
  const b = selection.bounds() ?? { x: 0, y: 0, w: W, h: H };
  const out = new OffscreenCanvas(b.w, b.h);
  out.getContext('2d')!.drawImage(c, b.x, b.y, b.w, b.h, 0, 0, b.w, b.h);
  const blob = await out.convertToBlob({ type: 'image/png' });
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
  } catch (e) {
    toast(`Copying failed: ${(e as Error).message}. Click the canvas so the window has focus, then copy again.`, 'error');
    return false;
  }
  pastePlace = { x: b.x, y: b.y, w: b.w, h: b.h };
  return true;
}

export async function cut() {
  if (!selection.has()) return toast('Select pixels to cut first.', 'info');
  if (await copy(false)) clearSelected();
}

/** Where the last copy came from, so pasting puts it back in place. */
let pastePlace: { x: number; y: number; w: number; h: number } | null = null;

/** Paste an image from the clipboard as a new layer above the current one. */
export async function paste() {
  const seq = canvas(store.state);
  if (!seq) return;
  let blob: Blob | null = null;
  try {
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find((t) => t.startsWith('image/'));
      if (type) {
        blob = await item.getType(type);
        break;
      }
    }
  } catch {
    /* no permission or nothing readable */
  }
  if (!blob) return toast('The clipboard has no image to paste. Copy an image or a selection first.', 'info');
  const bmp = await createImageBitmap(blob);
  const W = seq.settings.width;
  const H = seq.settings.height;
  // Back where it was copied from when the size matches; otherwise centred (or into the selection).
  const sel = selection.bounds();
  const place = pastePlace && pastePlace.w === bmp.width && pastePlace.h === bmp.height ? pastePlace : sel && sel.w === bmp.width && sel.h === bmp.height ? sel : null;
  const x = place ? place.x : Math.round((W - bmp.width) / 2);
  const y = place ? place.y : Math.round((H - bmp.height) / 2);
  const raster = rasters.createRaster(bmp.width, bmp.height, (ctx) => ctx.drawImage(bmp, 0, 0));
  bmp.close();
  const above = editor().selection[0] ? layerOfClip(seq, editor().selection[0])?.track.id ?? null : null;
  const used = new Set(seq.videoTracks.map((t) => t.name));
  let n = 1;
  while (used.has(`Layer ${n}`)) n++;
  let id: string | null = null;
  actSeq('Paste', (s) => {
    id = addLayer(s, { kind: 'pixels', raster, name: `Layer ${n}` }, above);
    // Raster centre goes where the pasted image's centre belongs.
    const v = s.clips[id].video!;
    v.transform.x.value = x + raster.width / 2 - W / 2;
    v.transform.y.value = y + raster.height / 2 - H / 2;
  });
  useEditor.setState({ selection: id ? [id] : [], selectedTransition: null });
  selection.deselect();
}
