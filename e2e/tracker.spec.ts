/** Object tracking: track a moving badge, make a title follow it, and have a Color window follow it. */
import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { launch, importMedia, appendToTimeline, clipCount, tempDir, FFMPEG } from './helpers';

// Roughly where the badge's centre is in frame n, in pixels of the 640×360 clip (FFmpeg places it).
const cx = (n: number) => 132 + 4 * n;
const cy = (n: number) => 152 + 30 * Math.sin(n / 10);
const FLICK = 705_600_000;

/** Where the badge really is in each frame of the file: the middle of its colourful pixels. */
function truePath(file: string): { x: number; y: number }[] {
  const raw = execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 256 << 20 });
  const size = 640 * 360 * 3;
  const out: { x: number; y: number }[] = [];
  for (let f = 0; f * size < raw.length; f++) {
    let x0 = 640;
    let x1 = -1;
    let y0 = 360;
    let y1 = -1;
    for (let i = 0; i < 640 * 360; i++) {
      const o = f * size + i * 3;
      const r = raw[o];
      const g = raw[o + 1];
      const b = raw[o + 2];
      if (Math.max(Math.abs(r - g), Math.abs(g - b), Math.abs(r - b)) <= 60) continue;
      const x = i % 640;
      const y = Math.floor(i / 640);
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    out.push({ x: (x0 + x1 + 1) / 2, y: (y0 + y1 + 1) / 2 });
  }
  return out;
}

/** A colourful 64 px badge gliding over a grey textured background for 4 s. */
function badgeClip(): string {
  const dir = tempDir('track-media');
  const badge = join(dir, 'badge.png');
  const out = join(dir, 'badge.mp4');
  const ff = (args: string[]) => execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
  ff(['-f', 'lavfi', '-i', 'testsrc2=size=64x64:rate=1', '-frames:v', '1', badge]);
  ff([
    '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=4,format=gray,format=rgb24,lutrgb=r=val*0.6:g=val*0.6:b=val*0.6',
    '-loop', '1', '-i', badge,
    '-filter_complex', "[0][1]overlay=x='100+4*n':y='120+30*sin(n/10)':shortest=1,format=yuv420p",
    '-t', '4', '-c:v', 'libx264', '-crf', '14', '-g', '30', out,
  ]);
  return out;
}

const state = (win: Page) => win.evaluate(() => (window as any).__veyra.store.state);

async function seekFrame(win: Page, n: number) {
  await win.evaluate((t) => (window as any).__veyra.transports.program.seek(t), Math.round((n * FLICK) / 30));
}

/** Largest colour difference between channels in the program frame (0 for a grey picture). */
async function maxChroma(win: Page, n: number): Promise<number> {
  return win.evaluate(async (t) => {
    const bmp: ImageBitmap = await (window as any).__veyra.viewerEngine('program').grab(t, 320);
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const g = c.getContext('2d')!;
    g.drawImage(bmp, 0, 0);
    const d = g.getImageData(0, 0, bmp.width, bmp.height).data;
    let m = 0;
    for (let i = 0; i < d.length; i += 4) m = Math.max(m, Math.abs(d[i] - d[i + 1]), Math.abs(d[i + 1] - d[i + 2]), Math.abs(d[i] - d[i + 2]));
    return m;
  }, Math.round((n * FLICK) / 30));
}

