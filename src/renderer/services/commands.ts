/**
 * Command registry: every action reachable from a shortcut, menu or the command
 * palette goes through here, so they always do the same thing.
 */
import { useEditor, editor, type Layout, type Tool } from '../state/editor';
import { settings, setSettings, type Settings } from '../state/settings';
import { store } from '../state/project';
import * as E from './edit';
import { program, source, activeTransport } from './transport';
import { newProject, openProject, closeProject, save, revealProject } from './session';
import { importMedia, MEDIA_FILTERS } from './media';
import * as P from './photo';
import { createCaptions, exportCaptions, transcribeMedia } from './transcribe';
import { canEditImageInPhoto, canReturnToVideo, editFrameInPhoto, editImageInPhoto, returnToVideo } from './roundtrip';
import { openSceneDialog } from './scenes';
import { openPauseDialog } from './pauses';
import { openDuckDialog } from './duck';
import { openReframeClips, openReframeSequence } from './reframe';
import type { MenuItemSpec } from '@shared/ipc';
import { PHOTO_COMMANDS, clearOrDeleteLayer } from '../photo/commands';

export interface Command {
  id: string;
  label: string;
  group: string;
  keys?: string[];
  run: () => void;
  enabled?: () => boolean;
  checked?: () => boolean;
  /** Also fire while typing in a text field (only Mod-chords). */
  global?: boolean;
  /** Fires on repeat while held (e.g. arrow keys). */
  repeat?: boolean;
  /** Only in photo projects. Commands without it work in video projects; see PHOTO_SHARED. */
  mode?: 'photo';
}

export const isMac = navigator.platform.toLowerCase().includes('mac');
export type Mode = 'video' | 'photo';
export const currentMode = (): Mode => (store.state.mode === 'photo' ? 'photo' : 'video');
/** Video commands that also make sense in a photo project; the rest (timeline, playback) stay out of its keys, menus and palette. */
const PHOTO_SHARED = new Set(['file.new', 'file.open', 'file.projects', 'file.close', 'file.save', 'file.saveAs', 'file.history', 'file.share', 'file.reveal', 'app.settings', 'edit.undo', 'edit.redo', 'view.palette', 'view.fullscreen', 'view.shortcuts', 'app.checkUpdates', 'app.about']);
export const inMode = (c: Command, mode: Mode = currentMode()): boolean => (mode === 'photo' ? c.mode === 'photo' || PHOTO_SHARED.has(c.id) : c.mode !== 'photo');
const hasLayer = () => !!P.selectedLayer();
const hasLayers = () => {
  const seq = store.state.activeSequenceId ? store.state.sequences[store.state.activeSequenceId] : null;
  return !!seq && seq.videoTracks.length > 0;
};
const hasSeq = () => !!store.state.activeSequenceId;
const hasSel = () => editor().selection.length > 0;
const setTool = (tool: Tool) => () => useEditor.setState({ tool });
const setLayout = (layout: Layout) => () => useEditor.setState({ layout });

async function importDialog() {
  const paths = await window.veyra.dialog.openFiles({ title: 'Import media', filters: MEDIA_FILTERS, multi: true });
  if (paths.length) await importMedia(paths);
}
async function importFolder() {
  const paths = await window.veyra.dialog.openFiles({ title: 'Import folder', directory: true });
  if (paths.length) await importMedia(paths);
}

