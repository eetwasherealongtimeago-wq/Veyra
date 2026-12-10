/** Title rendering with Canvas 2D (works in workers via OffscreenCanvas). */
import { isVisibleColor } from '@core/color';
import type { TextStyle } from '@core/model';
import { FLICKS, type Time } from '@core/time';

export interface TextRender {
  canvas: OffscreenCanvas;
  width: number;
  height: number;
  opacity: number;
  dy: number;
  scale: number;
}

const measureCanvas = new OffscreenCanvas(8, 8);

function fontString(s: TextStyle, px: number) {
  const family = /[,"']/.test(s.font) ? s.font : `"${s.font}", "IBM Plex Sans", system-ui, sans-serif`;
  return `${s.italic ? 'italic ' : ''}${s.weight} ${px}px ${family}`;
}

function ease(x: number) {
  return 1 - Math.pow(1 - Math.min(1, Math.max(0, x)), 3);
}

export interface TextLayout {
  /** Layer size in pixels at the given scale, including the margin for outline, shadow and background. */
  width: number;
  height: number;
  /** Animation state at the given time. */
  opacity: number;
  dy: number;
  scale: number;
  px: number;
  lines: string[];
  widths: number[];
  textW: number;
  lineH: number;
  margin: number;
  pad: number;
  stroke: number;
  visibleChars: number;
  hasBackground: boolean;
}

/** Measure a title at `scale` (preview scale) for local time `lt` within a clip of `duration`. */
export function layoutText(style: TextStyle, scale: number, lt: Time, duration: Time): TextLayout {
  const px = Math.max(1, style.size * scale);
  const ctx = measureCanvas.getContext('2d')!;
  ctx.font = fontString(style, px);
  (ctx as unknown as { letterSpacing: string }).letterSpacing = `${style.tracking * scale}px`;
  const lines = (style.text || ' ').split('\n');
  const lineH = px * style.lineHeight;
  // animation
  const animDur = Math.max(1, style.animDuration);
  const pin = Math.min(1, lt / animDur);
  const pout = Math.min(1, Math.max(0, (duration - lt) / animDur));
  let opacity = 1;
  let dy = 0;
  let sc = 1;
  let visibleChars = Infinity;
  switch (style.animIn) {
    case 'fade':
      opacity *= ease(pin);
      break;
    case 'rise':
      opacity *= ease(pin);
      dy += (1 - ease(pin)) * px * 0.6;
      break;
    case 'pop': {
      const k = Math.min(1, pin);
      sc *= k < 1 ? 0.6 + 0.4 * (1 + 1.70158 * Math.pow(k - 1, 3) + 1.70158 * Math.pow(k - 1, 2)) : 1;
      opacity *= Math.min(1, pin * 3);
      break;
    }
    case 'typewriter': {
      const total = lines.join('\n').length;
      const typeDur = Math.max(animDur, (total / 25) * FLICKS);
      visibleChars = Math.floor((lt / typeDur) * total);
      break;
    }
  }
  switch (style.animOut) {
    case 'fade':
      opacity *= ease(pout);
      break;
    case 'fall':
      opacity *= ease(pout);
      dy += (1 - ease(pout)) * px * 0.6;
      break;
    case 'pop':
      sc *= 0.7 + 0.3 * ease(pout);
      opacity *= ease(pout);
      break;
  }
  const widths = lines.map((l) => ctx.measureText(l).width);
  const textW = Math.max(1, ...widths);
  const hasBackground = isVisibleColor(style.background);
  const pad = hasBackground ? style.backgroundPadding * scale : 0;
  const stroke = style.strokeWidth * scale;
  const shadowExtent = Math.abs(style.shadowBlur * scale) * 2 + Math.max(Math.abs(style.shadowX), Math.abs(style.shadowY)) * scale;
  const margin = Math.ceil(pad + stroke + shadowExtent + 2);
  const w = Math.ceil(textW + margin * 2);
  const h = Math.ceil(lineH * lines.length + margin * 2);
  return { width: w, height: h, opacity, dy, scale: sc, px, lines, widths, textW, lineH, margin, pad, stroke, visibleChars, hasBackground };
}

/** Render text at `scale` (preview scale) for local time `lt` within a clip of `duration`. */
export function renderText(style: TextStyle, scale: number, lt: Time, duration: Time): TextRender {
  const { width: w, height: h, opacity, dy, scale: sc, px, lines, widths, textW, lineH, margin, pad, stroke, visibleChars, hasBackground } = layoutText(style, scale, lt, duration);
  const canvas = new OffscreenCanvas(w, h);
  const c = canvas.getContext('2d')!;
  c.font = fontString(style, px);
  (c as unknown as { letterSpacing: string }).letterSpacing = `${style.tracking * scale}px`;
  c.textBaseline = 'middle';
  if (hasBackground) {
    c.fillStyle = style.background;
    const r = style.backgroundRadius * scale;
    const bx = margin - pad;
    const by = margin - pad;
    const bw = textW + pad * 2;
    const bh = lineH * lines.length + pad * 2;
    c.beginPath();
    c.roundRect(bx, by, bw, bh, r);
    c.fill();
  }
  if (style.shadowBlur > 0 || style.shadowX || style.shadowY) {
    c.shadowColor = style.shadowColor;
    c.shadowBlur = style.shadowBlur * scale;
    c.shadowOffsetX = style.shadowX * scale;
    c.shadowOffsetY = style.shadowY * scale;
  }
  let remaining = visibleChars;
  lines.forEach((line, i) => {
    const shown = remaining === Infinity ? line : line.slice(0, Math.max(0, remaining));
    remaining = remaining === Infinity ? Infinity : remaining - line.length - 1;
    const lw = widths[i];
    const x = style.align === 'left' ? margin : style.align === 'right' ? margin + textW - lw : margin + (textW - lw) / 2;
    const y = margin + lineH * (i + 0.5);
    if (stroke > 0) {
      c.lineJoin = 'round';
      c.lineWidth = stroke * 2;
      c.strokeStyle = style.strokeColor;
      c.strokeText(shown, x, y);
      c.shadowColor = 'transparent';
    }
    c.fillStyle = style.color;
    c.fillText(shown, x, y);
  });
  return { canvas, width: w, height: h, opacity, dy, scale: sc };
}
