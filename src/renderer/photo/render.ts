/** Rendered pixels for photo tools: the picture as shown, or some layers on their own. */
import { canvas } from '@core/photo';
import { store } from '../state/project';
import { viewerEngine } from '../panels/Viewer';

function engine() {
  const e = viewerEngine('program');
  if (!e) throw new Error('The canvas isn’t ready yet. Try again in a moment');
  return e;
}

/** Bitmap → RGBA pixels. */
export function pixelsOf(bmp: ImageBitmap | OffscreenCanvas, w = bmp.width, h = bmp.height): ImageData {
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(bmp, 0, 0, w, h);
  return g.getImageData(0, 0, w, h);
}

let cached: { key: unknown; img: Promise<ImageData> } | null = null;

/** The picture as the canvas shows it, every visible layer and the background, at full size. */
export function compositePixels(): Promise<ImageData> {
  const key = store.state;
  if (cached && cached.key === key) return cached.img;
  const seq = canvas(store.state);
  if (!seq) return Promise.reject(new Error('The photo has no canvas'));
  const img = engine()
    .grab(0, seq.settings.width, seq.id)
    .then((bmp) => {
      if (!bmp) throw new Error('The picture couldn’t be rendered. Check the GPU status in Settings, then try again');
      const d = pixelsOf(bmp);
      bmp.close();
      return d;
    });
  cached = { key, img };
  img.catch(() => {
    if (cached?.img === img) cached = null;
  });
  return img;
}

/** Forget the cached picture (a raster changed without a document change, mid-stroke). */
export function dropComposite() {
  cached = null;
}

/**
 * Some layers on a transparent canvas at full size. `neutral`: at full opacity, normal blending,
 * without masks (a layer's own pixels, for rasterizing).
 */
export async function renderLayers(clipIds: string[], neutral = false, keepMasks = false): Promise<ImageBitmap> {
  const seq = canvas(store.state);
  if (!seq) throw new Error('The photo has no canvas');
  const bmp = await engine().grab(0, seq.settings.width, seq.id, { clips: clipIds, neutral, keepMasks });
  if (!bmp) throw new Error('The layer couldn’t be rendered. Check the GPU status in Settings, then try again');
  return bmp;
}
