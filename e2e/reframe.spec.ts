/**
 * Smart reframe: a wide shot of a person crossing the frame becomes a vertical sequence whose
 * picture follows them, with editable position keyframes, as one undo step; clips can also be
 * reframed in place (a zoomed-in clip follows the person up and down as well as across).
 */
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { AI_CACHE, appendToTimeline, clipCount, FFMPEG, importMedia, interviewSample, launch, menu, tempDir, toastWith } from './helpers';

const SEC = 705_600_000;
const BG = [0x2f, 0x6f, 0x4f];

/** The interview's person, small, walking left to right across a plain green 1280 × 720 frame, low in it. */
async function crossing(dir: string) {
  const out = join(dir, 'crossing.mp4');
  if (existsSync(out)) return out;
  const src = await interviewSample();
  execFileSync(FFMPEG, [
    '-v', 'error',
    '-ss', '5', '-t', '4', '-i', src,
    '-f', 'lavfi', '-i', 'color=c=0x2f6f4f:s=1280x720:r=30:d=4',
    '-filter_complex', "[0:v]crop=400:720:170:0,scale=220:396,setsar=1,fps=30[p];[1][p]overlay=x='40+980*t/4':y=300:shortest=1,format=yuv420p[v]",
    '-map', '[v]', '-c:v', 'libx264', '-g', '30', '-an', '-y', out,
  ]);
  return out;
}

/** The program frame at `sec`, `size` pixels wide: where the non-background pixels are (0 to 1). */
async function subjectAt(win: Page, sec: number, size: number) {
  const f = await win.evaluate(
    async ([t, size]) => {
      const bmp: ImageBitmap = await (window as any).__veyra.viewerEngine('program').grab(t, size);
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const g = c.getContext('2d')!;
      g.drawImage(bmp, 0, 0);
      return { w: bmp.width, h: bmp.height, px: [...g.getImageData(0, 0, bmp.width, bmp.height).data] };
    },
    [Math.round(sec * SEC), size],
  );
  let sx = 0;
  let sy = 0;
  let n = 0;
  for (let y = 0; y < f.h; y++)
    for (let x = 0; x < f.w; x++) {
      const i = (y * f.w + x) * 4;
      if (Math.abs(f.px[i] - BG[0]) + Math.abs(f.px[i + 1] - BG[1]) + Math.abs(f.px[i + 2] - BG[2]) > 60) {
        sx += x;
        sy += y;
        n++;
      }
    }
  return { x: sx / n / f.w, y: sy / n / f.h, cover: n / (f.w * f.h), w: f.w, h: f.h };
}

const videoClip = (win: Page) =>
  win.evaluate(() => {
    const s = (window as any).__veyra.store.state;
    const seq = s.sequences[s.activeSequenceId];
    const tracks = new Set(seq.videoTracks.map((t: any) => t.id));
    const c = (Object.values(seq.clips) as any[]).find((c) => tracks.has(c.trackId))!;
    return { seq: { id: seq.id, name: seq.name, w: seq.settings.width, h: seq.settings.height }, id: c.id, fit: c.video.fit, x: c.video.transform.x, y: c.video.transform.y };
  });

test('reframe makes a vertical sequence that follows the subject', async () => {
  test.setTimeout(300_000);
  const dir = tempDir('reframe');
  const file = await crossing(dir);
  const v = await launch({ env: { VEYRA_MODELS_DIR: AI_CACHE } });
  try {
    expect(await v.win.evaluate(() => window.veyra.ai.download('modnet').then((s) => s.installed))).toBe(true);
    await v.win.evaluate(() =>
      (window as any).__veyra.store.apply('Wide', (p: any) => {
        Object.assign(p.sequences[p.activeSequenceId].settings, { width: 1280, height: 720, frameRate: { num: 30, den: 1 } });
      }),
    );
    await importMedia(v, [file]);
    await appendToTimeline(v, 'crossing');
    await expect.poll(() => clipCount(v)).toBe(1);
    const before = await videoClip(v.win);

    // Without reframing, a 9:16 crop of the middle loses the person at both ends.
    await menu(v, 'Sequence', 'Reframe for another shape…');
    const dlg = v.win.locator('.reframe-dlg');
    await expect(dlg.locator('.segmented button[aria-selected="true"]').first()).toHaveText('9:16');
    await expect(dlg).toContainText('720 × 1280');
    await expect(dlg.locator('.segmented button[aria-selected="true"]').nth(1)).toHaveText('Follow the subject');
    await dlg.screenshot({ path: join(dir, 'reframe-dialog.png') });
    const started = Date.now();
    await dlg.locator('.btn', { hasText: 'Create sequence' }).click();
    await expect(dlg.locator('.scenes-busy')).toBeVisible();
    await dlg.screenshot({ path: join(dir, 'reframe-busy.png') });
    await expect(dlg).toBeHidden({ timeout: 180_000 });
    console.log('reframe', (Date.now() - started) / 1000, 's');
    expect(await toastWith(v, 'is ready')).toContain(`${before.seq.name} 9:16 is ready: 1 clip follows its subject in 720 × 1280.`);

    const after = await videoClip(v.win);
    expect(after.seq).toMatchObject({ name: `${before.seq.name} 9:16`, w: 720, h: 1280 });
    expect(after.seq.id).not.toBe(before.seq.id);
    expect(after.fit).toBe('fill');
    // The picture slides left as the person walks right: x keys from positive to negative.
    const keys = after.x.keys as { t: number; v: number }[];
    console.log('x keys', keys.length, keys.map((k) => [+(k.t / SEC).toFixed(2), k.v]));
    expect(keys.length).toBeGreaterThanOrEqual(2);
    expect(keys[0].v).toBeGreaterThan(300);
    expect(keys[keys.length - 1].v).toBeLessThan(-300);
    for (let i = 1; i < keys.length; i++) expect(keys[i].v).toBeLessThanOrEqual(keys[i - 1].v + 15);
    // Taller than the source, so there is nothing to move up or down.
    expect(after.y.keys ?? []).toHaveLength(0);

    // The person stays in the middle of the vertical frame.
    for (const t of [0.8, 2, 3.2, 3.6]) {
      const s = await subjectAt(v.win, t, 180);
      console.log(t, s);
      expect([s.w, s.h]).toEqual([180, 320]);
      expect(Math.abs(s.x - 0.5)).toBeLessThan(0.1);
      expect(s.cover).toBeGreaterThan(0.1);
    }
    await v.win.evaluate(() => (window as any).__veyra.transports.program.seek(2 * 705_600_000));
    await v.win.waitForTimeout(800);
    await v.win.screenshot({ path: join(dir, 'reframe-vertical.png') });

    // The source sequence is as it was, and one undo takes the new one away and goes back to it.
    const src = await v.win.evaluate((id) => {
      const c = Object.values((window as any).__veyra.store.state.sequences[id].clips).find((c: any) => c.video) as any;
      return { fit: c.video.fit, x: c.video.transform.x };
    }, before.seq.id);
    expect(src).toEqual({ fit: before.fit, x: before.x });
    await menu(v, 'Edit', 'Undo');
    const undone = await v.win.evaluate(() => {
      const s = (window as any).__veyra.store.state;
      return { active: s.activeSequenceId, count: Object.keys(s.sequences).length };
    });
    expect(undone).toEqual({ active: before.seq.id, count: 1 });
  } finally {
    await v.close();
  }
});

