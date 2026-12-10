/** Video scopes fed by the program viewer's render worker (computed on the GPU). */
import { useEffect, useRef, useState } from 'react';
import type { ScopeKind } from '@engine/protocol';
import { viewerEngine } from './Viewer';
import { useProject } from '../state/project';
import { Segmented, cx } from '../ui/controls';

const KINDS: { value: ScopeKind; label: string }[] = [
  { value: 'waveform', label: 'Waveform' },
  { value: 'parade', label: 'Parade' },
  { value: 'vectorscope', label: 'Vectorscope' },
  { value: 'histogram', label: 'Histogram' },
];

export function Scopes() {
  const [kind, setKind] = useState<ScopeKind>(() => (localStorage.getItem('scope') as ScopeKind) || 'waveform');
  const ref = useRef<HTMLCanvasElement>(null);
  const [has, setHas] = useState(false);
  const hasClips = useProject((p) => {
    const seq = p.activeSequenceId ? p.sequences[p.activeSequenceId] : null;
    return !!seq && Object.keys(seq.clips).length > 0;
  });
  useEffect(() => {
    localStorage.setItem('scope', kind);
    // Hide the previous kind's image until this kind's first result arrives.
    setHas(false);
    let off = false;
    let img: OffscreenCanvas | null = null;
    const attach = () => {
      const eng = viewerEngine('program');
      if (!eng) {
        if (!off) setTimeout(attach, 300);
        return;
      }
      eng.setScopes([kind]);
      eng.onScope = (k, w, h, data) => {
        if (k !== kind || !ref.current) return;
        setHas(true);
        if (!img || img.width !== w || img.height !== h) img = new OffscreenCanvas(w, h);
        const g = img.getContext('2d')!;
        // The renderer already returns rows top-first (scope value 1 at the top).
        const id = new ImageData(w, h);
        id.data.set(data);
        g.putImageData(id, 0, 0);
        draw(ref.current, img, kind);
      };
    };
    attach();
    return () => {
      off = true;
      const eng = viewerEngine('program');
      if (eng) {
        eng.setScopes([]);
        eng.onScope = null;
      }
    };
  }, [kind]);
  return (
    <div className="panel scopes">
      <div className="panel-head">
        <span className="panel-title">Scopes</span>
        <span className="grow" />
        <Segmented value={kind} onChange={setKind} options={KINDS} />
      </div>
      <div className={cx('scope-stage', kind === 'vectorscope' && 'square')}>
        <canvas ref={ref} style={{ visibility: has && hasClips ? 'visible' : 'hidden' }} />
        {!hasClips && <div className="viewer-empty">Scopes measure the program frame. Add clips to the timeline to see them.</div>}
      </div>
    </div>
  );
}

function draw(c: HTMLCanvasElement, img: OffscreenCanvas, kind: ScopeKind) {
  const dpr = window.devicePixelRatio || 1;
  const W = c.clientWidth;
  const H = c.clientHeight;
  if (c.width !== Math.round(W * dpr)) c.width = Math.round(W * dpr);
  if (c.height !== Math.round(H * dpr)) c.height = Math.round(H * dpr);
  const g = c.getContext('2d')!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = '#0e0e0e';
  g.fillRect(0, 0, W, H);
  const padL = kind === 'vectorscope' ? 0 : 28;
  const pad = 8;
  let x = padL + pad;
  let y = pad;
  let w = W - padL - pad * 2;
  let h = H - pad * 2;
  if (kind === 'vectorscope') {
    const s = Math.min(w, h);
    x = (W - s) / 2;
    y = (H - s) / 2;
    w = h = s;
  }
  g.imageSmoothingEnabled = true;
  g.globalCompositeOperation = 'lighter';
  g.drawImage(img, x, y, w, h);
  g.globalCompositeOperation = 'source-over';
  g.strokeStyle = 'rgba(255,255,255,0.12)';
  g.fillStyle = 'rgba(255,255,255,0.4)';
  g.font = '9.5px "IBM Plex Sans Condensed", sans-serif';
  g.lineWidth = 1;
  if (kind === 'waveform' || kind === 'parade') {
    for (const v of [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]) {
      const yy = Math.round(y + h - (v / 100) * h) + 0.5;
      g.globalAlpha = v % 50 === 0 ? 1 : 0.5;
      g.beginPath();
      g.moveTo(x, yy);
      g.lineTo(x + w, yy);
      g.stroke();
      if (v % 20 === 0 || v === 100) g.fillText(String(v), 4, yy + 3);
    }
    g.globalAlpha = 1;
    if (kind === 'parade')
      for (let i = 1; i < 3; i++) {
        const xx = Math.round(x + (w * i) / 3) + 0.5;
        g.beginPath();
        g.moveTo(xx, y);
        g.lineTo(xx, y + h);
        g.stroke();
      }
  } else if (kind === 'vectorscope') {
    const cx0 = x + w / 2;
    const cy0 = y + h / 2;
    const r = w / 2;
    g.beginPath();
    g.arc(cx0, cy0, r * 0.95, 0, Math.PI * 2);
    g.stroke();
    g.beginPath();
    g.moveTo(cx0 - r, cy0);
    g.lineTo(cx0 + r, cy0);
    g.moveTo(cx0, cy0 - r);
    g.lineTo(cx0, cy0 + r);
    g.stroke();
    // 75% colour targets (Rec.709) and the skin tone line
    const targets: [string, number, number, number][] = [
      ['R', 1, 0, 0],
      ['Mg', 1, 0, 1],
      ['B', 0, 0, 1],
      ['Cy', 0, 1, 1],
      ['G', 0, 1, 0],
      ['Yl', 1, 1, 0],
    ];
    for (const [n, r0, g0, b0] of targets) {
      const yy = 0.2126 * r0 + 0.7152 * g0 + 0.0722 * b0;
      const cb = (b0 - yy) / 1.8556;
      const cr = (r0 - yy) / 1.5748;
      const tx = cx0 + cb * 0.75 * r * 1.8;
      const ty = cy0 - cr * 0.75 * r * 1.8;
      g.strokeRect(tx - 5, ty - 5, 10, 10);
      g.fillText(n, tx + 7, ty + 3);
    }
    g.strokeStyle = 'rgba(242,170,120,0.35)';
    g.beginPath();
    g.moveTo(cx0, cy0);
    const a = (123 * Math.PI) / 180;
    g.lineTo(cx0 + Math.cos(a) * r * 0.95, cy0 - Math.sin(a) * r * 0.95);
    g.stroke();
  } else {
    for (const v of [0, 25, 50, 75, 100]) {
      const xx = Math.round(x + (v / 100) * w) + 0.5;
      g.beginPath();
      g.moveTo(xx, y);
      g.lineTo(xx, y + h);
      g.stroke();
    }
  }
}