export const COMMANDS: Command[] = [
  // File
  { id: 'file.new', label: 'New project', group: 'File', keys: ['Mod+Alt+N'], run: () => void newProject(), global: true },
  { id: 'file.open', label: 'Open project…', group: 'File', keys: ['Mod+O'], run: () => void openProject(), global: true },
  { id: 'file.projects', label: 'Recent and synced projects…', group: 'File', keys: ['Mod+Shift+O'], run: () => useEditor.setState({ dialog: { kind: 'projects' } }), global: true },
  { id: 'file.close', label: 'Close project', group: 'File', keys: ['Mod+Alt+W'], run: () => void closeProject(), enabled: () => !editor().home, global: true },
  { id: 'file.save', label: 'Save', group: 'File', keys: ['Mod+S'], run: () => void save(), global: true },
  { id: 'file.saveAs', label: 'Save as…', group: 'File', keys: ['Mod+Shift+S'], run: () => void save({ as: true }), global: true },
  { id: 'file.import', label: 'Import media…', group: 'File', keys: ['Mod+I'], run: () => void importDialog(), global: true },
  { id: 'file.importFolder', label: 'Import folder…', group: 'File', run: () => void importFolder() },
  { id: 'file.export', label: 'Export…', group: 'File', keys: ['Mod+M'], run: () => useEditor.setState({ layout: 'deliver' }), enabled: hasSeq, global: true },
  { id: 'file.history', label: 'Version history…', group: 'File', run: () => useEditor.setState({ dialog: { kind: 'history' } }) },
  { id: 'file.share', label: 'Share and transfer…', group: 'File', run: () => useEditor.setState({ dialog: { kind: 'share' } }) },
  { id: 'file.relink', label: 'Relink media…', group: 'File', run: () => useEditor.setState({ dialog: { kind: 'relink' } }) },
  { id: 'file.reveal', label: 'Show project file', group: 'File', run: revealProject, enabled: () => !!editor().projectPath },
  { id: 'app.settings', label: 'Settings…', group: 'File', keys: ['Mod+,'], run: () => useEditor.setState({ dialog: { kind: 'settings' } }), global: true },
  // Edit
  { id: 'edit.undo', label: 'Undo', group: 'Edit', keys: ['Mod+Z'], run: E.undo, enabled: () => store.canUndo(), repeat: true },
  { id: 'edit.redo', label: 'Redo', group: 'Edit', keys: isMac ? ['Mod+Shift+Z'] : ['Mod+Shift+Z', 'Mod+Y'], run: E.redo, enabled: () => store.canRedo(), repeat: true },
  { id: 'edit.cut', label: 'Cut', group: 'Edit', keys: ['Mod+X'], run: () => E.copySelection(true), enabled: hasSel },
  { id: 'edit.copy', label: 'Copy', group: 'Edit', keys: ['Mod+C'], run: () => E.copySelection(false), enabled: hasSel },
  { id: 'edit.paste', label: 'Paste', group: 'Edit', keys: ['Mod+V'], run: () => E.paste(false) },
  { id: 'edit.pasteInsert', label: 'Paste insert', group: 'Edit', keys: ['Mod+Shift+V'], run: () => E.paste(true) },
  { id: 'edit.delete', label: 'Delete', group: 'Edit', keys: ['Delete', 'Backspace'], run: () => E.deleteSelection(false) },
  { id: 'edit.rippleDelete', label: 'Ripple delete', group: 'Edit', keys: ['Shift+Delete', 'Shift+Backspace', 'Alt+Backspace'], run: () => E.deleteSelection(true) },
  { id: 'edit.selectAll', label: 'Select all', group: 'Edit', keys: ['Mod+A'], run: E.selectAll },
  { id: 'edit.deselect', label: 'Deselect all', group: 'Edit', keys: ['Mod+Shift+A', 'Escape'], run: () => useEditor.setState({ selection: [], selectedTransition: null }) },
  { id: 'edit.split', label: 'Split at playhead', group: 'Edit', keys: ['Mod+K', 'Mod+B'], run: () => E.razorAtPlayhead(false), enabled: hasSeq },
  { id: 'edit.splitAll', label: 'Split all tracks at playhead', group: 'Edit', keys: ['Mod+Shift+K'], run: () => E.razorAtPlayhead(true), enabled: hasSeq },
  { id: 'edit.rippleStart', label: 'Ripple trim start to playhead', group: 'Edit', keys: ['Q'], run: () => E.rippleTrimToPlayhead('start') },
  { id: 'edit.rippleEnd', label: 'Ripple trim end to playhead', group: 'Edit', keys: ['W'], run: () => E.rippleTrimToPlayhead('end') },
  { id: 'edit.insert', label: 'Insert from source', group: 'Edit', keys: [',', 'F9'], run: () => E.editFromSource('insert') },
  { id: 'edit.overwrite', label: 'Overwrite from source', group: 'Edit', keys: ['.', 'F10'], run: () => E.editFromSource('overwrite') },
  { id: 'edit.append', label: 'Append to end', group: 'Edit', keys: ['Shift+F12'], run: () => E.editFromSource('append') },
  { id: 'edit.lift', label: 'Lift in to out', group: 'Edit', keys: [';'], run: () => E.liftOrExtract(false) },
  { id: 'edit.extract', label: 'Extract in to out', group: 'Edit', keys: ["'"], run: () => E.liftOrExtract(true) },
  { id: 'edit.transition', label: 'Add cross dissolve', group: 'Edit', keys: ['Mod+T'], run: () => E.addTransition('dissolve', 'both') },
  { id: 'edit.enable', label: 'Enable / disable clip', group: 'Edit', keys: ['Shift+E', 'D'], run: E.toggleEnabled, enabled: hasSel },
  { id: 'edit.link', label: 'Link / unlink', group: 'Edit', keys: ['Mod+L'], run: E.toggleLink, enabled: hasSel },
  { id: 'edit.nudgeLeft', label: 'Nudge left one frame', group: 'Edit', keys: ['Alt+ArrowLeft'], run: () => E.nudge(-1), repeat: true },
  { id: 'edit.nudgeRight', label: 'Nudge right one frame', group: 'Edit', keys: ['Alt+ArrowRight'], run: () => E.nudge(1), repeat: true },
  { id: 'edit.title', label: 'Add title', group: 'Edit', keys: ['Mod+Shift+T'], run: () => E.addGenerated('text') },
  { id: 'edit.colorMatte', label: 'Add color matte', group: 'Edit', run: () => E.addGenerated('color') },
  { id: 'edit.adjustment', label: 'Add adjustment layer', group: 'Edit', run: () => E.addGenerated('adjustment') },
  { id: 'seq.new', label: 'New sequence', group: 'Sequence', keys: ['Mod+N'], run: () => E.newSequence(), global: true },
  { id: 'seq.addVideo', label: 'Add video track', group: 'Sequence', run: () => E.addTrack('video'), enabled: hasSeq },
  { id: 'seq.addAudio', label: 'Add audio track', group: 'Sequence', run: () => E.addTrack('audio'), enabled: hasSeq },
  { id: 'seq.settings', label: 'Sequence settings…', group: 'Sequence', run: () => { const id = store.state.activeSequenceId; if (id) useEditor.setState({ dialog: { kind: 'sequenceSettings', sequenceId: id } }); }, enabled: hasSeq },
  { id: 'seq.captions', label: 'Create captions from transcripts', group: 'Sequence', run: createCaptions, enabled: hasSeq },
  { id: 'seq.exportCaptions', label: 'Export captions…', group: 'Sequence', run: () => void exportCaptions(), enabled: hasSeq },
  {
    id: 'media.transcribe',
    label: 'Transcribe source clip',
    group: 'Clip',
    run: () => {
      const id = editor().source.mediaId;
      if (!id) return;
      useEditor.setState({ layout: 'edit', leftTab: 'transcript' });
      void transcribeMedia(id, settings().transcribeModel, settings().transcribeLanguage);
    },
    enabled: () => !!editor().source.mediaId,
  },
  // Marks
  { id: 'mark.in', label: 'Mark in', group: 'Mark', keys: ['I'], run: () => E.markIn() },
  { id: 'mark.out', label: 'Mark out', group: 'Mark', keys: ['O'], run: () => E.markOut() },
  { id: 'mark.clip', label: 'Mark clip', group: 'Mark', keys: ['X'], run: E.markClip },
  { id: 'mark.clearIn', label: 'Clear in', group: 'Mark', keys: ['Alt+I'], run: () => E.clearInOut(undefined, 'in') },
  { id: 'mark.clearOut', label: 'Clear out', group: 'Mark', keys: ['Alt+O'], run: () => E.clearInOut(undefined, 'out') },
  { id: 'mark.clear', label: 'Clear in and out', group: 'Mark', keys: ['Alt+X'], run: () => E.clearInOut() },
  { id: 'mark.goIn', label: 'Go to in', group: 'Mark', keys: ['Shift+I'], run: () => goMark('in') },
  { id: 'mark.goOut', label: 'Go to out', group: 'Mark', keys: ['Shift+O'], run: () => goMark('out') },
  { id: 'mark.marker', label: 'Add marker', group: 'Mark', keys: ['M'], run: E.addMarker },
  { id: 'mark.matchFrame', label: 'Match frame', group: 'Mark', keys: ['F'], run: E.matchFrame },
  // Between video and photo mode, without exporting
  { id: 'clip.reframe', label: 'Smart reframe…', group: 'Clip', run: () => openReframeClips(), enabled: hasSeq },
  { id: 'seq.reframe', label: 'Reframe for another shape…', group: 'Sequence', run: () => openReframeSequence(), enabled: hasSeq },
  { id: 'audio.duck', label: 'Duck music under speech…', group: 'Clip', run: () => openDuckDialog(), enabled: hasSeq },
  { id: 'clip.removePauses', label: 'Remove pauses…', group: 'Clip', run: () => openPauseDialog(), enabled: hasSeq },
  { id: 'clip.detectScenes', label: 'Detect scenes…', group: 'Clip', run: () => openSceneDialog(), enabled: hasSeq },
  { id: 'clip.frameToPhoto', label: 'Edit frame in photo mode', group: 'Clip', run: () => void editFrameInPhoto(), enabled: hasSeq },
  { id: 'clip.imageToPhoto', label: 'Edit image in photo mode', group: 'Clip', run: () => void editImageInPhoto(), enabled: canEditImageInPhoto },
  { id: 'photo.back', label: 'Back to video project', group: 'File', mode: 'photo', run: () => void returnToVideo(), enabled: canReturnToVideo, global: true },
  // Playback
  { id: 'play.toggle', label: 'Play / pause', group: 'Playback', keys: ['Space'], run: () => activeTransport().toggle() },
  { id: 'play.forward', label: 'Play forward (faster on repeat)', group: 'Playback', keys: ['L'], run: () => activeTransport().shuttle(1) },
  { id: 'play.reverse', label: 'Play reverse (faster on repeat)', group: 'Playback', keys: ['J'], run: () => activeTransport().shuttle(-1) },
  { id: 'play.stop', label: 'Stop', group: 'Playback', keys: ['K'], run: () => activeTransport().shuttle(0) },
  { id: 'play.prevFrame', label: 'Previous frame', group: 'Playback', keys: ['ArrowLeft'], run: () => activeTransport().step(-1), repeat: true },
  { id: 'play.nextFrame', label: 'Next frame', group: 'Playback', keys: ['ArrowRight'], run: () => activeTransport().step(1), repeat: true },
  { id: 'play.back10', label: 'Back 10 frames', group: 'Playback', keys: ['Shift+ArrowLeft'], run: () => activeTransport().step(-10), repeat: true },
  { id: 'play.fwd10', label: 'Forward 10 frames', group: 'Playback', keys: ['Shift+ArrowRight'], run: () => activeTransport().step(10), repeat: true },
  { id: 'play.prevEdit', label: 'Previous edit point', group: 'Playback', keys: ['ArrowUp'], run: () => E.goToEdit(-1), repeat: true },
  { id: 'play.nextEdit', label: 'Next edit point', group: 'Playback', keys: ['ArrowDown'], run: () => E.goToEdit(1), repeat: true },
  { id: 'play.start', label: 'Go to start', group: 'Playback', keys: ['Home'], run: () => activeTransport().seek(0) },
  { id: 'play.end', label: 'Go to end', group: 'Playback', keys: ['End'], run: () => activeTransport().seek(activeTransport().duration() - activeTransport().frameDur()) },
  { id: 'play.loop', label: 'Loop playback', group: 'Playback', keys: ['Mod+Shift+L'], run: () => useEditor.setState((s) => ({ loop: !s.loop })), checked: () => editor().loop },
  { id: 'play.inOut', label: 'Play in to out', group: 'Playback', keys: ['Mod+Shift+Space'], run: playInOut },
  { id: 'view.switchViewer', label: 'Switch source / program viewer', group: 'View', keys: ['Mod+Shift+1'], run: () => useEditor.setState((s) => ({ activeViewer: s.activeViewer === 'program' ? 'source' : 'program' })) },
  // Tools
  { id: 'tool.select', label: 'Selection tool', group: 'Tools', keys: ['V'], run: setTool('select') },
  { id: 'tool.trackForward', label: 'Track select forward', group: 'Tools', keys: ['A'], run: setTool('trackForward') },
  { id: 'tool.ripple', label: 'Ripple edit tool', group: 'Tools', keys: ['B'], run: setTool('ripple') },
  { id: 'tool.roll', label: 'Rolling edit tool', group: 'Tools', keys: ['N'], run: setTool('roll') },
  { id: 'tool.slip', label: 'Slip tool', group: 'Tools', keys: ['Y'], run: setTool('slip') },
  { id: 'tool.slide', label: 'Slide tool', group: 'Tools', keys: ['U'], run: setTool('slide') },
  { id: 'tool.razor', label: 'Razor tool', group: 'Tools', keys: ['C'], run: setTool('razor') },
  { id: 'tool.hand', label: 'Hand tool', group: 'Tools', keys: ['H'], run: setTool('hand') },
  { id: 'tool.zoom', label: 'Zoom tool', group: 'Tools', keys: ['Z'], run: setTool('zoom') },
  { id: 'tl.snap', label: 'Snapping', group: 'Timeline', keys: ['S'], run: () => useEditor.setState((s) => ({ snapping: !s.snapping })), checked: () => editor().snapping },
  { id: 'tl.linked', label: 'Linked selection', group: 'Timeline', run: () => useEditor.setState((s) => ({ linkedSelection: !s.linkedSelection })), checked: () => editor().linkedSelection },
  { id: 'tl.zoomIn', label: 'Zoom in', group: 'Timeline', keys: ['=', '+'], run: () => window.dispatchEvent(new CustomEvent('veyra:tlzoom', { detail: 1.5 })), repeat: true },
  { id: 'tl.zoomOut', label: 'Zoom out', group: 'Timeline', keys: ['-'], run: () => window.dispatchEvent(new CustomEvent('veyra:tlzoom', { detail: 1 / 1.5 })), repeat: true },
  { id: 'tl.zoomFit', label: 'Zoom to fit', group: 'Timeline', keys: ['\\', 'Shift+Z'], run: () => window.dispatchEvent(new CustomEvent('veyra:tlzoom', { detail: 0 })) },
  // Workspace
  { id: 'layout.edit', label: 'Edit layout', group: 'Workspace', keys: ['Shift+1'], run: setLayout('edit'), checked: () => editor().layout === 'edit' },
  { id: 'layout.composite', label: 'Composite layout', group: 'Workspace', keys: ['Shift+2'], run: setLayout('composite'), checked: () => editor().layout === 'composite' },
  { id: 'layout.color', label: 'Color layout', group: 'Workspace', keys: ['Shift+3'], run: setLayout('color'), checked: () => editor().layout === 'color' },
  { id: 'layout.audio', label: 'Audio layout', group: 'Workspace', keys: ['Shift+4'], run: setLayout('audio'), checked: () => editor().layout === 'audio' },
  { id: 'layout.deliver', label: 'Deliver layout', group: 'Workspace', keys: ['Shift+5'], run: setLayout('deliver'), checked: () => editor().layout === 'deliver' },
  { id: 'view.scopes', label: 'Video scopes', group: 'Workspace', keys: ['Mod+Shift+W'], run: () => useEditor.setState((s) => ({ scopes: !s.scopes })), checked: () => editor().scopes },
  { id: 'view.palette', label: 'Command palette…', group: 'Workspace', keys: ['Mod+Shift+P', 'Mod+P'], run: () => window.dispatchEvent(new CustomEvent('veyra:palette')), global: true },
  { id: 'view.shortcuts', label: 'Keyboard shortcuts…', group: 'Help', keys: ['Mod+Alt+K'], run: () => useEditor.setState({ dialog: { kind: 'shortcuts' } }), global: true },
  { id: 'view.fullscreen', label: 'Full screen', group: 'Workspace', keys: isMac ? ['Mod+Ctrl+F'] : ['F11'], run: () => window.veyra.window.toggleFullscreen(), global: true },
  { id: 'app.about', label: 'About Veyra', group: 'Help', run: () => useEditor.setState({ dialog: { kind: 'about' } }) },
  { id: 'app.checkUpdates', label: 'Check for updates…', group: 'Help', run: () => {
      useEditor.setState({ dialog: { kind: 'settings', tab: 'updates' } });
      void window.veyra.updater.check().catch(() => {}); // the Updates tab shows the result or the error
    } },
  // Photo projects
  { id: 'layer.addImage', label: 'Add image layer…', group: 'Layer', keys: ['Mod+I'], run: () => void P.addImageLayers(), mode: 'photo', global: true },
  { id: 'layer.addText', label: 'Add text layer', group: 'Layer', run: P.addTextLayer, mode: 'photo' },
  { id: 'layer.addFill', label: 'Add color fill layer', group: 'Layer', run: () => P.addFillLayer(), mode: 'photo' },
  { id: 'layer.addAdjust', label: 'Add adjustment layer', group: 'Layer', run: P.addAdjustmentLayer, mode: 'photo' },
  { id: 'layer.duplicate', label: 'Duplicate layer', group: 'Layer', run: P.duplicateSelectedLayer, enabled: hasLayer, mode: 'photo' },
  { id: 'layer.delete', label: 'Delete layer', group: 'Layer', run: P.deleteSelectedLayer, enabled: hasLayer, mode: 'photo' },
  { id: 'layer.clearOrDelete', label: 'Delete selected pixels or layer', group: 'Layer', keys: ['Delete', 'Backspace'], run: () => clearOrDeleteLayer(P.deleteSelectedLayer), enabled: hasLayer, mode: 'photo' },
  { id: 'layer.up', label: 'Move layer up', group: 'Layer', keys: ['Mod+]'], run: () => P.moveSelectedLayer(1), enabled: hasLayer, mode: 'photo' },
  { id: 'layer.down', label: 'Move layer down', group: 'Layer', keys: ['Mod+['], run: () => P.moveSelectedLayer(-1), enabled: hasLayer, mode: 'photo' },
  { id: 'layer.toggle', label: 'Show or hide layer', group: 'Layer', keys: ['Mod+Shift+H'], run: () => {
      const l = P.selectedLayer();
      if (l) P.setLayerVisible(l.track.id, l.track.muted);
    }, enabled: hasLayer, mode: 'photo' },
  { id: 'layer.selectUp', label: 'Select layer above', group: 'Layer', keys: ['Alt+]'], run: () => P.selectNeighbour(1), enabled: hasLayers, mode: 'photo' },
  { id: 'layer.selectDown', label: 'Select layer below', group: 'Layer', keys: ['Alt+['], run: () => P.selectNeighbour(-1), enabled: hasLayers, mode: 'photo' },
  { id: 'image.canvas', label: 'Canvas size and background…', group: 'Image', keys: ['Mod+Alt+C'], run: () => useEditor.setState({ dialog: { kind: 'canvas' } }), mode: 'photo', global: true },
  { id: 'image.export', label: 'Export image…', group: 'Image', keys: ['Mod+Shift+E', 'Mod+M'], run: () => useEditor.setState({ dialog: { kind: 'exportImage' } }), mode: 'photo', global: true },
  ...PHOTO_COMMANDS,
];

