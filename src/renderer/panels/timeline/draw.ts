/** Canvas drawing for the timeline (base layer + overlay). */
import type { Clip, LabelColor, Project, Sequence } from '@core/model';
import { FLICKS, formatTimecode, rateToFloat, type Time } from '@core/time';
import { clipEnd, transitionRange } from '@core/timeline';
import { evalParam, gainToDb } from '@core/params';
import { DIVIDER_H, RULER_H, rowY, tickSpacing, timeToX, type Layout, type View } from './geometry';
import { peaksOf, thumbAt } from './cache';

export const LABELS: Record<LabelColor, string> = {
  none: '',
  red: '#b5484f',
  orange: '#b86b34',
  yellow: '#a88f36',
  green: '#4a8c57',
  teal: '#3a8582',
  blue: '#4a6ca6',
  violet: '#7359a6',
  pink: '#a65a86',
  gray: '#646464',
};
const TYPE: Record<string, string> = { video: '#3d6688', audio: '#357556', text: '#6f5896', color: '#565656', adjustment: '#7d6c35', nested: '#8a5a3a' };
const FONT = '500 11px "IBM Plex Sans Condensed", sans-serif';
const FONT_S = '10.5px "IBM Plex Sans Condensed", sans-serif';

export function clipColor(c: Clip, kind: 'video' | 'audio'): string {
  if (c.label !== 'none' && LABELS[c.label]) return LABELS[c.label];
  if (c.type === 'media') return kind === 'audio' ? TYPE.audio : TYPE.video;
  return TYPE[c.type] ?? TYPE.video;
}

function shade(hex: string, f: number): string {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const m = (x: number) => Math.round(f < 0 ? x * (1 + f) : x + (255 - x) * f);
  return `rgb(${m(r)},${m(g)},${m(b)})`;
}

export interface DrawState {
  project: Project;
  seq: Sequence;
  layout: Layout;
  view: View;
  selection: Set<string>;
  selectedTransition: string | null;
  offline: Set<string>;
  /** Clips drawn at an offset while being dragged (not yet committed). */
  ghost: { ids: Set<string>; delta: Time; trackMap: Record<string, string>; copy: boolean } | null;
  drop: { clips: { trackId: string; start: Time; duration: Time; name: string; kind: 'video' | 'audio' }[] } | null;
}

const hatches = new Map<string, CanvasPattern | string>();
function hatchPattern(ctx: CanvasRenderingContext2D, color: string): CanvasPattern | string {
  const cached = hatches.get(color);
  if (cached) return cached;
  const c = new OffscreenCanvas(8, 8);
  const g = c.getContext('2d')!;
  g.strokeStyle = color;
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(0, 8);
  g.lineTo(8, 0);
  g.stroke();
  const pat = ctx.createPattern(c, 'repeat') ?? color;
  hatches.set(color, pat);
  return pat;
}

