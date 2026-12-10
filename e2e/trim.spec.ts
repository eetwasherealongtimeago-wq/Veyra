import { test, expect } from '@playwright/test';
import { launch, makeMedia, importMedia, appendToTimeline, clipCount } from './helpers';

test('trims, ripples, rolls, slips and slides clips with the timeline tools', async () => {
  const media = makeMedia();
  const v = await launch();
  try {
    await importMedia(v, [media.counter]);
    for (let i = 0; i < 3; i++) await appendToTimeline(v, 'counter');
    await expect.poll(() => clipCount(v)).toBe(3);
    // Three one-second clips back to back, each using source frames 15 to 44.
    await v.win.evaluate(() => {
      const F = 705600000;
      (window as any).__veyra.store.apply('Setup', (p: any) => {
        const seq = p.sequences[p.activeSequenceId];
        const cs = Object.values(seq.clips as Record<string, any>).sort((a, b) => a.start - b.start);
        cs.forEach((c, i) => Object.assign(c, { start: i * F, duration: F, in: F / 2, name: 'ABC'[i] }));
      });
    });
    // Frames as "name start+duration in", in 1/30 s.
    const state = () =>
      v.win.evaluate(() => {
        const s = (window as any).__veyra.store.state;
        const f = (t: number) => Math.round((t / 705600000) * 30);
        return Object.values(s.sequences[s.activeSequenceId].clips as Record<string, any>)
          .sort((a, b) => a.start - b.start)
          .map((c) => `${c.name} ${f(c.start)}+${f(c.duration)} in ${f(c.in)}`)
          .join(', ');
      });
    const base = 'A 0+30 in 15, B 30+30 in 15, C 60+30 in 15';
    expect(await state()).toBe(base);

    const canvas = v.win.locator('.timeline .tl-canvas');
    await canvas.click({ position: { x: 600, y: 10 } }); // focus the timeline from the ruler
    await v.win.keyboard.press('Shift+Z'); // zoom to fit shows at least 10 s
    const box = (await canvas.boundingBox())!;
    const pps = (box.width - 30) / 10;
    const v1 = await v.win.evaluate(() => {
      const s = (window as any).__veyra.store.state;
      const q = s.sequences[s.activeSequenceId];
      let y = 28; // ruler
      for (let i = q.videoTracks.length - 1; i > 0; i--) y += q.videoTracks[i].height;
      return y + q.videoTracks[0].height / 2;
    });
    const y = box.y + v1;
    const X = (sec: number) => box.x + sec * pps;
    const drag = async (x: number, frames: number) => {
      const to = x + (frames / 30) * pps;
      await v.win.mouse.move(x, y);
      await v.win.mouse.down();
      await v.win.mouse.move((x + to) / 2, y, { steps: 4 });
      await v.win.mouse.move(to, y, { steps: 4 });
      await v.win.mouse.up();
    };
    const tool = (tip: string) => v.win.locator(`.timeline [data-tip^="${tip}"]`).first().click();
    const check = async (expected: string) => {
      expect(await state()).toBe(expected);
      await v.win.keyboard.press('Control+z');
      expect(await state()).toBe(base);
    };

    await tool('Selection');
    await drag(X(1) - 2, -6); // left of the cut: A's end
    await check('A 0+24 in 15, B 30+30 in 15, C 60+30 in 15');
    await drag(X(1) + 2, 6); // right of the cut: B's start
    await check('A 0+30 in 15, B 36+24 in 21, C 60+30 in 15');
    await tool('Ripple edit');
    await drag(X(1) - 2, -6);
    await check('A 0+24 in 15, B 24+30 in 15, C 54+30 in 15');
    await drag(X(1) + 2, 6);
    await check('A 0+30 in 15, B 30+24 in 21, C 54+30 in 15');
    await tool('Rolling edit');
    await drag(X(1) - 2, 6);
    await check('A 0+36 in 15, B 36+24 in 21, C 60+30 in 15');
    await tool('Slip');
    await drag(X(1.5), 6); // content follows the pointer, so earlier source frames
    await check('A 0+30 in 15, B 30+30 in 9, C 60+30 in 15');
    await tool('Slide');
    await drag(X(1.5), 6);
    await check('A 0+36 in 15, B 36+30 in 15, C 66+24 in 21');
    expect(v.errors).toEqual([]);
  } finally {
    await v.close();
  }
});
