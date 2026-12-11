/**
 * Pictures between video projects and photo mode, without exporting files. A frame of the program,
 * or an image clip, opens in photo mode; "Back to <project>" saves the photo, opens the project
 * again and places the photo at the frame it came from, or switches the image's clips over to the
 * edited photo. Photo documents in a video project stay linked to their file: saving the photo
 * again updates every clip that shows it.
 */
import type { PhotoOrigin, Sequence } from '@core/model';
import { createMediaClip, createTrack } from '@core/factory';
import { addTrack as addTrackTo, placeClips } from '@core/timeline';
import { FLICKS, formatTimecode, frameDuration } from '@core/time';
import { TRANSPARENT } from '@core/photo';
import { actSeq, act, activeSequence, store } from '../state/project';
import { editor, select, toast } from '../state/editor';
import { settings } from '../state/settings';
import { baseName, dirName, importMedia, refreshStillsAt } from './media';
import { newPhotoProject, openImageAsPhoto, openProject, save } from './session';
import { isPhotoPath } from '../photo/ext';

/** Read fresh: awaits in between switch projects. */
const photoMode = () => store.state.mode === 'photo';

const setOrigin = (o: PhotoOrigin) =>
  store.apply(
    'Link to video project',
    (d) => {
      d.origin = o;
    },
    { history: false },
  );

