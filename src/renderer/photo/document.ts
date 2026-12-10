/**
 * Photo documents on disk (.veyraphoto, see main/photofile.ts): what saving writes besides the
 * document JSON — the rasters at their current revisions, the flattened picture that video
 * projects use, and a small preview.
 */
import type { Project } from '@core/model';
import { canvas } from '@core/photo';
import type { SaveResult, VersionEntry } from '@shared/ipc';
import { viewerEngine } from '../panels/Viewer';
import * as rasters from './raster';

export { PHOTO_EXT, PHOTO_FILTERS, isPhotoPath } from './ext';

/** The picture as the program canvas renders it, at full size. */
export async function renderComposite(p: Project, width?: number): Promise<ImageBitmap> {
  const seq = canvas(p);
  if (!seq) throw new Error('The photo has no canvas');
  const engine = viewerEngine('program');
  if (!engine) throw new Error('The canvas isn’t ready yet. Try again in a moment');
  const bmp = await engine.grab(0, width ?? seq.settings.width, seq.id);
  if (!bmp) throw new Error('The picture couldn’t be rendered. Check the GPU status in Settings, then try again');
  return bmp;
}

async function encode(bmp: ImageBitmap, type: 'image/png' | 'image/jpeg', maxSide = 0, quality = 0.85, backdrop?: string): Promise<Uint8Array> {
  const k = maxSide ? Math.min(1, maxSide / Math.max(bmp.width, bmp.height)) : 1;
  const w = Math.max(1, Math.round(bmp.width * k));
  const h = Math.max(1, Math.round(bmp.height * k));
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext('2d')!;
  if (backdrop) {
    g.fillStyle = backdrop;
    g.fillRect(0, 0, w, h);
  }
  g.imageSmoothingQuality = 'high';
  g.drawImage(bmp, 0, 0, w, h);
  return new Uint8Array(await (await c.convertToBlob({ type, quality })).arrayBuffer());
}

export async function writePhoto(path: string, p: Project, json: string, o: { kind?: VersionEntry['kind']; expect?: string | null }): Promise<SaveResult> {
  const names = await rasters.flush(p);
  const bmp = await renderComposite(p);
  try {
    const composite = await encode(bmp, 'image/png');
    const thumbnail = await encode(bmp, 'image/jpeg', 320, 0.82, '#2a2a2a');
    return await window.veyra.photo.save({ path, json, rasters: names, composite, thumbnail, kind: o.kind, ...(o.expect !== undefined ? { expect: o.expect } : {}) });
  } finally {
    bmp.close();
  }
}
