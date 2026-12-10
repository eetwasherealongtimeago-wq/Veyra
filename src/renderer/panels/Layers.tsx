/** Photo mode: the layer stack, top to bottom, with the canvas at the bottom. */
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { canvas, layers, TRANSPARENT, type Layer } from '@core/photo';
import { BLEND_MODES } from '@core/effects';
import type { BlendMode, MediaItem } from '@core/model';
import { actSeq, useProject } from '../state/project';
import { useEditor } from '../state/editor';
import { addAdjustmentLayer, addFillLayer, addImageLayers, addTextLayer, deleteSelectedLayer, duplicateSelectedLayer, moveLayerToIndex, moveSelectedLayer, renameLayerTo, setLayerLocked, setLayerVisible } from '../services/photo';
import { keysFor } from '../services/commands';
import { IconButton, NumberField, Select, cx, contextMenu, showMenu, type MenuItem } from '../ui/controls';
import { Icon } from '../ui/Icon';
import { thumbAt, onCacheUpdate } from './timeline/cache';

export const addLayerMenu = (): MenuItem[] => [
  { label: 'Image…', icon: 'image', keys: keysFor('layer.addImage')[0], run: () => void addImageLayers() },
  { label: 'Text', icon: 'text', keys: keysFor('layer.addText')[0], run: addTextLayer },
  { label: 'Color fill', icon: 'palette', run: () => addFillLayer() },
  { label: 'Adjustment layer', icon: 'adjust', run: addAdjustmentLayer },
];

export function LayersPanel() {
  const seq = useProject((p) => canvas(p));
  const selection = useEditor((s) => s.selection);
  const [dragOver, setDragOver] = useState<number | null>(null);
  const list = seq ? layers(seq) : [];
  const sel = list.find((l) => l.clip && selection.includes(l.clip.id)) ?? null;
  const v = sel?.clip?.video;
  const drop = (e: DragEvent, index: number) => {
    const trackId = e.dataTransfer.getData('application/x-veyra-layer');
    setDragOver(null);
    if (trackId) {
      e.preventDefault();
      const from = list.findIndex((l) => l.track.id === trackId);
      moveLayerToIndex(trackId, from >= 0 && from < index ? index - 1 : index);
    } else if (e.dataTransfer.files.length) {
      e.preventDefault();
      const paths = [...e.dataTransfer.files].map((f) => window.veyra.fs.pathForFile(f)).filter(Boolean);
      void addImageLayers(paths);
    }
  };
  return (
    <div className="panel layers" onPointerDown={() => useEditor.setState({ focus: 'other' })}>
      <div className="panel-head">
        <span className="panel-title">Layers</span>
        <span className="grow" />
        <IconButton icon="plus" tip="Add layer" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); showMenu(addLayerMenu(), r.left, r.bottom + 2, { minWidth: 200 }); }} />
      </div>
      <div className="layers-props">
        <Select<BlendMode>
          value={v?.blendMode ?? 'normal'}
          disabled={!v}
          title="Blend mode"
          options={BLEND_MODES.map((b) => ({ value: b.value as BlendMode, label: b.label }))}
          onChange={(m) => sel?.clip && actSeq('Blend mode', (s) => void (s.clips[sel.clip!.id].video!.blendMode = m))}
          className="grow"
        />
        <NumberField
          value={v?.opacity.value ?? 100}
          disabled={!v}
          min={0}
          max={100}
          unit=" %"
          title="Opacity"
          width={70}
          onChange={(o) => sel?.clip && actSeq('Layer opacity', (s) => void (s.clips[sel.clip!.id].video!.opacity.value = o), { gesture: `opacity-${sel.clip.id}` })}
        />
      </div>
      <div
        className="layers-list"
        onDragOver={(e) => {
          e.preventDefault();
          if (e.target === e.currentTarget) setDragOver(list.length);
        }}
        onDragLeave={(e) => e.target === e.currentTarget && setDragOver(null)}
        onDrop={(e) => drop(e, dragOver ?? list.length)}
      >
        {list.map((l, i) => (
          <LayerRow key={l.track.id} layer={l} selected={l === sel} dropBefore={dragOver === i} onDragOverRow={() => setDragOver(i)} onDrop={(e) => drop(e, i)} />
        ))}
        {list.length > 0 && dragOver === list.length && <div className="layer-drop-end" />}
        {list.length === 0 && (
          <div className="layers-empty">
            <p>No layers yet. Add an image, text, a color fill or an adjustment layer, or drop image files here.</p>
          </div>
        )}
        {seq && <CanvasRow width={seq.settings.width} height={seq.settings.height} background={seq.settings.background} />}
      </div>
      <div className="layers-foot">
        <IconButton icon="image" tip="Add image" keys={keysFor('layer.addImage')[0]} onClick={() => void addImageLayers()} />
        <IconButton icon="text" tip="Add text" keys={keysFor('layer.addText')[0]} onClick={addTextLayer} />
        <IconButton icon="palette" tip="Add color fill" onClick={() => addFillLayer()} />
        <IconButton icon="adjust" tip="Add adjustment layer" onClick={addAdjustmentLayer} />
        <span className="grow" />
        <IconButton icon="chevronUp" tip="Move layer up" keys={keysFor('layer.up')[0]} disabled={!sel} onClick={() => moveSelectedLayer(1)} />
        <IconButton icon="chevronDown" tip="Move layer down" keys={keysFor('layer.down')[0]} disabled={!sel} onClick={() => moveSelectedLayer(-1)} />
        <IconButton icon="copy" tip="Duplicate layer" keys={keysFor('layer.duplicate')[0]} disabled={!sel} onClick={duplicateSelectedLayer} />
        <IconButton icon="trash" tip="Delete layer" keys={keysFor('layer.delete')[0]} disabled={!sel} onClick={deleteSelectedLayer} />
      </div>
    </div>
  );
}