function goMark(which: 'in' | 'out') {
  if (editor().activeViewer === 'program') {
    const s = store.state.activeSequenceId ? store.state.sequences[store.state.activeSequenceId] : null;
    const t = which === 'in' ? s?.inPoint : s?.outPoint;
    if (t != null) program.seek(which === 'out' ? t - program.frameDur() : t);
  } else {
    const m = editor().source.mediaId ? store.state.media[editor().source.mediaId!] : null;
    const t = which === 'in' ? m?.inPoint : m?.outPoint;
    if (t != null) source.seek(which === 'out' ? t - source.frameDur() : t);
  }
}

function playInOut() {
  const s = store.state.activeSequenceId ? store.state.sequences[store.state.activeSequenceId] : null;
  if (!s || s.inPoint == null) return;
  useEditor.setState({ activeViewer: 'program' });
  program.seek(s.inPoint);
  void program.play(1);
}

export const COMMAND_MAP = new Map(COMMANDS.map((c) => [c.id, c]));

const PRESET_OVERRIDES: Record<Settings['keymapPreset'], Record<string, string[]>> = {
  veyra: {},
  premiere: { 'edit.split': ['Mod+K'], 'tool.select': ['V'], 'edit.enable': ['Shift+E'] },
  resolve: { 'edit.split': ['Mod+B', 'Mod+\\'], 'tool.select': ['A'], 'tool.trackForward': [], 'tool.razor': ['B'], 'tool.ripple': ['T'], 'tool.roll': [], 'edit.enable': ['D'], 'mark.matchFrame': ['F'], 'edit.insert': ['F9'], 'edit.overwrite': ['F10'] },
  fcp: { 'edit.split': ['Mod+B'], 'tool.select': ['A'], 'tool.trackForward': [], 'tool.razor': ['B'], 'tool.ripple': [], 'edit.enable': ['V'], 'mark.matchFrame': ['Shift+F'], 'edit.insert': ['W'], 'edit.overwrite': ['D'], 'edit.append': ['E'], 'edit.rippleStart': [], 'edit.rippleEnd': [], 'tl.snap': ['N'], 'tool.roll': [] },
};

