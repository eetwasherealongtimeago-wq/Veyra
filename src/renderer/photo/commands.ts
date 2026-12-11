/**
 * Photo mode commands (tools, selections, pixel and layer edits, image changes, view). Merged into
 * the command registry, so they get shortcuts, menus and the command palette like everything else.
 */
import type { Command } from '../services/commands';
import { canvas } from '@core/photo';
import { store } from '../state/project';
import { editor, useEditor } from '../state/editor';
import * as selection from './selection';
import * as ops from './ops';
import * as img from './image';
import * as clip from './clipboard';
import * as ai from './ai';
import { photoState, resetColors, setOptions, setTool, stepBrushSize, stepHardness, swapColors, usePhoto, type PhotoTool } from './state';
import { zoomActual, zoomFit, zoomStep } from './view';

const P = 'photo' as const;
const hasLayer = () => {
  const seq = canvas(store.state);
  const id = editor().selection[0];
  return !!seq && !!id && !!seq.clips[id];
};
const selClip = () => {
  const seq = canvas(store.state);
  const id = editor().selection[0];
  return seq && id ? seq.clips[id] : undefined;
};
const hasMask = () => !!selClip()?.video?.mask;
const hasSel = () => selection.has();
const fail = (e: unknown) => import('../state/editor').then((m) => m.toast((e as Error).message, 'error'));
const run = (f: () => Promise<unknown>) => () => void f().catch(fail);

/** Pressing a tool's key again switches to the other tool on the same key (M: rectangle, ellipse). */
function cycle(...tools: PhotoTool[]) {
  return () => {
    const cur = photoState().tool;
    const i = tools.indexOf(cur);
    setTool(i < 0 ? tools[0] : tools[(i + 1) % tools.length]);
  };
}
const toolIs = (...t: PhotoTool[]) => () => t.includes(photoState().tool);