export function drawBase(ctx: CanvasRenderingContext2D, s: DrawState) {
  const { seq, layout, view: v } = s;
  const W = v.width;
  const H = v.height;
  ctx.clearRect(0, 0, W, H);
  // lanes
  ctx.fillStyle = '#1b1b1b';
  ctx.fillRect(0, RULER_H, W, H - RULER_H);
  for (const r of layout.rows) {
    const y = rowY(v, r);
    if (y > H || y + r.h < RULER_H) continue;
    ctx.fillStyle = r.track.kind === 'video' ? '#1e1e1e' : '#1c1c1c';
    ctx.fillRect(0, y, W, r.h - 1);
    ctx.fillStyle = '#171717';
    ctx.fillRect(0, y + r.h - 1, W, 1);
    if (r.track.locked) {
      ctx.fillStyle = hatchPattern(ctx, 'rgba(255,255,255,0.05)');
      ctx.fillRect(0, y, W, r.h - 1);
    }
  }
  // video/audio divider
  const dy = RULER_H + layout.videoBottom - v.scrollY;
  ctx.fillStyle = '#121212';
  ctx.fillRect(0, dy, W, DIVIDER_H);

  // in/out range shading on tracks
  if (seq.inPoint != null || seq.outPoint != null) {
    const x0 = seq.inPoint != null ? timeToX(v, seq.inPoint) : 0;
    const x1 = seq.outPoint != null ? timeToX(v, seq.outPoint) : W;
    ctx.fillStyle = 'rgba(242,85,142,0.045)';
    ctx.fillRect(x0, RULER_H, x1 - x0, H - RULER_H);
  }

  // clips
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, RULER_H, W, H - RULER_H);
  ctx.clip();
  const fps = rateToFloat(seq.settings.frameRate);
  for (const c of Object.values(seq.clips)) {
    const row = layout.byId.get(c.trackId);
    if (!row) continue;
    const ghosted = s.ghost && s.ghost.ids.has(c.id);
    if (ghosted && !s.ghost!.copy) {
      drawClip(ctx, s, c, row.track.kind, rowY(v, row), row.h, fps, 0.28);
      continue;
    }
    drawClip(ctx, s, c, row.track.kind, rowY(v, row), row.h, fps, 1);
  }
  // transitions
  for (const tr of Object.values(seq.transitions)) {
    const row = layout.byId.get(tr.trackId);
    if (!row) continue;
    const { start, end } = transitionRange(tr);
    const x0 = timeToX(v, start);
    const x1 = timeToX(v, end);
    if (x1 < 0 || x0 > W) continue;
    const y = rowY(v, row);
    const top = y + Math.round(row.h * 0.45);
    const h = y + row.h - 2 - top;
    const sel = s.selectedTransition === tr.id;
    ctx.fillStyle = sel ? 'rgba(240,240,240,0.92)' : 'rgba(30,30,30,0.85)';
    ctx.fillRect(x0, top, x1 - x0, h);
    ctx.strokeStyle = sel ? '#141414' : 'rgba(255,255,255,0.55)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x0 + 0.5, top + h - 0.5);
    ctx.lineTo(x1 - 0.5, top + 0.5);
    ctx.stroke();
    if (!sel) {
      ctx.strokeStyle = 'rgba(255,255,255,0.25)';
      ctx.strokeRect(x0 + 0.5, top + 0.5, x1 - x0 - 1, h - 1);
    }
  }
  // ghost (drag preview)
  if (s.ghost) {
    for (const id of s.ghost.ids) {
      const c = seq.clips[id];
      if (!c) continue;
      const tId = s.ghost.trackMap[c.trackId] ?? c.trackId;
      const row = layout.byId.get(tId);
      if (!row) continue;
      const moved = { ...c, start: c.start + s.ghost.delta };
      drawClip(ctx, s, moved, row.track.kind, rowY(v, row), row.h, fps, 0.9, true);
    }
  }
  if (s.drop) {
    for (const d of s.drop.clips) {
      const row = layout.byId.get(d.trackId);
      if (!row) continue;
      const x0 = timeToX(v, d.start);
      const x1 = timeToX(v, d.start + d.duration);
      const y = rowY(v, row);
      ctx.fillStyle = d.kind === 'video' ? 'rgba(61,102,136,0.55)' : 'rgba(53,117,86,0.55)';
      ctx.fillRect(x0, y + 1, x1 - x0, row.h - 3);
      ctx.strokeStyle = '#f2f2f2';
      ctx.lineWidth = 1;
      ctx.strokeRect(x0 + 0.5, y + 1.5, x1 - x0 - 1, row.h - 4);
      ctx.fillStyle = '#fff';
      ctx.font = FONT;
      ctx.fillText(d.name, x0 + 5, y + 13, Math.max(0, x1 - x0 - 8));
    }
  }
  ctx.restore();

  drawRuler(ctx, s, fps);
}