/** Effective keys for each command: defaults ← preset ← user customizations. */
export function keymap(mode: Mode = currentMode()): Map<string, string> {
  const s = settings();
  const preset = PRESET_OVERRIDES[s.keymapPreset] ?? {};
  const out = new Map<string, string>();
  for (const c of COMMANDS) {
    if (!inMode(c, mode)) continue;
    const keys = s.customKeys[c.id] ?? preset[c.id] ?? c.keys ?? [];
    for (const k of keys) if (!out.has(k)) out.set(k, c.id);
  }
  return out;
}

export function keysFor(id: string): string[] {
  const c = COMMAND_MAP.get(id);
  const out: string[] = [];
  for (const [k, cid] of keymap(c?.mode ?? (c && PHOTO_SHARED.has(id) ? currentMode() : 'video'))) if (cid === id) out.push(k);
  return out;
}

export function setCustomKeys(id: string, keys: string[]) {
  setSettings({ customKeys: { ...settings().customKeys, [id]: keys } });
}

/** Normalize a keyboard event into the "Mod+Shift+K" form used above. */
export function eventKey(e: KeyboardEvent): string | null {
  const k = e.key;
  if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Dead', 'Unidentified'].includes(k)) return null;
  let key: string;
  if (e.code === 'Space') key = 'Space';
  else if (k.length === 1) {
    // Use the unshifted character for punctuation so Shift+= stays "Shift+=".
    if (e.code.startsWith('Digit')) key = e.code.slice(5);
    else if (e.code.startsWith('Key')) key = e.code.slice(3);
    else key = k === ' ' ? 'Space' : k.toUpperCase();
  } else key = k;
  const parts: string[] = [];
  const mod = isMac ? e.metaKey : e.ctrlKey;
  if (mod) parts.push('Mod');
  if (isMac && e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  // For punctuation the produced character already reflects Shift ("+" vs "=").
  const punct = k.length === 1 && k !== ' ' && !e.code.startsWith('Key') && !e.code.startsWith('Digit');
  if (e.shiftKey && !punct) parts.push('Shift');
  parts.push(key);
  return parts.join('+');
}

/** Human-readable shortcut label for the current platform. */
export function keyLabel(k: string): string {
  const map: Record<string, string> = isMac
    ? { Mod: '⌘', Shift: '⇧', Alt: '⌥', Ctrl: '⌃', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Backspace: '⌫', Delete: '⌦', Escape: 'Esc', Space: 'Space' }
    : { Mod: 'Ctrl', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Escape: 'Esc', Space: 'Space', Backspace: 'Backspace' };
  return k
    .split('+')
    .map((p) => map[p] ?? p)
    .join(isMac ? '' : '+');
}

function isTyping(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === 'TEXTAREA') return true;
  if (el.tagName === 'INPUT') {
    const type = (el as HTMLInputElement).type;
    return !['checkbox', 'radio', 'range', 'button', 'color'].includes(type);
  }
  return false;
}