test('smart reframe follows the subject in place, up and down too, when a clip is zoomed in', async () => {
  test.setTimeout(300_000);
  const dir = tempDir('reframe');
  const file = await crossing(dir);
  const v = await launch({ env: { VEYRA_MODELS_DIR: AI_CACHE } });
  try {
    expect(await v.win.evaluate(() => window.veyra.ai.download('modnet').then((s) => s.installed))).toBe(true);
    await v.win.evaluate(() =>
      (window as any).__veyra.store.apply('Wide', (p: any) => {
        Object.assign(p.sequences[p.activeSequenceId].settings, { width: 1280, height: 720, frameRate: { num: 30, den: 1 } });
      }),
    );
    await importMedia(v, [file]);
    await appendToTimeline(v, 'crossing');
    await expect.poll(() => clipCount(v)).toBe(1);
    // Zoomed in to 250 %: most of the frame is off screen.
    await v.win.evaluate(() => {
      const veyra = (window as any).__veyra;
      let id = '';
      veyra.store.apply('Zoom', (p: any) => {
        const c = (Object.values(p.sequences[p.activeSequenceId].clips) as any[]).find((c) => c.video)!;
        c.video.transform.scale.value = 250;
        id = c.id;
      });
      veyra.useEditor.setState({ selection: [id], focus: 'timeline' });
      return id;
    });
    // Near the end the person has walked out of the zoomed-in view.
    const off = await subjectAt(v.win, 3.6, 160);
    console.log('before', off);
    expect(off.cover).toBeLessThan(0.05);

    // Right-click the clip on V1.
    const canvas = v.win.locator('.timeline .tl-canvas');
    const v1 = await v.win.evaluate(() => {
      const s = (window as any).__veyra.store.state;
      const q = s.sequences[s.activeSequenceId];
      let y = 28; // ruler
      for (let i = q.videoTracks.length - 1; i > 0; i--) y += q.videoTracks[i].height;
      return y + q.videoTracks[0].height / 2;
    });
    await canvas.click({ button: 'right', position: { x: 30, y: v1 } });
    await v.win.locator('.menu-item', { hasText: 'Smart reframe…' }).click();
    const dlg = v.win.locator('.reframe-dlg');
    await expect(dlg.locator('.modal-head')).toContainText('Smart reframe');
    await expect(dlg).not.toContainText('720 × 1280');
    await dlg.locator('.btn', { hasText: 'Reframe clip' }).click();
    await expect(dlg).toBeHidden({ timeout: 180_000 });
    expect(await toastWith(v, 'subject')).toMatch(/^crossing(\.mp4)? now follows its subject\.$/);

    const after = await videoClip(v.win);
    expect(after.seq.w).toBe(1280);
    expect(after.fit).toBe('fill');
    expect((after.x.keys ?? []).length).toBeGreaterThanOrEqual(2);
    // The person is low in the source, so the picture moves up (negative y) to keep their face in view.
    expect(after.y.value).toBeLessThan(-100);
    for (const t of [0.8, 2, 3.2, 3.6]) {
      const s = await subjectAt(v.win, t, 160);
      console.log(t, s);
      expect(Math.abs(s.x - 0.5)).toBeLessThan(0.12);
      expect(Math.abs(s.y - 0.5)).toBeLessThan(0.2);
      expect(s.cover).toBeGreaterThan(0.15);
    }
    await v.win.evaluate(() => (window as any).__veyra.transports.program.seek(2 * 705_600_000));
    await v.win.waitForTimeout(800);
    await v.win.screenshot({ path: join(dir, 'reframe-inplace.png') });
  } finally {
    await v.close();
  }
});
