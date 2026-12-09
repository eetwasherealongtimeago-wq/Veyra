/** Program audio meters (peak + RMS, peak hold) next to the timeline. */
import { useEffect, useRef } from 'react';
import { program } from '../services/transport';
import { gainToDb } from '@core/params';

const MIN_DB = -60;
const dbToY = (db: number, h: number) => Math.round((1 - (Math.max(MIN_DB, Math.min(0, db)) - MIN_DB) / -MIN_DB) * h);

export function drawMeter(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, peakDb: number, rmsDb: number, holdDb: number) {
  g.fillStyle = '#121212';
  g.fillRect(x, y, w, h);
  const py = dbToY(peakDb, h);
  const ry = dbToY(rmsDb, h);
  // gradient by level: neutral up to -18, amber to -6, red above
  const seg = (from: number, to: number, color: string) => {
    const a = Math.max(py, dbToY(to, h));
    const b = dbToY(from, h);
    if (b > a) {
      g.fillStyle = color;
      g.fillRect(x, y + a, w, b - a);
    }
  };
  seg(MIN_DB, -18, '#4cc38a');
  seg(-18, -6, '#c9c25a');
  seg(-6, 0, '#ec5b56');
  if (rmsDb > MIN_DB) {
    g.fillStyle = 'rgba(255,255,255,0.18)';
    g.fillRect(x, y + ry, w, h - ry);
  }
  if (holdDb > MIN_DB) {
    g.fillStyle = holdDb >= -0.1 ? '#ec5b56' : '#e6e6e6';
    g.fillRect(x, y + dbToY(holdDb, h), w, 1);
  }
}

export function Meters() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let raf = 0;
    const hold = [MIN_DB, MIN_DB];
    const holdAt = [0, 0];
    const smooth = [MIN_DB, MIN_DB];
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const c = ref.current;
      if (!c) return;
      const dpr = window.devicePixelRatio || 1;
      const W = c.clientWidth;
      const H = c.clientHeight;
      if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) {
        c.width = Math.round(W * dpr);
        c.height = Math.round(H * dpr);
      }
      const g = c.getContext('2d')!;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, W, H);
      const m = program.hasAudio() && program.playing ? program.audio.meters() : null;
      const now = performance.now();
      const top = 28;
      const bottom = 8;
      const h = H - top - bottom;
      const bw = Math.max(4, Math.floor((W - 26) / 2) - 1);
      for (let ch = 0; ch < 2; ch++) {
        const pk = m ? gainToDb(Math.max(1e-6, m.master.peak[ch])) : MIN_DB;
        const rms = m ? gainToDb(Math.max(1e-6, m.master.rms[ch])) : MIN_DB;
        // ballistics: instant attack, ~20 dB/s release
        smooth[ch] = pk > smooth[ch] ? pk : Math.max(pk, smooth[ch] - 0.35);
        if (smooth[ch] >= hold[ch]) {
          hold[ch] = smooth[ch];
          holdAt[ch] = now;
        } else if (now - holdAt[ch] > 1500) hold[ch] = Math.max(MIN_DB, hold[ch] - 0.5);
        drawMeter(g, 4 + ch * (bw + 2), top, bw, h, smooth[ch], rms, hold[ch]);
      }
      // scale
      g.fillStyle = '#707070';
      g.font = '9.5px "IBM Plex Sans Condensed", sans-serif';
      g.textAlign = 'right';
      for (const db of [0, -6, -12, -18, -24, -36, -48]) {
        const y = top + dbToY(db, h);
        g.fillText(String(db), W - 2, y + 3);
      }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <div className="panel meters" data-tip="Program audio level (dBFS)">
      <canvas ref={ref} />
    </div>
  );
}
