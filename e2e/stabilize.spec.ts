/** Stabilization: analyze a shaky clip, then hold it still or smooth it, in the viewer and in export. */
import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { launch, importMedia, appendToTimeline, clipCount, stubOpen, tempDir, FFMPEG } from './helpers';

/**
 * A hand-held look: a grey textured still with a red marker at its centre, turned a little and
 * cropped at a different offset every frame (up to ±24 px and ±1°).
 */
function shakyClip(): string {
  const dir = tempDir('stab-media');
  const still = join(dir, 'still.png');
  const out = join(dir, 'shaky.mp4');
  const ff = (args: string[]) => execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
  ff(['-f', 'lavfi', '-i', 'testsrc2=size=960x540:rate=1,format=gray,format=rgb24,drawbox=x=470:y=260:w=20:h=20:color=red:t=fill', '-frames:v', '1', still]);
  ff([
    '-loop', '1', '-framerate', '30', '-t', '6', '-i', still,
    '-vf', "rotate=a='0.018*sin(n*1.3)':c=gray,crop=640:360:'160+24*sin(n*1.9)':'90+16*sin(n*2.7+1)',format=yuv420p",
    '-c:v', 'libx264', '-crf', '16', '-g', '30', out,
  ]);
  return out;
}

/** Centre of the red marker in the program frame at timeline frame `n`, in 640-wide pixels. */
async function marker(win: Page, n: number): Promise<{ x: number; y: number }> {
  return win.evaluate(async (n) => {
    const veyra = (window as any).__veyra;
    const t = Math.round((n * 705600000) / 30);
    const bmp: ImageBitmap = await veyra.viewerEngine('program').grab(t, 640);
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const g = c.getContext('2d')!;
    g.drawImage(bmp, 0, 0);
    const d = g.getImageData(0, 0, bmp.width, bmp.height).data;
    let sx = 0;
    let sy = 0;
    let k = 0;
    for (let y = 0; y < bmp.height; y++)
      for (let x = 0; x < bmp.width; x++) {
        const i = (y * bmp.width + x) * 4;
        const w = d[i] - Math.max(d[i + 1], d[i + 2]);
        if (w > 90) {
          sx += x * w;
          sy += y * w;
          k += w;
        }
      }
    return k ? { x: sx / k, y: sy / k } : { x: NaN, y: NaN };
  }, n);
}

/** Marker centres in frames of an exported 640×360 file. */
function markerInFile(file: string, frames: number[]): { x: number; y: number }[] {
  const sel = frames.map((n) => `eq(n\\,${n})`).join('+');
  const raw = execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-i', file, '-vf', `select='${sel}'`, '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 64 << 20 });
  const size = 640 * 360 * 3;
  return frames.map((_, f) => {
    let sx = 0;
    let sy = 0;
    let k = 0;
    for (let i = 0; i < 640 * 360; i++) {
      const o = f * size + i * 3;
      const w = raw[o] - Math.max(raw[o + 1], raw[o + 2]);
      if (w > 90) {
        sx += (i % 640) * w;
        sy += Math.floor(i / 640) * w;
        k += w;
      }
    }
    return { x: sx / k, y: sy / k };
  });
}

const spread = (pts: { x: number; y: number }[], at: { x: number; y: number }) => Math.max(...pts.map((p) => Math.hypot(p.x - at.x, p.y - at.y)));
// Spans the boundary between the two halves the analysis is split into (frame 90).
const FRAMES = [0, 7, 15, 33, 61, 89, 90, 91, 120, 150, 179];

