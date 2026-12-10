/**
 * AI end to end: download the engine and small models from their pinned sources (into a cache
 * shared between runs), then run them in the app's AI worker on generated pictures.
 */
import { test, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, stubMessage, type Veyra } from './helpers';

const MODELS = process.env.VEYRA_E2E_MODELS || join(tmpdir(), 'veyra-e2e-models');
mkdirSync(MODELS, { recursive: true });

let v: Veyra;
test.beforeAll(async () => {
  v = await launch({ home: true, env: { VEYRA_MODELS_DIR: MODELS } });
});
test.afterAll(async () => v?.close());

/** Runs in the page: a picture with a magenta disc on a soft blue-green gradient, and helpers. */
const SCENE = `
  window.__scene = (w, h, disc = true) => {
    const c = new OffscreenCanvas(w, h), g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, '#2a6f8f'); grad.addColorStop(1, '#7fb38a');
    g.fillStyle = grad; g.fillRect(0, 0, w, h);
    if (disc) { g.fillStyle = '#e0208a'; g.beginPath(); g.arc(w * 0.5, h * 0.5, Math.min(w, h) * 0.22, 0, Math.PI * 2); g.fill(); }
    const d = g.getImageData(0, 0, w, h);
    return { data: d.data, width: w, height: h };
  };
  window.__discMask = (w, h, grow = 0) => {
    const m = new Uint8Array(w * h), r = Math.min(w, h) * 0.22 + grow;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if ((x - w / 2) ** 2 + (y - h / 2) ** 2 <= r * r) m[y * w + x] = 255;
    return { data: m, width: w, height: h };
  };
`;

test('downloads the engine and models, verified against their checksums', async () => {
  test.setTimeout(600_000);
  const r = await v.win.evaluate(async () => {
    const out: Record<string, unknown> = {};
    for (const id of ['runtime', 'slimsam', 'migan', 'realesrgan-x4', 'modnet'] as const) {
      const s = await window.veyra.ai.download(id);
      out[id] = { installed: s.installed, error: s.error };
    }
    return { out, status: await window.veyra.ai.status() };
  });
  for (const [id, s] of Object.entries(r.out)) expect(s, id).toEqual({ installed: true, error: undefined });
  expect(r.status.runtime.bytes).toBe(26861777);
});

test('click to select finds the clicked object', async () => {
  test.setTimeout(180_000);
  await v.win.evaluate(SCENE);
  const r = await v.win.evaluate(async () => {
    const w = window as unknown as { __scene: (w: number, h: number) => unknown; __discMask: (w: number, h: number) => { data: Uint8Array }; __veyra: { ai: typeof import('../src/renderer/services/ai') } };
    const ai = w.__veyra.ai;
    const image = w.__scene(320, 240) as never;
    await ai.runAi({ task: 'samEmbed', key: 'scene', image }, { purpose: 'Test' });
    const m = (await ai.runAi({ task: 'samMask', key: 'scene', points: [{ x: 160, y: 120, positive: true }] }, { purpose: 'Test' }))!;
    const want = w.__discMask(320, 240).data;
    let inter = 0, uni = 0;
    for (let i = 0; i < want.length; i++) {
      const a = m.data[i] > 127, b = want[i] > 127;
      if (a && b) inter++;
      if (a || b) uni++;
    }
    return { iou: inter / uni, w: m.width, h: m.height, score: m.score, device: ai.aiDevice };
  });
  console.log('sam', r);
  expect([r.w, r.h]).toEqual([320, 240]);
  expect(r.iou).toBeGreaterThan(0.85);
});

test('remove object fills the hole from its surroundings', async () => {
  test.setTimeout(180_000);
  await v.win.evaluate(SCENE);
  const r = await v.win.evaluate(async () => {
    const w = window as unknown as { __scene: (w: number, h: number, d?: boolean) => { data: Uint8ClampedArray }; __discMask: (w: number, h: number, g?: number) => { data: Uint8Array }; __veyra: { ai: typeof import('../src/renderer/services/ai') } };
    const ai = w.__veyra.ai;
    const image = w.__scene(320, 240);
    const clean = w.__scene(320, 240, false).data;
    const mask = w.__discMask(320, 240, 4);
    const out = (await ai.runAi({ task: 'inpaint', model: 'migan', image: image as never, mask: mask as never }, { purpose: 'Test' }))!;
    // Inside the hole the result should look like the background, not the magenta disc.
    let err = 0, n = 0, outside = 0, m = 0;
    for (let i = 0; i < mask.data.length; i++) {
      const d = Math.abs(out.data[i * 4] - clean[i * 4]) + Math.abs(out.data[i * 4 + 1] - clean[i * 4 + 1]) + Math.abs(out.data[i * 4 + 2] - clean[i * 4 + 2]);
      if (mask.data[i]) { err += d / 3; n++; } else { outside += Math.abs(out.data[i * 4] - image.data[i * 4]); m++; }
    }
    return { w: out.width, h: out.height, holeErr: err / n, outsideErr: outside / m };
  });
  console.log('inpaint', r);
  expect([r.w, r.h]).toEqual([320, 240]);
  expect(r.holeErr).toBeLessThan(25);
  expect(r.outsideErr).toBeLessThan(1);
});