function drawClip(ctx: CanvasRenderingContext2D, s: DrawState, c: Clip, kind: 'video' | 'audio', y: number, h: number, fps: number, alpha: number, ghost = false) {
  const v = s.view;
  const x0 = timeToX(v, c.start);
  const x1 = timeToX(v, clipEnd(c));
  if (x1 < -2 || x0 > v.width + 2) return;
  const cx0 = Math.max(-2, x0);
  const cx1 = Math.min(v.width + 2, x1);
  const w = cx1 - cx0;
  const top = y + 1;
  const ch = h - 3;
  const base = clipColor(c, kind);
  const m = c.mediaId ? s.project.media[c.mediaId] : undefined;
  const offline = !!(c.mediaId && (!m || s.offline.has(c.mediaId)));
  const selected = s.selection.has(c.id) && !ghost;
  ctx.globalAlpha = alpha * (c.enabled ? 1 : 0.45);
  ctx.fillStyle = offline ? '#5a2a2a' : shade(base, -0.28);
  ctx.fillRect(cx0, top, w, ch);
  const headH = ch >= 34 ? 15 : ch;
  ctx.fillStyle = offline ? '#7a3434' : base;
  ctx.fillRect(cx0, top, w, headH);

  ctx.save();
  ctx.beginPath();
  ctx.rect(cx0, top, w, ch);
  ctx.clip();
  // content: thumbnails / waveform
  const bodyTop = top + headH;
  const bodyH = ch - headH;
  if (!offline && m && bodyH >= 14 && w > 4) {
    if (kind === 'video' && m.kind !== 'audio') drawThumbs(ctx, s, c, m, x0, x1, bodyTop, bodyH);
    if (kind === 'audio' && m.audio) drawWave(ctx, s, c, m, x0, x1, bodyTop, bodyH, base);
  } else if (c.type === 'text' && bodyH >= 12) {
    ctx.fillStyle = 'rgba(255,255,255,0.6)';
    ctx.font = FONT_S;
    ctx.fillText((c.text?.text ?? '').split('\n')[0], Math.max(x0, 0) + 5, bodyTop + 12, Math.max(0, w - 10));
  } else if (c.type === 'color' && bodyH >= 6) {
    ctx.fillStyle = c.color ?? '#000';
    ctx.fillRect(cx0 + 2, bodyTop + 2, w - 4, bodyH - 4);
  }
  if (offline) {
    ctx.fillStyle = hatchPattern(ctx, 'rgba(255,120,120,0.18)');
    ctx.fillRect(cx0, top, w, ch);
  }
  // name + badges
  if (w > 18) {
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.font = FONT;
    let tx = Math.max(x0, 0) + 5;
    const badges: string[] = [];
    if (c.speed !== 1) badges.push(`${Math.round(c.speed * 100)}%`);
    if (c.freezeAt != null) badges.push('freeze');
    if (c.video?.effects.length || c.audio?.effects.length) badges.push('fx');
    if (offline) badges.push('offline');
    const label = (c.linkId ? '' : '') + c.name;
    const textY = top + Math.min(11, headH - 3);
    for (const b of badges) {
      const bw = ctx.measureText(b).width + 6;
      if (tx + bw > cx1 - 10) break;
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.fillRect(tx - 1, top + 2, bw, Math.min(11, headH - 4));
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.font = FONT_S;
      ctx.fillText(b, tx + 2, textY);
      tx += bw + 3;
    }
    ctx.font = FONT;
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.fillText(label, tx, textY, Math.max(0, cx1 - tx - 4));
  }
  // clip markers
  for (const mk of c.markers) {
    const mx = timeToX(v, c.start + mk.t);
    ctx.fillStyle = LABELS[mk.color] || '#3a8582';
    ctx.fillRect(mx - 1, top, 3, 5);
  }
  ctx.restore();
  ctx.globalAlpha = 1;
  if (selected) {
    ctx.strokeStyle = '#f2f2f2';
    ctx.lineWidth = 2;
    ctx.strokeRect(x0 + 1, top + 1, x1 - x0 - 2, ch - 2);
  } else {
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.lineWidth = 1;
    ctx.strokeRect(Math.round(x0) + 0.5, top + 0.5, Math.round(x1 - x0) - 1, ch - 1);
  }
  if (ghost) {
    ctx.strokeStyle = '#f2f2f2';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.strokeRect(x0 + 0.5, top + 0.5, x1 - x0 - 1, ch - 1);
    ctx.setLineDash([]);
  }
}

function drawThumbs(ctx: CanvasRenderingContext2D, s: DrawState, c: Clip, m: NonNullable<DrawState['project']['media'][string]>, x0: number, x1: number, top: number, h: number) {
  const v = s.view;
  const vw = m.video?.width ?? 16;
  const vh = m.video?.height ?? 9;
  const rotated = m.video?.rotation === 90 || m.video?.rotation === 270;
  const aspect = rotated ? vh / vw : vw / vh;
  const tw = Math.max(8, Math.round(h * aspect));
  const start = Math.max(x0, -tw);
  const end = Math.min(x1, v.width);
  // quantize thumbnail times to the visible spacing so scrolling reuses them
  const secPerThumb = tw / v.pxPerSec;
  const step = Math.max(1 / 30, niceStep(secPerThumb * Math.abs(c.speed)));
  const firstIdx = Math.floor((start - x0) / tw);
  for (let i = firstIdx, x = x0 + firstIdx * tw; x < end; i++, x += tw) {
    const tl = ((x - x0) / v.pxPerSec) * FLICKS;
    const srcSec = (c.freezeAt ?? c.in + tl * (c.speed < 0 ? 0 : 1) * Math.abs(c.speed) + (c.speed < 0 ? c.duration * Math.abs(c.speed) - tl * Math.abs(c.speed) : 0)) / FLICKS;
    const bmp = thumbAt(m, srcSec, step);
    if (bmp) {
      ctx.globalAlpha = 0.9 * ctx.globalAlpha;
      ctx.drawImage(bmp, x, top, tw, h);
      ctx.globalAlpha = Math.min(1, ctx.globalAlpha / 0.9);
    }
    if (i > 2000) break;
  }
}