test('tracks a moving object, and a title and a Color window follow it', async () => {
  test.setTimeout(240_000);
  const file = badgeClip();
  const v = await launch();
  try {
    await v.win.evaluate(() =>
      (window as any).__veyra.store.apply('Size', (p: any) => {
        Object.assign(p.sequences[p.activeSequenceId].settings, { width: 640, height: 360, frameRate: { num: 30, den: 1 } });
      }),
    );
    await importMedia(v, [file]);
    await appendToTimeline(v, 'badge');
    await expect.poll(() => clipCount(v)).toBeGreaterThanOrEqual(1);
    const clipId: string = await v.win.evaluate(() => {
      const veyra = (window as any).__veyra;
      const s = veyra.store.state;
      const c = (Object.values(s.sequences[s.activeSequenceId].clips) as any[]).find((c) => c.video);
      veyra.useEditor.setState({ selection: [c.id], focus: 'timeline' });
      return c.id;
    });
    await seekFrame(v.win, 0);

    // Add a tracker: its box shows in the middle of the program viewer.
    const section = v.win.locator('.insp-sec', { has: v.win.locator('header', { hasText: 'Tracking' }) });
    await section.locator('[data-tip="Add tracker"]').click();
    await expect(section.locator('.trk')).toHaveCount(1);
    await expect(section.locator('.trk-status')).toHaveText('Not tracked');
    const box = v.win.locator('.trk-box');
    await expect(box).toBeVisible();

    // Drag it onto the badge. The corner handles give the box's size on screen (50.4 px of the
    // clip: 14 % of its height); the box's own bounds include its shadow.
    const corners = await v.win.locator('.trk-corner').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }));
    const k = (corners[1].x - corners[0].x) / 50.4;
    const from = { x: (corners[0].x + corners[2].x) / 2, y: (corners[0].y + corners[2].y) / 2 };
    const to = { x: from.x + (cx(0) - 320) * k, y: from.y + (cy(0) - 180) * k };
    await v.win.mouse.move(from.x, from.y);
    await v.win.mouse.down();
    await v.win.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
    await v.win.mouse.move(to.x, to.y, { steps: 4 });
    await v.win.mouse.up();
    const placed = (await state(v.win)).sequences[(await state(v.win)).activeSequenceId].clips[clipId].video.trackers[0].samples[0];
    expect(Math.abs(placed[0] * 640 - (cx(0) - 320))).toBeLessThan(1.5);
    expect(Math.abs(placed[1] * 360 - (cy(0) - 180))).toBeLessThan(1.5);

    // Track forward to the end of the clip.
    const started = Date.now();
    await section.locator('[data-tip="Track forward from the playhead"]').click();
    await expect(section.locator('.trk-status')).toHaveText('120 frames', { timeout: 120_000 });
    await expect(v.win.locator('.toast', { hasText: 'Tracked 120 frames' })).toBeVisible();
    console.log('tracking', (Date.now() - started) / 1000, 's');
    const samples = (await state(v.win)).sequences[(await state(v.win)).activeSequenceId].clips[clipId].video.trackers[0].samples;
    // Compared as movement from frame 0: the box was placed by hand, near the badge's middle.
    // The reference is only good to about a pixel: 4:2:0 colour puts the badge's edges on a 2 px grid.
    const truth = truePath(file);
    let worst = 0;
    let sum = 0;
    for (let n = 0; n < 120; n++) {
      const s = samples[n];
      const e = Math.hypot((s[0] - samples[0][0]) * 640 - (truth[n].x - truth[0].x), (s[1] - samples[0][1]) * 360 - (truth[n].y - truth[0].y));
      worst = Math.max(worst, e);
      sum += e;
    }
    console.log('tracking error: mean', (sum / 120).toFixed(2), 'worst', worst.toFixed(2), 'px');
    expect(sum / 120).toBeLessThan(0.8);
    expect(worst).toBeLessThan(2.5);

    // A title made at frame 0 follows the badge.
    await seekFrame(v.win, 0);
    await v.win.locator('[data-tip^="Add title"]').first().click();
    await expect.poll(() => clipCount(v)).toBeGreaterThanOrEqual(2);
    await v.win.evaluate((id) => (window as any).__veyra.useEditor.setState({ selection: [id], focus: 'timeline' }), clipId);
    const follow = section.locator('.trk-follow');
    await expect(follow.locator('select')).toHaveValue(/.+/);
    await follow.locator('.btn', { hasText: 'Follow' }).click();
    await expect(v.win.locator('.toast', { hasText: /follows Tracker 1 for 120 frames/ })).toBeVisible();
    const xs = await v.win.evaluate(() => {
      const veyra = (window as any).__veyra;
      const s = veyra.store.state;
      const title = (Object.values(s.sequences[s.activeSequenceId].clips) as any[]).find((c) => c.type === 'text');
      const tr = title.video.transform;
      return { x: tr.x.keys.length, at: [0, 60, 119].map((n) => tr.x.keys.find((k: any) => Math.round((k.t * 30) / 705_600_000) === n)?.v), y: [0, 60, 119].map((n) => tr.y.keys.find((k: any) => Math.round((k.t * 30) / 705_600_000) === n)?.v) };
    });
    expect(xs.x).toBe(120);
    for (const [i, n] of [0, 60, 119].entries()) {
      expect(Math.abs(xs.at[i] - (truth[n].x - truth[0].x))).toBeLessThan(2.5);
      expect(Math.abs(xs.y[i] - (truth[n].y - truth[0].y))).toBeLessThan(2.5);
    }
    await v.win.keyboard.press('Control+z');
    await expect.poll(() => v.win.evaluate(() => {
      const s = (window as any).__veyra.store.state;
      return (Object.values(s.sequences[s.activeSequenceId].clips) as any[]).find((c) => c.type === 'text').video.transform.x.keys?.length ?? 0;
    })).toBe(0);
    // Hide the title so only the clip shows.
    await v.win.evaluate(() => {
      const veyra = (window as any).__veyra;
      veyra.store.apply('Remove title', (p: any) => {
        const s = p.sequences[p.activeSequenceId];
        for (const c of Object.values(s.clips) as any[]) if (c.type === 'text') delete s.clips[c.id];
      });
    });

    // A Color node that takes the colour out inside a window around the badge at frame 0.
    await v.win.evaluate(
      ([id, x, y]) => {
        const veyra = (window as any).__veyra;
        veyra.store.apply('Window', (p: any) => {
          const c = p.sequences[p.activeSequenceId].clips[id];
          c.video.grade.enabled = true;
          c.video.grade.nodes.push({ ...veyra.defaultGradeNode(), saturation: 0, window: { enabled: true, shape: 'ellipse', x, y, w: 130 / 640, h: 130 / 360, rotation: 0, feather: 0.1, invert: false } });
        });
      },
      [clipId, (cx(0) - 320) / 640, (cy(0) - 180) / 360] as const,
    );
    await seekFrame(v.win, 0);
    expect(await maxChroma(v.win, 0)).toBeLessThan(24);
    // Standing still, the window lets the badge's colour back as it moves away.
    expect(await maxChroma(v.win, 100)).toBeGreaterThan(100);

    await v.win.click('.tb-layouts button:has-text("Color")');
    await v.win.locator('.secondary .segmented button', { hasText: 'Window' }).click();
    await v.win.locator('.win-follow select').selectOption({ label: 'Tracker 1' });
    const follows = await v.win.evaluate((id) => {
      const s = (window as any).__veyra.store.state;
      return s.sequences[s.activeSequenceId].clips[id].video.grade.nodes[0].window.follow;
    }, clipId);
    expect(follows).toMatchObject({ from: 0, scale: true, rotation: true });
    for (const n of [30, 60, 100, 119]) expect(await maxChroma(v.win, n)).toBeLessThan(24);
    expect(v.errors).toEqual([]);
  } finally {
    await v.close();
  }
});