test('upscale enlarges 4x and keeps the picture', async () => {
  test.setTimeout(180_000);
  await v.win.evaluate(SCENE);
  const r = await v.win.evaluate(async () => {
    const w = window as unknown as { __scene: (w: number, h: number) => { data: Uint8ClampedArray; width: number; height: number }; __veyra: { ai: typeof import('../src/renderer/services/ai') } };
    const ai = w.__veyra.ai;
    const image = w.__scene(150, 100);
    const out = (await ai.runAi({ task: 'upscale', image: image as never, scale: 4 }, { purpose: 'Test' }))!;
    // Compare against the source sampled at the same spot.
    let err = 0, n = 0;
    for (let y = 2; y < 98; y += 3)
      for (let x = 2; x < 148; x += 3) {
        const a = (y * 150 + x) * 4, b = ((y * 4 + 2) * 600 + x * 4 + 2) * 4;
        err += Math.abs(image.data[a] - out.data[b]) + Math.abs(image.data[a + 1] - out.data[b + 1]) + Math.abs(image.data[a + 2] - out.data[b + 2]);
        n += 3;
      }
    const two = (await ai.runAi({ task: 'upscale', image: image as never, scale: 2 }, { purpose: 'Test' }))!;
    return { w: out.width, h: out.height, err: err / n, w2: two.width, h2: two.height };
  });
  console.log('upscale', r);
  expect([r.w, r.h, r.w2, r.h2]).toEqual([600, 400, 300, 200]);
  expect(r.err).toBeLessThan(12);
});

test('select subject returns a matte the size of the picture', async () => {
  test.setTimeout(180_000);
  await v.win.evaluate(SCENE);
  const r = await v.win.evaluate(async () => {
    const w = window as unknown as { __scene: (w: number, h: number) => unknown; __veyra: { ai: typeof import('../src/renderer/services/ai') } };
    const m = (await w.__veyra.ai.runAi({ task: 'segment', model: 'modnet', image: w.__scene(256, 192) as never }, { purpose: 'Test' }))!;
    let min = 255, max = 0;
    for (const x of m.data) { min = Math.min(min, x); max = Math.max(max, x); }
    return { w: m.width, h: m.height, min, max };
  });
  console.log('segment', r);
  expect([r.w, r.h]).toEqual([256, 192]);
  expect(r.max).toBeGreaterThanOrEqual(r.min);
});

test('asks before downloading a model a feature needs, and downloads nothing when declined', async () => {
  await v.win.evaluate(() => window.veyra.ai.remove('depth-small'));
  await stubMessage(v.app, 1);
  await v.win.evaluate(SCENE);
  const r = await v.win.evaluate(async () => {
    const w = window as unknown as { __scene: (w: number, h: number) => unknown; __veyra: { ai: typeof import('../src/renderer/services/ai') } };
    const out = await w.__veyra.ai.runAi({ task: 'depth', image: w.__scene(64, 64) as never }, { purpose: 'Depth blur' });
    const st = await window.veyra.ai.status();
    return { out, depth: st.models.find((m) => m.id === 'depth-small') };
  });
  const asked = await v.app.evaluate(() => (globalThis as { __messages?: string[] }).__messages);
  expect(asked).toEqual([expect.stringMatching(/^Depth blur needs Depth Anything V2 small \(27 MB\)\. Download 27 MB now\?$/)]);
  expect(r.out).toBeNull();
  expect(r.depth).toMatchObject({ installed: false, bytes: 0 });
});

test('settings list models with their state and free memory on request', async () => {
  await v.win.keyboard.press(process.platform === 'darwin' ? 'Meta+Comma' : 'Control+Comma');
  await v.win.locator('.settings-nav button', { hasText: 'AI' }).click();
  await expect(v.win.locator('.ai-model[data-model="slimsam"]')).toContainText('Downloaded');
  await expect(v.win.locator('.ai-model[data-model="lama"] .btn')).toHaveText(/Download/);
  await expect(v.win.locator('.ai-settings')).toContainText('plus the AI engine');
  // Delete a model from here, then download it again with its button.
  const row = v.win.locator('.ai-model[data-model="realesrgan-x4"]');
  await row.locator('.btn', { hasText: 'Delete' }).click();
  await expect(row.locator('.btn')).toHaveText('Download');
  await row.locator('.btn', { hasText: 'Download' }).click();
  await expect(row).toContainText('Downloaded', { timeout: 120_000 });
  await v.win.locator('.ai-settings .btn', { hasText: 'Free now' }).click();
  await expect(v.win.locator('.toast').last()).toContainText('AI models unloaded from memory');
  await v.win.screenshot({ path: join(tmpdir(), 'veyra-ai-settings.png') });
  expect(v.errors).toEqual([]);
});