/** The video project has to be on disk to come back to: save it first, after asking. */
async function readyToLeave(what: string, where: string): Promise<boolean> {
  if (editor().projectPath && !store.isDirty()) return true;
  const name = store.state.name;
  const choice = await window.veyra.dialog.message({
    type: 'question',
    message: `Save “${name}” and ${what}?`,
    detail: editor().projectPath
      ? `In photo mode, Back to ${name} saves the photo and brings you back here with it ${where}.`
      : `The project needs a file to come back to. In photo mode, Back to ${name} saves the photo and brings you back here with it ${where}.`,
    buttons: ['Save and continue', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
  });
  return choice === 0 && (await save());
}

/** The image to edit: a selected image clip, else the image selected or open in the media pool. */
function selectedImage(): string | null {
  const p = store.state;
  const seq = activeSequence();
  for (const id of editor().selection) {
    const c = seq?.clips[id];
    if (c?.mediaId && p.media[c.mediaId]?.kind === 'image') return c.mediaId;
  }
  for (const id of [...editor().mediaSelection, editor().inspectorMediaId]) if (id && p.media[id]?.kind === 'image') return id;
  return null;
}

export const canEditImageInPhoto = () => store.state.mode !== 'photo' && !!selectedImage();

/** Open the program frame at the playhead as a new photo, on a pixel layer, as it's shown. */
export async function editFrameInPhoto(): Promise<boolean> {
  if (store.state.mode === 'photo') return false;
  const seq = activeSequence();
  if (!seq) {
    toast('Open a sequence first, then put the playhead on the frame to edit.', 'info');
    return false;
  }
  const t = editor().playhead;
  const { viewerEngine } = await import('../panels/Viewer');
  const engine = viewerEngine('program');
  const { width: W, height: H, frameRate } = seq.settings;
  const bmp = engine ? await engine.grab(t, W, seq.id) : null;
  if (!bmp) {
    toast('The frame couldn’t be rendered. Check the GPU status in Settings, then try again.', 'error');
    return false;
  }
  try {
    const tc = formatTimecode(t, frameRate);
    if (!(await readyToLeave('edit this frame in photo mode', `at ${tc}`))) return false;
    const origin: PhotoOrigin = { path: editor().projectPath!, name: store.state.name, sequenceId: seq.id, at: t };
    if (!(await newPhotoProject(`${store.state.name} frame ${tc.replace(/[:;]/g, '.')}`, W, H, TRANSPARENT))) return false;
    const [rasters, { insertPixelLayer }] = await Promise.all([import('../photo/raster'), import('../photo/ops')]);
    const raster = rasters.createRaster(W, H, (ctx) => ctx.drawImage(bmp, 0, 0, W, H));
    insertPixelLayer('Frame from video', raster, `Frame ${tc}`, null);
    setOrigin(origin);
    store.markSaved(); // nothing to save yet: the picture is the frame
    return true;
  } finally {
    bmp.close();
  }
}

/**
 * Open an image of the project in photo mode. The image stays a linked layer (the file is not
 * copied or changed); going back switches the clips that use it to the edited photo. A photo
 * document opens as itself, and going back updates it everywhere it's used.
 */
export async function editImageInPhoto(mediaId: string | null = selectedImage()): Promise<boolean> {
  const m = mediaId ? store.state.media[mediaId] : null;
  if (!m || m.kind !== 'image' || store.state.mode === 'photo') {
    toast('Select an image clip, or an image in the media pool, to edit it in photo mode.', 'info');
    return false;
  }
  if (!(await window.veyra.fs.stat(m.path))) {
    toast(`${baseName(m.path)} is missing. Relink it, then try again.`, 'error');
    return false;
  }
  const { isRaw } = await import('../photo/raw');
  if (isRaw(m.path)) {
    toast('Camera raw files open in photo mode from the start screen, with Open an image.', 'info');
    return false;
  }
  const seq = activeSequence();
  if (!(await readyToLeave(`edit ${m.name} in photo mode`, 'in place of the original image'))) return false;
  const doc = isPhotoPath(m.path);
  const origin: PhotoOrigin = { path: editor().projectPath!, name: store.state.name, sequenceId: seq?.id ?? '', at: editor().playhead, ...(doc ? {} : { replaceMediaId: m.id }) };
  if (doc) {
    await openProject(m.path);
    if (editor().projectPath !== m.path) return false;
  } else {
    await openImageAsPhoto(m.path);
    if (!photoMode()) return false;
  }
  setOrigin(origin);
  store.markSaved();
  return true;
}

export const canReturnToVideo = () => store.state.mode === 'photo' && !!store.state.origin;

/** Save the photo, open the video project it came from and put the photo there. */
export async function returnToVideo(): Promise<boolean> {
  const o = store.state.origin;
  if (store.state.mode !== 'photo' || !o) return false;
  if (!(await window.veyra.fs.stat(o.path))) {
    toast(`“${o.name}” isn’t at ${o.path} any more. Open it from the start screen, then import this photo there.`, 'error');
    return false;
  }
  if (!(await save({ dir: dirName(o.path) }))) return false;
  const photo = editor().projectPath;
  if (!photo || !isPhotoPath(photo)) return false;
  await openProject(o.path);
  if (editor().projectPath !== o.path) return false;
  return placePhoto(photo, o);
}

async function placePhoto(path: string, o: PhotoOrigin): Promise<boolean> {
  const name = baseName(path).replace(/\.veyraphoto$/i, '');
  let m = Object.values(store.state.media).find((x) => x.path === path) ?? null;
  const already = !!m;
  if (m) await refreshStillsAt(path);
  else {
    const [id] = await importMedia([path]);
    m = id ? store.state.media[id] : null;
    if (!m) return false;
  }
  const photoId = m.id;
  if (o.replaceMediaId && store.state.media[o.replaceMediaId]) {
    let n = 0;
    act('Use edited photo', (p) => {
      for (const s of Object.values(p.sequences))
        for (const c of Object.values(s.clips))
          if (c.mediaId === o.replaceMediaId) {
            c.mediaId = photoId;
            n++;
          }
    });
    toast(n ? `${n === 1 ? 'The clip' : `${n} clips`} of ${store.state.media[o.replaceMediaId]?.name ?? 'the image'} now show${n === 1 ? 's' : ''} the edited photo.` : `${name} is in the media pool.`, 'ok');
    return true;
  }
  if (already) {
    toast(`${name} is updated everywhere it’s used.`, 'ok');
    return true;
  }
  // A frame: on top of the picture, at the frame it came from.
  const seqId = store.state.sequences[o.sequenceId] ? o.sequenceId : store.state.activeSequenceId;
  if (!seqId) {
    toast(`${name} is in the media pool.`, 'ok');
    return true;
  }
  if (store.state.activeSequenceId !== seqId) (await import('./edit')).openSequence(seqId);
  const media = m;
  let placed: string | null = null;
  let track = '';
  actSeq(`Place ${name}`, (s) => {
    const fr = frameDuration(s.settings.frameRate);
    const d = Math.max(fr, Math.round((settings().defaultStillSec * FLICKS) / fr) * fr);
    // The first unlocked track above everything that's in the picture over the photo's span.
    const busy = new Set(Object.values(s.clips).filter((c) => c.start < o.at + d && c.start + c.duration > o.at).map((c) => c.trackId));
    let above = -1;
    s.videoTracks.forEach((t, i) => busy.has(t.id) && (above = i));
    let tr = s.videoTracks.slice(above + 1).find((t) => !t.locked) ?? null;
    if (!tr) {
      tr = createTrack('video', s.videoTracks.length);
      addTrackTo(s as Sequence, tr);
    }
    const c = createMediaClip(media, tr.id, 'video', o.at, { duration: d });
    placeClips(s as Sequence, [c], 'overwrite');
    placed = c.id;
    track = tr.name;
  });
  if (!placed) return false;
  select([placed]);
  const { program } = await import('./transport');
  program.seek(o.at);
  toast(`${name} is on ${track} at ${formatTimecode(o.at, store.state.sequences[seqId].settings.frameRate)}.`, 'ok');
  return true;
}