export function runCommand(id: string): boolean {
  const c = COMMAND_MAP.get(id);
  if (!c || !inMode(c)) return false;
  if (c.enabled && !c.enabled()) return false;
  c.run();
  return true;
}

let cachedMap: Map<string, string> | null = null;
let cachedFor: unknown = null;
export function installShortcuts() {
  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented) return;
    const combo = eventKey(e);
    if (!combo) return;
    const s = settings();
    const tag = `${s.keymapPreset}:${currentMode()}`;
    if (cachedFor !== s.customKeys || !cachedMap || (cachedMap as unknown as { p?: string }).p !== tag) {
      cachedMap = keymap();
      (cachedMap as unknown as { p?: string }).p = tag;
      cachedFor = s.customKeys;
    }
    const id = cachedMap.get(combo);
    if (!id) return;
    const c = COMMAND_MAP.get(id)!;
    const typing = isTyping(e.target);
    if (typing && !(c.global && combo.includes('Mod+'))) return;
    if (document.querySelector('.modal-backdrop') && !c.global) return;
    if (e.repeat && !c.repeat) {
      e.preventDefault();
      return;
    }
    e.preventDefault();
    runCommand(id);
  };
  window.addEventListener('keydown', onKey);
  window.veyra.app.onMenuCommand((cmd) => runCommand(cmd));
  return () => window.removeEventListener('keydown', onKey);
}

