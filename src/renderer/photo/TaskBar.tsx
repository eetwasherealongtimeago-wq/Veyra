/**
 * The task bar under the photo canvas: the likely next steps for what's selected. With no
 * selection it offers the AI selection tools; with one, what to do with the selected pixels.
 */
import { useState } from 'react';
import { canvas, layerOfClip } from '@core/photo';
import { useProject } from '../state/project';
import { toast, useEditor } from '../state/editor';
import { keysFor } from '../services/commands';
import { IconButton, cx } from '../ui/controls';
import { Icon } from '../ui/Icon';
import * as selection from './selection';
import * as ops from './ops';
import { removeBackground, removeSelection, selectSubject } from './ai';
import { setOptions, setTool, usePhoto } from './state';

function Task({ icon, label, tip, onClick, disabled, primary }: { icon: string; label: string; tip?: string; onClick: () => void; disabled?: boolean; primary?: boolean }) {
  return (
    <button type="button" className={cx('ptask-btn', primary && 'primary')} disabled={disabled} data-tip={tip} onClick={onClick}>
      <Icon name={icon} size={14} />
      <span>{label}</span>
    </button>
  );
}

export function TaskBar({ hidden }: { hidden: boolean }) {
  const shown = usePhoto((s) => s.options.taskBar);
  usePhoto((s) => s.selectionVersion);
  const hint = usePhoto((s) => s.aiHint);
  const selId = useEditor((s) => s.selection[0]);
  const layer = useProject((p) => {
    const seq = canvas(p);
    const l = seq && selId ? layerOfClip(seq, selId) : null;
    return l?.clip ? { type: l.clip.type, mask: !!l.clip.video?.mask, locked: l.track.locked } : null;
  });
  const [busy, setBusy] = useState<string | null>(null);
  if (!shown || hidden) return null;
  const run = (label: string, f: () => Promise<unknown>) => () => {
    setBusy(label);
    void f()
      .catch((e) => toast((e as Error).message, 'error'))
      .finally(() => setBusy(null));
  };
  const has = selection.has();
  const pixelsOk = !!layer && layer.type !== 'adjustment' && !layer.locked;
  return (
    <div className="ptask" role="toolbar" aria-label="Next steps">
      {busy || hint ? (
        <span className="ptask-busy">
          <span className="ptask-dot" />
          {busy ?? hint}
        </span>
      ) : has ? (
        <>
          <Task icon="removeTool" label="Remove" tip="Fill the selection from its surroundings" primary onClick={run('Removing', removeSelection)} />
          <Task icon="mask" label="Mask" tip="Add a layer mask that shows only the selection" disabled={!pixelsOk || layer?.mask} onClick={() => ops.addMask('selection')} />
          <Task icon="copy" label="New layer" tip={`Copy the selected pixels to a new layer\u0000${keysFor('layer.viaCopy')[0] ?? ''}`} disabled={!layer} onClick={run('Copying', () => ops.layerVia(false))} />
          <Task icon="swap" label="Invert" tip={`Invert selection\u0000${keysFor('select.invert')[0] ?? ''}`} onClick={selection.invert} />
          <Task icon="close" label="Deselect" tip={`Deselect\u0000${keysFor('select.none')[0] ?? ''}`} onClick={selection.deselect} />
        </>
      ) : (
        <>
          <Task icon="sparkle" label="Select subject" tip="Select the main subject of the picture" primary onClick={run('Finding the subject', () => selectSubject())} />
          <Task icon="objectSel" label="Object select" tip="Click an object, or drag a box around it" onClick={() => setTool('object')} />
          <Task icon="mask" label="Remove background" tip="Hide the layer’s background with a mask" disabled={!pixelsOk} onClick={run('Removing the background', removeBackground)} />
          <Task icon="removeTool" label="Remove" tip="Paint over anything to remove it" onClick={() => setTool('remove')} />
        </>
      )}
      <span className="ptask-sep" />
      <IconButton icon="close" size={12} tip="Hide this bar. View, Task bar shows it again" onClick={() => setOptions({ taskBar: false })} />
    </div>
  );
}