export const PHOTO_COMMANDS: Command[] = [
  // Tools
  { id: 'ptool.move', label: 'Move tool', group: 'Tools', keys: ['V'], run: () => setTool('move'), checked: toolIs('move'), mode: P },
  { id: 'ptool.marquee', label: 'Rectangle and ellipse select', group: 'Tools', keys: ['M'], run: cycle('marquee', 'ellipse'), checked: toolIs('marquee', 'ellipse'), mode: P },
  { id: 'ptool.lasso', label: 'Lasso and polygon select', group: 'Tools', keys: ['L'], run: cycle('lasso', 'polygon'), checked: toolIs('lasso', 'polygon'), mode: P },
  { id: 'ptool.wand', label: 'Magic wand and object select', group: 'Tools', keys: ['W'], run: cycle('wand', 'object'), checked: toolIs('wand', 'object'), mode: P },
  { id: 'ptool.object', label: 'Object select', group: 'Tools', run: () => setTool('object'), checked: toolIs('object'), mode: P },
  { id: 'ptool.crop', label: 'Crop tool', group: 'Tools', keys: ['C'], run: () => setTool('crop'), checked: toolIs('crop'), mode: P },
  { id: 'ptool.eyedropper', label: 'Eyedropper', group: 'Tools', keys: ['I'], run: () => setTool('eyedropper'), checked: toolIs('eyedropper'), mode: P },
  { id: 'ptool.brush', label: 'Brush', group: 'Tools', keys: ['B'], run: () => setTool('brush'), checked: toolIs('brush'), mode: P },
  { id: 'ptool.eraser', label: 'Eraser', group: 'Tools', keys: ['E'], run: () => setTool('eraser'), checked: toolIs('eraser'), mode: P },
  { id: 'ptool.clone', label: 'Clone stamp', group: 'Tools', keys: ['S'], run: () => setTool('clone'), checked: toolIs('clone'), mode: P },
  { id: 'ptool.heal', label: 'Healing brush and remove tool', group: 'Tools', keys: ['J'], run: cycle('heal', 'remove'), checked: toolIs('heal', 'remove'), mode: P },
  { id: 'ptool.remove', label: 'Remove tool', group: 'Tools', run: () => setTool('remove'), checked: toolIs('remove'), mode: P },
  { id: 'ptool.gradient', label: 'Gradient and paint bucket', group: 'Tools', keys: ['G'], run: cycle('gradient', 'fill'), checked: toolIs('gradient', 'fill'), mode: P },
  { id: 'ptool.text', label: 'Text tool', group: 'Tools', keys: ['T'], run: () => setTool('text'), checked: toolIs('text'), mode: P },
  { id: 'ptool.hand', label: 'Hand tool', group: 'Tools', keys: ['H'], run: () => setTool('hand'), checked: toolIs('hand'), mode: P },
  { id: 'ptool.zoom', label: 'Zoom tool', group: 'Tools', keys: ['Z'], run: () => setTool('zoom'), checked: toolIs('zoom'), mode: P },
  { id: 'brush.smaller', label: 'Smaller brush', group: 'Tools', keys: ['['], run: () => stepBrushSize(-1), repeat: true, mode: P },
  { id: 'brush.larger', label: 'Larger brush', group: 'Tools', keys: [']'], run: () => stepBrushSize(1), repeat: true, mode: P },
  { id: 'brush.softer', label: 'Softer brush', group: 'Tools', keys: ['{'], run: () => stepHardness(-1), mode: P },
  { id: 'brush.harder', label: 'Harder brush', group: 'Tools', keys: ['}'], run: () => stepHardness(1), mode: P },
  { id: 'color.swap', label: 'Swap foreground and background colors', group: 'Tools', keys: ['X'], run: swapColors, mode: P },
  { id: 'color.reset', label: 'Default colors', group: 'Tools', keys: ['D'], run: resetColors, mode: P },
  { id: 'paint.target', label: 'Paint on layer or mask', group: 'Layer', keys: ['\\'], run: () => usePhoto.setState((s) => ({ target: s.target === 'mask' ? 'pixels' : 'mask' })), enabled: hasMask, checked: () => photoState().target === 'mask', mode: P },

  // Select
  { id: 'select.all', label: 'Select all', group: 'Select', keys: ['Mod+A'], run: selection.selectAll, mode: P },
  { id: 'select.none', label: 'Deselect', group: 'Select', keys: ['Mod+D'], run: selection.deselect, enabled: hasSel, mode: P },
  { id: 'select.reselect', label: 'Reselect', group: 'Select', keys: ['Mod+Shift+D'], run: selection.reselect, enabled: selection.canReselect, mode: P },
  { id: 'select.invert', label: 'Invert selection', group: 'Select', keys: ['Mod+Shift+I'], run: selection.invert, mode: P },
  { id: 'select.subject', label: 'Select subject', group: 'Select', run: run(() => ai.selectSubject()), mode: P },
  { id: 'select.layer', label: 'Select layer pixels', group: 'Select', run: run(async () => hasLayer() && ops.selectLayerPixels(editor().selection[0])), enabled: hasLayer, mode: P },
  { id: 'select.expand', label: 'Expand selection…', group: 'Select', run: () => useEditor.setState({ dialog: { kind: 'selectModify', op: 'expand' } }), enabled: hasSel, mode: P },
  { id: 'select.contract', label: 'Contract selection…', group: 'Select', run: () => useEditor.setState({ dialog: { kind: 'selectModify', op: 'contract' } }), enabled: hasSel, mode: P },
  { id: 'select.feather', label: 'Feather selection…', group: 'Select', keys: ['Shift+F6'], run: () => useEditor.setState({ dialog: { kind: 'selectModify', op: 'feather' } }), enabled: hasSel, mode: P },
  { id: 'select.border', label: 'Border selection…', group: 'Select', run: () => useEditor.setState({ dialog: { kind: 'selectModify', op: 'border' } }), enabled: hasSel, mode: P },

  // Edit
  { id: 'pedit.cut', label: 'Cut', group: 'Edit', keys: ['Mod+X'], run: run(() => clip.cut()), enabled: hasSel, mode: P },
  { id: 'pedit.copy', label: 'Copy', group: 'Edit', keys: ['Mod+C'], run: run(() => clip.copy(false)), enabled: hasLayer, mode: P },
  { id: 'pedit.copyMerged', label: 'Copy merged', group: 'Edit', keys: ['Mod+Shift+C'], run: run(() => clip.copy(true)), mode: P },
  { id: 'pedit.paste', label: 'Paste', group: 'Edit', keys: ['Mod+V'], run: run(() => clip.paste()), mode: P },
  { id: 'pedit.fillFg', label: 'Fill with foreground color', group: 'Edit', keys: ['Alt+Backspace', 'Alt+Delete'], run: () => ops.fill('fg'), enabled: hasLayer, mode: P },
  { id: 'pedit.fillBg', label: 'Fill with background color', group: 'Edit', keys: ['Mod+Backspace', 'Mod+Delete'], run: () => ops.fill('bg'), enabled: hasLayer, mode: P },
  { id: 'pedit.clear', label: 'Delete selected pixels', group: 'Edit', run: () => void ops.clearSelected(), enabled: () => hasSel() && hasLayer(), mode: P },
  { id: 'pedit.remove', label: 'Remove selected area', group: 'Edit', keys: ['Shift+Backspace', 'Shift+Delete'], run: run(() => ai.removeSelection()), enabled: hasSel, mode: P },

  // Layer
  { id: 'layer.newPixel', label: 'New layer', group: 'Layer', keys: ['Mod+Shift+N'], run: () => void import('../services/photo').then((m) => m.addPixelLayer()), mode: P },
  { id: 'layer.viaCopy', label: 'Layer via copy', group: 'Layer', keys: ['Mod+J'], run: run(() => ops.layerVia(false)), enabled: hasLayer, mode: P },
  { id: 'layer.viaCut', label: 'Layer via cut', group: 'Layer', keys: ['Mod+Shift+J'], run: run(() => ops.layerVia(true)), enabled: () => hasLayer() && hasSel(), mode: P },
  { id: 'layer.mergeDown', label: 'Merge down', group: 'Layer', keys: ['Mod+E'], run: run(() => ops.mergeDown()), enabled: hasLayer, mode: P },
  { id: 'layer.flatten', label: 'Flatten image', group: 'Layer', run: run(() => ops.flatten()), mode: P },
  { id: 'layer.rasterize', label: 'Rasterize layer', group: 'Layer', run: run(() => ops.rasterizeSelected()), enabled: () => !!selClip() && selClip()!.type !== 'raster' && selClip()!.type !== 'adjustment', mode: P },
  { id: 'mask.add', label: 'Add layer mask', group: 'Layer', run: () => ops.addMask(), enabled: () => hasLayer() && !hasMask(), mode: P },
  { id: 'mask.addHide', label: 'Add layer mask that hides all', group: 'Layer', run: () => ops.addMask(hasSel() ? 'hideSelection' : 'hide'), enabled: () => hasLayer() && !hasMask(), mode: P },
  { id: 'mask.delete', label: 'Delete layer mask', group: 'Layer', run: ops.deleteMask, enabled: hasMask, mode: P },
  { id: 'mask.apply', label: 'Apply layer mask', group: 'Layer', run: run(() => ops.applyMask()), enabled: hasMask, mode: P },
  { id: 'mask.toggle', label: 'Disable layer mask', group: 'Layer', run: () => ops.setMask({ enabled: !selClip()?.video?.mask?.enabled }, 'Disable layer mask'), enabled: hasMask, checked: () => hasMask() && !selClip()!.video!.mask!.enabled, mode: P },
  { id: 'mask.invert', label: 'Invert layer mask', group: 'Layer', run: ops.invertMaskPixels, enabled: hasMask, mode: P },
  { id: 'layer.removeBg', label: 'Remove background', group: 'Layer', run: run(() => ai.removeBackground()), enabled: () => hasLayer() && selClip()!.type !== 'adjustment', mode: P },

  // Image
  { id: 'image.size', label: 'Image size…', group: 'Image', keys: ['Mod+Alt+I'], run: () => useEditor.setState({ dialog: { kind: 'imageSize' } }), mode: P, global: true },
  { id: 'image.upscale', label: 'Upscale with AI…', group: 'Image', run: () => useEditor.setState({ dialog: { kind: 'aiUpscale' } }), mode: P },
  { id: 'image.cropSel', label: 'Crop to selection', group: 'Image', run: img.cropToSelection, enabled: hasSel, mode: P },
  { id: 'image.trim', label: 'Trim transparent edges', group: 'Image', run: run(() => img.trim()), mode: P },
  { id: 'image.rotateCw', label: 'Rotate 90° clockwise', group: 'Image', run: () => img.rotateCanvas(90), mode: P },
  { id: 'image.rotateCcw', label: 'Rotate 90° counterclockwise', group: 'Image', run: () => img.rotateCanvas(-90), mode: P },
  { id: 'image.rotate180', label: 'Rotate 180°', group: 'Image', run: () => img.rotateCanvas(180), mode: P },
  { id: 'image.flipH', label: 'Flip horizontal', group: 'Image', run: () => img.flipCanvas('h'), mode: P },
  { id: 'image.flipV', label: 'Flip vertical', group: 'Image', run: () => img.flipCanvas('v'), mode: P },

  // Filter
  { id: 'filter.lensBlur', label: 'Lens blur…', group: 'Filter', run: () => useEditor.setState({ dialog: { kind: 'lensBlur' } }), mode: P },
  { id: 'filter.restore', label: 'Clean up noise and compression', group: 'Filter', run: run(() => ai.restoreLayer()), enabled: () => hasLayer() && ['raster', 'media'].includes(selClip()!.type), mode: P },

  // View
  { id: 'pview.taskBar', label: 'Task bar', group: 'View', run: () => setOptions({ taskBar: !photoState().options.taskBar }), checked: () => photoState().options.taskBar, mode: P },
  { id: 'pview.zoomIn', label: 'Zoom in', group: 'View', keys: ['Mod+=', 'Mod++'], run: () => zoomStep(1), repeat: true, mode: P, global: true },
  { id: 'pview.zoomOut', label: 'Zoom out', group: 'View', keys: ['Mod+-'], run: () => zoomStep(-1), repeat: true, mode: P, global: true },
  { id: 'pview.fit', label: 'Fit on screen', group: 'View', keys: ['Mod+0'], run: zoomFit, mode: P, global: true },
  { id: 'pview.actual', label: 'Actual pixels', group: 'View', keys: ['Mod+1'], run: zoomActual, mode: P, global: true },
  { id: 'pws.edit', label: 'Edit workspace', group: 'View', keys: ['Alt+1'], run: () => usePhoto.setState({ workspace: 'edit' }), checked: () => photoState().workspace === 'edit', mode: P },
  { id: 'pws.develop', label: 'Develop workspace', group: 'View', keys: ['Alt+2'], run: () => usePhoto.setState({ workspace: 'develop' }), checked: () => photoState().workspace === 'develop', mode: P },
];

/** Delete and Backspace: delete the selected pixels when there's a selection, otherwise the layer. */
export function clearOrDeleteLayer(deleteLayer: () => void) {
  if (!ops.clearSelected()) deleteLayer();
}