function niceStep(sec: number): number {
  const steps = [1 / 30, 1 / 15, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  return steps.find((x) => x >= sec) ?? 600;
}

function drawWave(ctx: CanvasRenderingContext2D, s: DrawState, c: Clip, m: NonNullable<DrawState['project']['media'][string]>, x0: number, x1: number, top: number, h: number, base: string) {
  const pk = peaksOf(m, c.audio?.stream ?? 0);
  const v = s.view;
  const mid = top + h / 2;
  if (!pk) {
    ctx.fillStyle = 'rgba(255,255,255,0.1)';
    ctx.fillRect(Math.max(0, x0), mid, Math.min(v.width, x1) - Math.max(0, x0), 1);
    return;
  }
  const gainDb = c.audio?.gain.value ?? 0;
  const g = Math.pow(10, gainDb / 20);
  const duck = c.audio?.duck?.keys?.length ? c.audio.duck : null;
  const startX = Math.max(0, Math.floor(x0));
  const endX = Math.min(v.width, Math.ceil(x1));
  const bins = pk.data.length / 2;
  ctx.fillStyle = shade(base, 0.45);
  const speed = Math.abs(c.speed);
  for (let x = startX; x < endX; x++) {
    const tl0 = ((x - x0) / v.pxPerSec) * FLICKS;
    const tl1 = ((x + 1 - x0) / v.pxPerSec) * FLICKS;
    let s0: number;
    let s1: number;
    if (c.speed < 0) {
      const span = c.duration * speed;
      s0 = (c.in + span - tl1 * speed) / FLICKS;
      s1 = (c.in + span - tl0 * speed) / FLICKS;
    } else {
      s0 = (c.in + tl0 * speed) / FLICKS;
      s1 = (c.in + tl1 * speed) / FLICKS;
    }
    let b0 = Math.floor(s0 * pk.binsPerSec);
    let b1 = Math.max(b0 + 1, Math.ceil(s1 * pk.binsPerSec));
    b0 = Math.max(0, b0);
    b1 = Math.min(bins, b1);
    let lo = 0;
    let hi = 0;
    for (let b = b0; b < b1; b++) {
      const mn = pk.data[b * 2];
      const mx = pk.data[b * 2 + 1];
      if (mn < lo) lo = mn;
      if (mx > hi) hi = mx;
    }
    const gx = duck ? g * Math.pow(10, evalParam(duck, tl0, 0) / 20) : g;
    const a = Math.min(1, Math.max(Math.abs(lo), Math.abs(hi)) * gx);
    // log-ish scaling makes quiet dialogue visible without clipping loud parts
    const amp = a <= 0 ? 0 : Math.max(0, 1 + gainToDb(a) / 54);
    const hh = Math.max(0.5, amp * (h / 2 - 1));
    ctx.fillRect(x, mid - hh, 1, hh * 2);
  }
  // Ducking: the level as a line, 0 dB at the top and -40 dB at the bottom.
  if (duck && h > 12) {
    ctx.strokeStyle = 'rgba(255,255,255,0.75)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = startX; x <= endX; x += 2) {
      const db = evalParam(duck, ((x - x0) / v.pxPerSec) * FLICKS, 0);
      const y = Math.round(top + 2 + Math.min(1, -db / 40) * (h - 4)) + 0.5;
      if (x === startX) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
}

function drawRuler(ctx: CanvasRenderingContext2D, s: DrawState, fps: number) {
  const { seq, view: v } = s;
  const W = v.width;
  ctx.fillStyle = '#232323';
  ctx.fillRect(0, 0, W, RULER_H);
  ctx.fillStyle = '#121212';
  ctx.fillRect(0, RULER_H - 1, W, 1);
  // in/out
  if (seq.inPoint != null || seq.outPoint != null) {
    const x0 = seq.inPoint != null ? timeToX(v, seq.inPoint) : 0;
    const x1 = seq.outPoint != null ? timeToX(v, seq.outPoint) : W;
    ctx.fillStyle = 'rgba(242,85,142,0.28)';
    ctx.fillRect(x0, RULER_H - 9, x1 - x0, 8);
    ctx.fillStyle = '#f2558e';
    if (seq.inPoint != null) ctx.fillRect(x0, RULER_H - 11, 2, 10);
    if (seq.outPoint != null) ctx.fillRect(x1 - 2, RULER_H - 11, 2, 10);
  }
  const [major, minor] = tickSpacing(v.pxPerSec, fps);
  const t0 = Math.max(0, Math.floor(v.scrollSec / minor) * minor);
  const t1 = v.scrollSec + W / v.pxPerSec;
  ctx.fillStyle = '#5a5a5a';
  const n = Math.ceil((t1 - t0) / minor) + 1;
  for (let i = 0; i < n && i < 5000; i++) {
    const t = t0 + i * minor;
    const x = Math.round((t - v.scrollSec) * v.pxPerSec) + 0.5;
    const isMajor = Math.abs(t / major - Math.round(t / major)) < 1e-6;
    ctx.fillRect(x - 0.5, isMajor ? 12 : RULER_H - 6, 1, isMajor ? RULER_H - 13 : 5);
  }
  ctx.fillStyle = '#9a9a9a';
  ctx.font = FONT_S;
  const firstMajor = Math.max(0, Math.floor(v.scrollSec / major) * major);
  for (let t = firstMajor; t <= t1; t += major) {
    const x = (t - v.scrollSec) * v.pxPerSec;
    ctx.fillText(formatTimecode(Math.round(t * FLICKS), seq.settings.frameRate), x + 4, 10.5);
  }
  // sequence markers
  for (const m of seq.markers) {
    const x = timeToX(v, m.t);
    if (x < -10 || x > W + 10) continue;
    ctx.fillStyle = LABELS[m.color] || '#3a8582';
    ctx.beginPath();
    ctx.moveTo(x - 5, 13);
    ctx.lineTo(x + 5, 13);
    ctx.lineTo(x + 5, 20);
    ctx.lineTo(x, 24);
    ctx.lineTo(x - 5, 20);
    ctx.closePath();
    ctx.fill();
    if (m.duration > 0) ctx.fillRect(x, 20, timeToX(v, m.t + m.duration) - x, 3);
  }
}

export function drawOverlay(ctx: CanvasRenderingContext2D, v: View, playhead: Time, extra: { snapX?: number | null; marquee?: { x0: number; y0: number; x1: number; y1: number } | null; trimLabel?: { x: number; y: number; text: string } | null; razorX?: number | null; razorRow?: { y: number; h: number } | null }) {
  ctx.clearRect(0, 0, v.width, v.height);
  if (extra.marquee) {
    const m = extra.marquee;
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.strokeStyle = 'rgba(255,255,255,0.6)';
    ctx.lineWidth = 1;
    const x = Math.min(m.x0, m.x1);
    const y = Math.min(m.y0, m.y1);
    ctx.fillRect(x, y, Math.abs(m.x1 - m.x0), Math.abs(m.y1 - m.y0));
    ctx.strokeRect(x + 0.5, y + 0.5, Math.abs(m.x1 - m.x0), Math.abs(m.y1 - m.y0));
  }
  if (extra.snapX != null) {
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.fillRect(Math.round(extra.snapX), RULER_H, 1, v.height - RULER_H);
  }
  if (extra.razorX != null && extra.razorRow) {
    ctx.fillStyle = '#f2f2f2';
    ctx.fillRect(Math.round(extra.razorX), extra.razorRow.y, 1, extra.razorRow.h);
  }
  const x = Math.round(timeToX(v, playhead));
  if (x >= -8 && x <= v.width + 8) {
    ctx.fillStyle = '#f2558e';
    ctx.fillRect(x, RULER_H - 1, 1, v.height - RULER_H + 1);
    ctx.beginPath();
    ctx.moveTo(x - 5.5, 1);
    ctx.lineTo(x + 6.5, 1);
    ctx.lineTo(x + 6.5, RULER_H - 9);
    ctx.lineTo(x + 0.5, RULER_H - 2);
    ctx.lineTo(x - 5.5, RULER_H - 9);
    ctx.closePath();
    ctx.fill();
  }
  if (extra.trimLabel) {
    const { x: lx, y: ly, text } = extra.trimLabel;
    ctx.font = FONT;
    const w = ctx.measureText(text).width + 10;
    const bx = Math.min(v.width - w - 2, Math.max(2, lx - w / 2));
    ctx.fillStyle = 'rgba(20,20,20,0.92)';
    ctx.fillRect(bx, ly - 18, w, 16);
    ctx.fillStyle = '#f2f2f2';
    ctx.fillText(text, bx + 5, ly - 6.5);
  }
}
