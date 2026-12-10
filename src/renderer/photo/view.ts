/** Zooming and panning the photo canvas from commands (the canvas reports its size here). */
import { canvas } from '@core/photo';
import { store } from '../state/project';
import { fitZoom, mapping, nextZoom, zoomAround } from './geometry';
import { photoState, usePhoto } from './state';

let stage = { w: 0, h: 0 };
export function setStageSize(w: number, h: number) {
  stage = { w, h };
}

function dims() {
  const seq = canvas(store.state);
  return seq ? { W: seq.settings.width, H: seq.settings.height } : null;
}

/** Current zoom in device pixels per canvas pixel (resolving "fit"). */
export function currentZoom(): number {
  const d = dims();
  if (!d || !stage.w) return 1;
  return mapping(photoState().view, stage.w, stage.h, d.W, d.H).z;
}

/** Zoom one step in or out, around a stage point (CSS pixels) or the middle. */
export function zoomStep(dir: 1 | -1, at?: { x: number; y: number }) {
  zoomTo(nextZoom(currentZoom(), dir), at);
}

export function zoomTo(z: number, at?: { x: number; y: number }) {
  const d = dims();
  if (!d || !stage.w) return;
  const m = mapping(photoState().view, stage.w, stage.h, d.W, d.H);
  const p = at ?? { x: stage.w / 2, y: stage.h / 2 };
  const v = zoomAround(m, Math.min(32, Math.max(0.01, z)), p.x, p.y, stage.w, stage.h, d.W, d.H);
  // Back to "fit" when it lands there, so resizing the window keeps the picture fitted.
  const fit = fitZoom(stage.w, stage.h, d.W, d.H);
  usePhoto.setState({ view: Math.abs(v.zoom - fit) < 1e-4 ? { zoom: 0, panX: 0, panY: 0 } : v });
}

export const zoomFit = () => usePhoto.setState({ view: { zoom: 0, panX: 0, panY: 0 } });
/** 100 %: one canvas pixel per screen pixel. */
export const zoomActual = () => zoomTo(1);

export function panBy(dx: number, dy: number) {
  const z = currentZoom();
  usePhoto.setState((s) => ({ view: { zoom: s.view.zoom || z, panX: s.view.panX + dx, panY: s.view.panY + dy } }));
}
