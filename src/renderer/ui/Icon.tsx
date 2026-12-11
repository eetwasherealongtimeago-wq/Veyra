/**
 * Veyra icon set: 16×16 grid, 1.4px strokes, square caps. Drawn for this app so the
 * interface doesn't look like every other dashboard.
 */
import type { CSSProperties } from 'react';

const P: Record<string, string> = {
  play: 'M5 3.5v9l7.5-4.5z|F',
  pause: 'M5 3.5v9M11 3.5v9',
  stop: 'M4 4h8v8H4z|F',
  stepBack: 'M11.5 4L6.5 8l5 4zM4.5 4v8|F',
  stepFwd: 'M4.5 4l5 4-5 4zM11.5 4v8|F',
  trackFwd: 'M2.5 4l5 4-5 4zM8.5 4l5 4-5 4z|F',
  trackBack: 'M13.5 4l-5 4 5 4zM7.5 4l-5 4 5 4z|F',
  tracker: 'M4.5 4.5h7v7h-7zM8 1.5v3M8 11.5v3M1.5 8h3M11.5 8h3',
  toStart: 'M3.5 3.5v9M12.5 3.5L6 8l6.5 4.5z|F',
  toEnd: 'M12.5 3.5v9M3.5 3.5L10 8l-6.5 4.5z|F',
  markIn: 'M5 3h3M5 3v10M5 13h3',
  markOut: 'M11 3H8M11 3v10M11 13H8',
  loop: 'M3 7V6a2 2 0 012-2h7M10 2l2 2-2 2M13 9v1a2 2 0 01-2 2H4M6 14l-2-2 2-2',
  select: 'M4 2.5l8.5 5.2-3.6.9 2 3.9-1.6.8-2-3.9L4.5 12z|F',
  razor: 'M8 2v12M4.5 5.5l7 5M11.5 5.5l-7 5',
  ripple: 'M2.5 4v8M2.5 8h5M5.5 6l2 2-2 2M10 4h3.5v8H10',
  roll: 'M8 3v10M5 6L3 8l2 2M11 6l2 2-2 2',
  slip: 'M3 5h10v6H3zM6 8h4M5.5 6.5L4 8l1.5 1.5M10.5 6.5L12 8l-1.5 1.5',
  slide: 'M1.5 5h3v6h-3M14.5 5h-3v6h3M6 5h4v6H6z',
  hand: 'M5.5 8V4.5a1 1 0 012 0V7.5M7.5 7V3.5a1 1 0 012 0V7.5M9.5 7.5V4.5a1 1 0 012 0V9c0 3-1.5 4.5-4 4.5S4 12 3.2 10.3L2.5 8.6a.9.9 0 011.6-.8L5.5 10',
  zoom: 'M7 3a4 4 0 110 8 4 4 0 010-8zM10 10l3.5 3.5M5 7h4M7 5v4',
  zoomOut: 'M7 3a4 4 0 110 8 4 4 0 010-8zM10 10l3.5 3.5M5 7h4',
  magnet: 'M3.5 3.5v5a4.5 4.5 0 009 0v-5M3.5 3.5h3v5a1.5 1.5 0 003 0v-5h3M3.5 6h3M9.5 6h3',
  link: 'M6.5 9.5l3-3M7 4.5l1-1a2.5 2.5 0 013.5 3.5l-1 1M9 11.5l-1 1A2.5 2.5 0 014.5 9l1-1',
  unlink: 'M7 4.5l1-1a2.5 2.5 0 013.5 3.5l-1 1M9 11.5l-1 1A2.5 2.5 0 014.5 9l1-1M3 3l1.5 1.5M11.5 11.5L13 13',
  lock: 'M4.5 7.5h7v5h-7zM6 7.5V5.5a2 2 0 014 0v2',
  unlock: 'M4.5 7.5h7v5h-7zM6 7.5V5.5a2 2 0 013.8-.8',
  eye: 'M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8zM8 6.2a1.8 1.8 0 110 3.6 1.8 1.8 0 010-3.6z',
  eyeOff: 'M2.5 3l11 10M6.3 4c.5-.3 1.1-.5 1.7-.5 4 0 6.5 4.5 6.5 4.5s-.7 1.3-2 2.5M10 11.9c-.6.4-1.3.6-2 .6-4 0-6.5-4.5-6.5-4.5s.8-1.5 2.3-2.8',
  speaker: 'M2.5 6h2.5L8.5 3v10L5 10H2.5zM11 5.5a3.5 3.5 0 010 5M12.8 3.8a6 6 0 010 8.4',
  mute: 'M2.5 6h2.5L8.5 3v10L5 10H2.5zM11 6l3.5 4M14.5 6L11 10',
  plus: 'M8 3v10M3 8h10',
  minus: 'M3 8h10',
  close: 'M4 4l8 8M12 4l-8 8',
  check: 'M3 8.5l3.2 3L13 4.5',
  chevronDown: 'M4 6l4 4 4-4',
  chevronRight: 'M6 4l4 4-4 4',
  chevronLeft: 'M10 4L6 8l4 4',
  chevronUp: 'M4 10l4-4 4 4',
  more: 'M3.5 8h.01M8 8h.01M12.5 8h.01|W',
  trash: 'M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5',
  folder: 'M2 4.5h4.2l1.3 1.5H14v6.5H2z',
  folderOpen: 'M2 12.5V4.5h4.2l1.3 1.5h5v1.5M2 12.5l1.8-5h10.7l-1.8 5z',
  film: 'M2.5 3h11v10h-11zM5 3v10M11 3v10M2.5 6H5M2.5 10H5M11 6h2.5M11 10h2.5',
  wave: 'M1.5 8h1M4 6v4M6.5 3.5v9M9 5.5v5M11.5 7v2M14 8h.5',
  image: 'M2.5 3h11v10h-11zM2.5 10.5l3-3 3 3 2-2 3 3M10.5 5.5h.01|W',
  text: 'M3.5 4V3h9v1M8 3v10M6 13h4',
  palette: 'M8 2a6 6 0 100 12c.8 0 1.2-.6 1-1.3-.3-.9.3-1.7 1.2-1.7H12a2 2 0 002-2A6 6 0 008 2zM5 7h.01M7 4.8h.01M10 5h.01|W',
  sliders: 'M3 4h4M10 4h3M7 2.5v3M3 8h2M8 8h5M5 6.5v3M3 12h6M12 12h1M9 10.5v3',
  search: 'M7 3a4 4 0 110 8 4 4 0 010-8zM10 10l3.5 3.5',
  undo: 'M5 3L2.5 5.5 5 8M2.5 5.5H10a3.5 3.5 0 010 7H6',
  redo: 'M11 3l2.5 2.5L11 8M13.5 5.5H6a3.5 3.5 0 000 7h4',
  export: 'M8 10V2.5M5 5.5l3-3 3 3M3 9.5v4h10v-4',
  import: 'M8 2.5V10M5 7l3 3 3-3M3 9.5v4h10v-4',
  keyframe: 'M8 3l5 5-5 5-5-5z',
  keyframeFill: 'M8 3l5 5-5 5-5-5z|F',
  fullscreen: 'M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10',
  scope: 'M2.5 2.5v11h11M4.5 11l2.5-4 2 2.5 4-6',
  grid: 'M2.5 2.5h11v11h-11zM2.5 6.2h11M2.5 9.8h11M6.2 2.5v11M9.8 2.5v11',
  list: 'M5.5 4h8M5.5 8h8M5.5 12h8M2.5 4h.01M2.5 8h.01M2.5 12h.01|W',
  marker: 'M4 2.5h8v8L8 13.5 4 10.5z',
  history: 'M2.5 8a5.5 5.5 0 101.6-3.9M2.5 2.5V5h2.5M8 5v3.5l2.2 1.3',
  cloud: 'M4.5 12.5a3 3 0 01-.3-6 4 4 0 017.6-.8A3.2 3.2 0 0111.5 12.5z',
  share: 'M11 2.5a1.8 1.8 0 110 3.6 1.8 1.8 0 010-3.6zM5 6.2a1.8 1.8 0 110 3.6 1.8 1.8 0 010-3.6zM11 9.9a1.8 1.8 0 110 3.6 1.8 1.8 0 010-3.6zM6.6 7.1l2.8-1.4M6.6 8.9l2.8 1.4',
  user: 'M8 2.5a2.8 2.8 0 110 5.6 2.8 2.8 0 010-5.6zM3 13.5c.5-2.5 2.6-4 5-4s4.5 1.5 5 4',
  settings: 'M8 5.5a2.5 2.5 0 110 5 2.5 2.5 0 010-5zM8 1.8v1.7M8 12.5v1.7M1.8 8h1.7M12.5 8h1.7M3.6 3.6l1.2 1.2M11.2 11.2l1.2 1.2M3.6 12.4l1.2-1.2M11.2 4.8l1.2-1.2',
  info: 'M8 2a6 6 0 110 12A6 6 0 018 2zM8 7.2v4M8 4.8h.01|W',
  warn: 'M8 2.5l6 10.5H2zM8 6.5v3M8 11.3h.01|W',
  wand: 'M3 13l7.5-7.5M9.5 3.5v-1M12.5 6.5h1M11.5 4.5l.8-.8M7.5 4.5l-.8-.8M11.5 8.5l.8.8',
  transition: 'M2.5 3.5h6l5 9h-6zM2.5 12.5h4',
  layers: 'M8 2.5l5.5 3L8 8.5l-5.5-3zM2.5 8L8 11l5.5-3M2.5 10.5L8 13.5l5.5-3',
  crop: 'M4.5 1.5v10h10M1.5 4.5h10v10',
  split: 'M8 2v12M3 5h3v6H3M13 5h-3v6h3',
  dot: 'M8 6a2 2 0 110 4 2 2 0 010-4z|F',
  solo: 'M10.5 5.2C10 4.3 9.1 3.8 8 3.8c-1.5 0-2.6.8-2.6 2 0 2.9 5.4 1.6 5.4 4.4 0 1.2-1.2 2-2.8 2-1.3 0-2.3-.6-2.8-1.5',
  record: 'M8 3.5a4.5 4.5 0 110 9 4.5 4.5 0 010-9z|F',
  copy: 'M5.5 5.5h8v8h-8zM10.5 5.5v-3h-8v8h3',
  clock: 'M8 2a6 6 0 110 12A6 6 0 018 2zM8 4.8V8l2 1.5',
  drag: 'M6 4h.01M10 4h.01M6 8h.01M10 8h.01M6 12h.01M10 12h.01|W',
  adjust: 'M8 2a6 6 0 110 12A6 6 0 018 2zM8 2v12M8 2a6 6 0 000 12z|H',
  nest: 'M2.5 3.5h11v9h-11zM5 6h6v4H5z',
  freeze: 'M8 2v12M3 5l10 6M13 5L3 11',
  speed: 'M2.5 11a5.5 5.5 0 1111 0M8 11l3-4',
  audioIn: 'M2 8h2l2-4 2 8 2-6 1.5 2H14',
  // photo tools
  move: 'M8 1.5v13M1.5 8h13M6 3.5l2-2 2 2M6 12.5l2 2 2-2M3.5 6l-2 2 2 2M12.5 6l2 2-2 2',
  marquee: 'M2.5 2.5h3M7 2.5h2M10.5 2.5h3v3M13.5 7v2M13.5 10.5v3h-3M9 13.5H7M5.5 13.5h-3v-3M2.5 9V7M2.5 5.5v-3',
  ellipseSel: 'M8 2.5a5.5 5.5 0 013.9 1.6M13.5 8a5.5 5.5 0 01-1.6 3.9M8 13.5a5.5 5.5 0 01-3.9-1.6M2.5 8a5.5 5.5 0 011.6-3.9',
  lasso: 'M8 3c3.3 0 5.5 1.6 5.5 3.5S11.3 10 8 10 2.5 8.4 2.5 6.5 4.7 3 8 3zM4.5 9.3c-.6.8-.5 2 .5 2.4.9.4 1.2 1.3.5 2.3',
  polygonSel: 'M3 4.5l6-2 4.5 4-3 5H5.5L3 9zM5.5 11.5l-.8 2.5',
  eyedropper: 'M11 2.2a1.6 1.6 0 012.3 2.3L11.5 6.3 9.7 4.5zM10.3 5.7l-6 6-.8 2.1 2.1-.8 6-6',
  brush: 'M13.5 2.5L7.2 8.8M6.8 9.2c-1.5-.4-2.9.5-3 2-.1 1.2-.6 1.8-1.3 2.3 2.4.4 4.6-.2 5.1-2.1',
  eraser: 'M9.5 2.8l3.7 3.7-6.2 6.7H4.6L2.8 11.4zM5.8 6.6l3.6 3.6M7.5 13.2h6',
  stamp: 'M6 2.5h4v3.5l2.5 2v2h-9v-2L6 6zM3 12.5h10',
  heal: 'M3.6 9.2l5.6-5.6a2 2 0 012.8 0l.4.4a2 2 0 010 2.8l-5.6 5.6a2 2 0 01-2.8 0l-.4-.4a2 2 0 010-2.8zM6.5 6.5l3 3',
  bucket: 'M7 2.5l5 5-5 5-5-5zM2.5 7.5h9M13 9.5c.6 1 1 1.6 1 2.2a1 1 0 01-2 0c0-.6.4-1.2 1-2.2z',
  gradient: 'M2.5 2.5h11v11h-11zM4.5 2.5v11M6.2 2.5v11M8.4 2.5v11M11.2 2.5v11',
  swap: 'M4 6.5v-2h7M9 2.5l2 2-2 2M12 9.5v2H5M7 13.5l-2-2 2-2',
  mask: 'M2.5 3.5h11v9h-11zM8 5.5a2.5 2.5 0 110 5 2.5 2.5 0 010-5z',
  rotateCw: 'M12.5 5.5A5 5 0 103 8M12.5 2.5v3h-3',
  rotateCcw: 'M3.5 5.5A5 5 0 1113 8M3.5 2.5v3h3',
  flipH: 'M8 2v12M6 4.5L2.5 11.5H6zM10 4.5l3.5 7H10z',
  flipV: 'M2 8h12M4.5 6l7-3.5V6zM4.5 10l7 3.5V10z',
  merge: 'M3 2.5l5 4 5-4M8 6.5v7M5.5 11l2.5 2.5 2.5-2.5',
  develop: 'M2.5 4.5h3M8.5 4.5h5M2.5 8h7M12.5 8h1M2.5 11.5h1M6.5 11.5h7M5.5 3v3M9.5 6.5v3M3.5 10v3',
  objectSel: 'M2.5 5.5v-3h3M10.5 2.5h3v3M13.5 10.5v3h-3M5.5 13.5h-3v-3M8 5l.9 2.1L11 8l-2.1.9L8 11l-.9-2.1L5 8l2.1-.9z',
  removeTool: 'M2.5 13.5l3-3M5 8.5l2.5 2.5M8.5 3.5l4 4-4.5 4.5-4-4zM13 1.5v2.5M11.75 2.75h2.5',
  sparkle: 'M7 2.5l1.2 3.3L11.5 7 8.2 8.2 7 11.5 5.8 8.2 2.5 7l3.3-1.2zM12.5 10.5v3M11 12h3',
  upscale: 'M2.5 9.5v4h4M2.5 13.5l4.5-4.5M9.5 2.5h4v4M13.5 2.5L9 7',
  aperture: 'M8 2.5a5.5 5.5 0 100 11 5.5 5.5 0 100-11zM6 2.9l4.6 6.6M12.9 5.4L6.9 7M11.6 12.1L8.7 6M4.2 12L9.5 8.5M2.6 7l6 2.8',
};

export type IconName = keyof typeof P;

export function Icon({ name, size = 16, className, style, title }: { name: IconName | string; size?: number; className?: string; style?: CSSProperties; title?: string }) {
  const raw = P[name] ?? P.dot;
  const [d, flag] = raw.split('|');
  const fill = flag === 'F';
  const wide = flag === 'W';
  const half = flag === 'H';
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={className} style={style} aria-hidden={title ? undefined : true} role={title ? 'img' : undefined}>
      {title && <title>{title}</title>}
      {half ? (
        <>
          <path d={d.split('M8 2a6 6 0 000 12z')[0]} fill="none" stroke="currentColor" strokeWidth={1.4} />
          <path d="M8 2a6 6 0 000 12z" fill="currentColor" />
        </>
      ) : (
        <path d={d} fill={fill ? 'currentColor' : 'none'} stroke={fill ? 'none' : 'currentColor'} strokeWidth={wide ? 2.4 : 1.4} strokeLinecap={wide ? 'round' : 'square'} strokeLinejoin="miter" />
      )}
    </svg>
  );
}