test('stabilize holds a shaky shot still and smooths it', async () => {
  test.setTimeout(180_000);
  const file = shakyClip();
  const v = await launch();
  try {
    await v.win.evaluate(() =>
      (window as any).__veyra.store.apply('Size', (p: any) => {
        Object.assign(p.sequences[p.activeSequenceId].settings, { width: 640, height: 360, frameRate: { num: 30, den: 1 } });
      }),
    );
    await importMedia(v, [file]);
    await appendToTimeline(v, 'shaky');
    await expect.poll(() => clipCount(v)).toBeGreaterThanOrEqual(1);
    await v.win.evaluate(() => {
      const veyra = (window as any).__veyra;
      const s = veyra.store.state;
      const c = (Object.values(s.sequences[s.activeSequenceId].clips) as any[]).find((c) => c.video);
      veyra.useEditor.setState({ selection: [c.id], focus: 'timeline' });
    });

    const shaky = [];
    for (const n of FRAMES) shaky.push(await marker(v.win, n));
    const first = shaky[0];
    console.log('before', shaky.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' '));
    expect(spread(shaky, first)).toBeGreaterThan(15);

    await v.win.locator('.insp-sec', { has: v.win.locator('header', { hasText: 'Video effects' }) }).locator('[data-tip="Add effect"]').click();
    await v.win.locator('.menu-item', { hasText: 'Transform' }).hover();
    await v.win.locator('.menu-item', { hasText: 'Stabilize' }).click();
    const fx = v.win.locator('.fx', { hasText: 'Stabilize' });
    await expect(fx.locator('.mask-status')).toHaveText('Not analyzed');
    // Without an analysis the clip plays as it is.
    expect(spread([await marker(v.win, 7)], shaky[1])).toBeLessThan(0.5);

    const started = Date.now();
    await fx.locator('.btn', { hasText: /^Analyze$/ }).click();
    await expect(fx.locator('.mask-status')).toHaveText('180 frames', { timeout: 60_000 });
    await expect(fx.locator('.stab-zoom')).toHaveText(/^Zooms to 1\d\d%$/);
    console.log('analysis', (Date.now() - started) / 1000, 's');

    // Hold still: the marker stays where the first frame has it (after the edge-hiding zoom).
    await fx.locator('.insp-row', { hasText: 'Camera' }).locator('select').selectOption('lock');
    await expect(fx.locator('.insp-row', { hasText: 'Smoothing' })).toHaveCount(0);
    const locked = [];
    for (const n of FRAMES) locked.push(await marker(v.win, n));
    console.log('locked', locked.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' '));
    expect(spread(locked, locked[0])).toBeLessThan(1.5);
    // Zoom is about the centre, so the marker sits on the line from the centre through its first position.
    const z = (locked[0].y - 180) / (first.y - 180);
    expect(z).toBeGreaterThan(1.05);
    expect(Math.abs(locked[0].x - (320 + z * (first.x - 320)))).toBeLessThan(1.5);
    // No black edges: the corners show the picture.
    const corner = await v.win.evaluate(async () => {
      const veyra = (window as any).__veyra;
      const bmp: ImageBitmap = await veyra.viewerEngine('program').grab(Math.round((48 * 705600000) / 30), 64);
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const g = c.getContext('2d')!;
      g.drawImage(bmp, 0, 0);
      const px = (x: number, y: number) => [...g.getImageData(x, y, 1, 1).data];
      return [px(0, 0), px(63, 0), px(0, 35), px(63, 35)];
    });
    for (const [r, , , a] of corner) {
      expect(a).toBe(255);
      expect(r).toBeGreaterThan(20);
    }

    // Export renders the same steady picture.
    const out = tempDir('stab-export');
    await v.win.click('.tb-layouts button:has-text("Deliver")');
    await stubOpen(v.app, [out]);
    await v.win.click('.ef-folder');
    await v.win.locator('.ef-preset', { hasText: 'H.264, high quality' }).first().click();
    await v.win.locator('.ef-name').fill('locked');
    await v.win.locator('.ef-name').press('Enter');
    await v.win.click('.ef-actions .btn');
    await expect(v.win.locator('.eq-row', { hasText: 'locked' })).toHaveClass(/done/, { timeout: 120_000 });
    const exported = markerInFile(join(out, 'locked.mp4'), FRAMES);
    console.log('exported', exported.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' '));
    expect(spread(exported, locked[0])).toBeLessThan(2);
    await v.win.click('.tb-layouts button:has-text("Edit")');

    // Smooth: the shake goes, most of the way.
    await fx.locator('.insp-row', { hasText: 'Camera' }).locator('select').selectOption('smooth');
    const smooth = [];
    for (const n of FRAMES) smooth.push(await marker(v.win, n));
    const mean = { x: smooth.reduce((s, p) => s + p.x, 0) / smooth.length, y: smooth.reduce((s, p) => s + p.y, 0) / smooth.length };
    console.log('smooth', smooth.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' '));
    expect(spread(smooth, mean)).toBeLessThan(5);

    // Turning the effect off brings the shake back; undo and redo keep the analysis.
    await fx.locator('.fx-head .check').first().click();
    expect(spread([await marker(v.win, 7)], shaky[1])).toBeLessThan(0.5);
    expect(v.errors).toEqual([]);
  } finally {
    await v.close();
  }
});