function LayerRow({ layer, selected, dropBefore, onDragOverRow, onDrop }: { layer: Layer; selected: boolean; dropBefore: boolean; onDragOverRow: () => void; onDrop: (e: DragEvent) => void }) {
  const { track, clip } = layer;
  const [editing, setEditing] = useState(false);
  const media = useProject((p) => (clip?.mediaId ? p.media[clip.mediaId] : undefined));
  const select = () => clip && useEditor.setState({ selection: [clip.id], selectedTransition: null });
  return (
    <div
      className={cx('layer-row', selected && 'on', track.muted && 'hidden-layer', dropBefore && 'drop-before')}
      draggable={!editing}
      onDragStart={(e) => {
        e.dataTransfer.setData('application/x-veyra-layer', track.id);
        e.dataTransfer.effectAllowed = 'move';
        select();
      }}
      onDragOver={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onDragOverRow();
      }}
      onDrop={(e) => {
        e.stopPropagation();
        onDrop(e);
      }}
      onClick={select}
      onDoubleClick={() => setEditing(true)}
      onContextMenu={(e) => {
        select();
        contextMenu(e, [
          { label: 'Rename', run: () => setEditing(true) },
          { label: 'Duplicate', keys: keysFor('layer.duplicate')[0], run: duplicateSelectedLayer },
          { label: track.muted ? 'Show' : 'Hide', run: () => setLayerVisible(track.id, track.muted) },
          { label: track.locked ? 'Unlock' : 'Lock', run: () => setLayerLocked(track.id, !track.locked) },
          { separator: true },
          { label: 'Delete', danger: true, run: deleteSelectedLayer },
        ]);
      }}
    >
      <button type="button" className="layer-eye" aria-label={track.muted ? 'Show layer' : 'Hide layer'} data-tip={track.muted ? 'Show layer' : 'Hide layer'} onClick={(e) => { e.stopPropagation(); setLayerVisible(track.id, track.muted); }}>
        <Icon name={track.muted ? 'eyeOff' : 'eye'} size={14} />
      </button>
      <LayerThumb clipType={clip?.type} color={clip?.color} media={media} />
      {editing ? (
        <input
          className="field layer-name-edit"
          defaultValue={track.name}
          autoFocus
          onFocus={(e) => e.currentTarget.select()}
          onClick={(e) => e.stopPropagation()}
          onBlur={(e) => {
            renameLayerTo(track.id, e.currentTarget.value);
            setEditing(false);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
            if (e.key === 'Escape') setEditing(false);
            e.stopPropagation();
          }}
        />
      ) : (
        <span className="layer-name">{track.name}</span>
      )}
      {clip?.video && clip.video.blendMode !== 'normal' && <span className="layer-tag">{BLEND_MODES.find((b) => b.value === clip.video!.blendMode)?.label}</span>}
      {clip?.video && clip.video.opacity.value < 100 && <span className="layer-tag tnum">{Math.round(clip.video.opacity.value)}%</span>}
      <button type="button" className={cx('layer-lock', track.locked && 'on')} aria-label={track.locked ? 'Unlock layer' : 'Lock layer'} data-tip={track.locked ? 'Unlock layer' : 'Lock layer'} onClick={(e) => { e.stopPropagation(); setLayerLocked(track.id, !track.locked); }}>
        <Icon name={track.locked ? 'lock' : 'unlock'} size={12} />
      </button>
    </div>
  );
}

function LayerThumb({ clipType, color, media }: { clipType?: string; color?: string; media?: MediaItem }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [, force] = useState(0);
  useEffect(() => (media ? onCacheUpdate(() => force((x) => x + 1)) : undefined), [media]);
  const bmp = media ? thumbAt(media, 0, 1) : null;
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const g = c.getContext('2d')!;
    g.clearRect(0, 0, c.width, c.height);
    if (bmp) {
      const s = Math.min(c.width / bmp.width, c.height / bmp.height);
      g.drawImage(bmp, (c.width - bmp.width * s) / 2, (c.height - bmp.height * s) / 2, bmp.width * s, bmp.height * s);
    }
  });
  if (clipType === 'color') return <span className="layer-thumb" style={{ background: color }} />;
  if (clipType === 'text') return <span className="layer-thumb icon"><Icon name="text" size={14} /></span>;
  if (clipType === 'adjustment') return <span className="layer-thumb icon"><Icon name="adjust" size={14} /></span>;
  return <canvas ref={ref} className="layer-thumb checker" width={56} height={40} />;
}

function CanvasRow({ width, height, background }: { width: number; height: number; background: string }) {
  return (
    <div className="layer-row canvas-row" onClick={() => useEditor.setState({ dialog: { kind: 'canvas' } })} data-tip="Canvas size and background">
      <span className="layer-eye" />
      <span className={cx('layer-thumb', background === TRANSPARENT && 'checker')} style={background === TRANSPARENT ? undefined : { background }} />
      <span className="layer-name">Canvas</span>
      <span className="layer-tag tnum">
        {width} × {height}
      </span>
    </div>
  );
}