/** Menu structure (custom title-bar menus on Windows/Linux, native menu on macOS). */
export type Menu = { label: string; items: (string | '-')[] };
export const PHOTO_MENUS: Menu[] = [
  { label: 'File', items: ['file.new', 'file.open', 'file.projects', 'file.close', '-', 'file.save', 'file.saveAs', 'file.history', '-', 'photo.back', '-', 'image.export', 'file.share', '-', 'file.reveal', 'app.settings'] },
  { label: 'Edit', items: ['edit.undo', 'edit.redo', '-', 'pedit.cut', 'pedit.copy', 'pedit.copyMerged', 'pedit.paste', '-', 'pedit.fillFg', 'pedit.fillBg', 'pedit.clear', 'pedit.remove'] },
  { label: 'Image', items: ['image.canvas', 'image.size', 'image.upscale', '-', 'image.cropSel', 'image.trim', '-', 'image.rotateCw', 'image.rotateCcw', 'image.rotate180', 'image.flipH', 'image.flipV', '-', 'image.export'] },
  { label: 'Layer', items: ['layer.newPixel', 'layer.addImage', 'layer.addText', 'layer.addFill', 'layer.addAdjust', '-', 'layer.viaCopy', 'layer.viaCut', 'layer.duplicate', 'layer.delete', '-', 'mask.add', 'mask.addHide', 'mask.toggle', 'mask.invert', 'mask.apply', 'mask.delete', 'paint.target', 'layer.removeBg', '-', 'layer.rasterize', 'layer.mergeDown', 'layer.flatten', '-', 'layer.toggle', 'layer.up', 'layer.down', 'layer.selectUp', 'layer.selectDown'] },
  { label: 'Select', items: ['select.all', 'select.none', 'select.reselect', 'select.invert', '-', 'select.subject', 'ptool.object', 'select.layer', '-', 'select.expand', 'select.contract', 'select.feather', 'select.border'] },
  { label: 'Filter', items: ['filter.lensBlur', 'filter.restore'] },
  { label: 'View', items: ['pws.edit', 'pws.develop', '-', 'pview.taskBar', '-', 'pview.zoomIn', 'pview.zoomOut', 'pview.fit', 'pview.actual', '-', 'view.palette', 'view.fullscreen'] },
  { label: 'Help', items: ['view.shortcuts', 'app.checkUpdates', 'app.about'] },
];
export const menusFor = (mode: Mode = currentMode()): Menu[] => (mode === 'photo' ? PHOTO_MENUS : MENUS);
export const MENUS: Menu[] = [
  { label: 'File', items: ['file.new', 'file.open', 'file.projects', 'file.close', '-', 'file.save', 'file.saveAs', 'file.history', '-', 'file.import', 'file.importFolder', 'file.relink', '-', 'file.export', 'file.share', '-', 'file.reveal', 'app.settings'] },
  { label: 'Edit', items: ['edit.undo', 'edit.redo', '-', 'edit.cut', 'edit.copy', 'edit.paste', 'edit.pasteInsert', 'edit.delete', 'edit.rippleDelete', '-', 'edit.selectAll', 'edit.deselect', '-', 'edit.split', 'edit.splitAll', 'edit.rippleStart', 'edit.rippleEnd', 'edit.link', 'edit.enable'] },
  { label: 'Clip', items: ['edit.insert', 'edit.overwrite', 'edit.append', '-', 'edit.lift', 'edit.extract', '-', 'edit.transition', '-', 'edit.title', 'edit.colorMatte', 'edit.adjustment', '-', 'media.transcribe', 'clip.detectScenes', 'clip.removePauses', 'audio.duck', 'clip.reframe', '-', 'clip.frameToPhoto', 'clip.imageToPhoto', '-', 'mark.matchFrame'] },
  { label: 'Sequence', items: ['seq.new', 'seq.settings', 'seq.reframe', '-', 'seq.addVideo', 'seq.addAudio', '-', 'seq.captions', 'seq.exportCaptions', '-', 'mark.in', 'mark.out', 'mark.clip', 'mark.clear', 'mark.marker', '-', 'tl.snap', 'tl.linked', 'tl.zoomIn', 'tl.zoomOut', 'tl.zoomFit'] },
  { label: 'Playback', items: ['play.toggle', 'play.forward', 'play.reverse', 'play.stop', '-', 'play.prevFrame', 'play.nextFrame', 'play.prevEdit', 'play.nextEdit', 'play.start', 'play.end', '-', 'play.loop', 'play.inOut'] },
  { label: 'View', items: ['layout.edit', 'layout.composite', 'layout.color', 'layout.audio', 'layout.deliver', '-', 'view.scopes', 'view.palette', 'view.fullscreen'] },
  { label: 'Help', items: ['view.shortcuts', 'app.checkUpdates', 'app.about'] },
];

/** Electron accelerator syntax for the native macOS menu. */
function accel(k: string): string | undefined {
  if (!k.includes('Mod+')) return undefined; // single keys stay with the in-app handler
  return k.replace('Mod', 'CmdOrCtrl').replace('ArrowLeft', 'Left').replace('ArrowRight', 'Right').replace('ArrowUp', 'Up').replace('ArrowDown', 'Down');
}

export function nativeMenuSpec(): MenuItemSpec[] {
  return menusFor().map((m) => ({
    label: m.label,
    type: 'submenu' as const,
    submenu: m.items.map((id) => {
      if (id === '-') return { type: 'separator' as const };
      const c = COMMAND_MAP.get(id)!;
      return { label: c.label, command: c.id, accelerator: accel(keysFor(c.id)[0] ?? ''), type: c.checked ? ('checkbox' as const) : ('normal' as const), checked: c.checked?.(), enabled: c.enabled ? c.enabled() : true };
    }),
  }));
}
