/**
 * HDR phone footage (HLG, PQ) is shown, thumbnailed and exported in SDR. The test grades a
 * known SDR picture to HDR itself, following ITU-R BT.2100 and BT.2408 (written here
 * independently of core/hdr.ts), and expects Veyra to show the SDR picture again.
 */
import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { launch, importMedia, appendToTimeline, clipCount, stubOpen, tempDir, FFMPEG } from './helpers';

const SW = 640;
const SH = 360;
const W = 160;
const H = 90;

/** Linear BT.709 to linear BT.2020, row-major (ITU-R BT.2087). */
const M709_2020 = [0.627404, 0.329283, 0.043313, 0.069097, 0.91954, 0.011362, 0.016391, 0.088013, 0.895595];
const HLG = { a: 0.17883277, b: 0.28466892, c: 0.55991073 };
const hlgOetf = (e: number) => (e <= 1 / 12 ? Math.sqrt(3 * e) : HLG.a * Math.log(12 * e - HLG.b) + HLG.c);
function pqInverseEotf(nits: number) {
  const y = Math.pow(Math.max(nits, 0) / 10000, 0.1593017578125);
  return Math.pow((0.8359375 + 18.8515625 * y) / (1 + 18.6875 * y), 78.84375);
}

/** An SDR pixel (0..255) as HDR code values: BT.709 display light, SDR white at 203 nits. */
function grade(rgb: number[], transfer: 'hlg' | 'pq'): number[] {
  const lin = rgb.map((v) => Math.pow(v / 255, 2.4));
  const nits = [0, 1, 2].map((r) => 203 * (M709_2020[r * 3] * lin[0] + M709_2020[r * 3 + 1] * lin[1] + M709_2020[r * 3 + 2] * lin[2]));
  if (transfer === 'pq') return nits.map(pqInverseEotf);
  // HLG: undo the OOTF of a 1000-nit display (gamma 1.2, on luminance), then the OETF.
  const yd = 0.2627 * nits[0] + 0.678 * nits[1] + 0.0593 * nits[2];
  if (yd <= 0) return [0, 0, 0];
  const ys = Math.pow(yd / 1000, 1 / 1.2);
  return nits.map((f) => hlgOetf(f / (1000 * Math.pow(ys, 0.2))));
}

/** 4×4 box average of an RGB(A) picture SW×SH down to W×H, as luma. */
function lumaSmall(px: ArrayLike<number>, stride: number, w = SW): number[] {
  const k = w / W;
  return Array.from({ length: W * H }, (_, i) => {
    const x0 = (i % W) * k;
    const y0 = Math.floor(i / W) * k;
    let s = 0;
    for (let y = y0; y < y0 + k; y++)
      for (let x = x0; x < x0 + k; x++) {
        const j = (y * w + x) * stride;
        s += 0.2126 * px[j] + 0.7152 * px[j + 1] + 0.0722 * px[j + 2];
      }
    return s / (k * k);
  });
}

const meanDiff = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]);
  return d / a.length;
};

/** The first frame of a file, full size, as full-range RGB through an FFmpeg filter chain. */
const decode = (file: string, chain: string) =>
  execFileSync(FFMPEG, ['-v', 'error', '-i', file, '-vf', `${chain},format=rgb24`, '-frames:v', '1', '-f', 'rawvideo', '-'], { maxBuffer: 64 << 20 });

for (const [name, transfer, label] of [
  ['hlg', 'arib-std-b67', 'HDR, HLG. Shown and exported in SDR'],
  ['pq', 'smpte2084', 'HDR, PQ. Shown and exported in SDR'],
] as const)
  test(`${name.toUpperCase()} video is shown, thumbnailed and exported in SDR`, async () => {
    test.setTimeout(120_000);
    const dir = tempDir(`hdr-${name}`);
    const file = join(dir, `${name}.mp4`);
    // A colorful SDR picture, kept below the highlight roll-off so it should come back as it was,
    // and softened so 4:2:0 chroma at its color edges doesn't dominate the comparison.
    const sdr = execFileSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', `testsrc2=size=${SW}x${SH}:rate=30`, '-vf', 'select=eq(n\\,15),lutrgb=r=val*0.8:g=val*0.8:b=val*0.8,gblur=sigma=3,format=rgb24', '-frames:v', '1', '-f', 'rawvideo', '-']);
    const hdr = Buffer.alloc(SW * SH * 6);
    for (let i = 0; i < SW * SH; i++) {
      const e = grade([sdr[i * 3], sdr[i * 3 + 1], sdr[i * 3 + 2]], name);
      for (let c = 0; c < 3; c++) hdr.writeUInt16LE(Math.round(Math.min(1, Math.max(0, e[c])) * 65535), i * 6 + c * 2);
    }
    execFileSync(
      FFMPEG,
      ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb48le', '-s', `${SW}x${SH}`, '-r', '30', '-i', '-', '-vf', 'loop=loop=29:size=1,scale=out_color_matrix=bt2020:out_range=tv,format=yuv420p',
        '-c:v', 'libx264', '-crf', '8', '-color_primaries', 'bt2020', '-color_trc', transfer, '-colorspace', 'bt2020nc', '-color_range', 'tv', file],
      { input: hdr },
    );
    const original = lumaSmall(sdr, 3);
    // The file shown as stored, which is what Veyra did before.
    const asStored = lumaSmall(decode(file, 'scale=in_color_matrix=bt2020:out_color_matrix=bt709'), 3);

    const v = await launch();
    try {
      await v.win.evaluate(
        ([w, h]) => (window as any).__veyra.store.apply('Size', (p: any) => Object.assign(p.sequences[p.activeSequenceId].settings, { width: w, height: h, frameRate: { num: 30, den: 1 } })),
        [SW, SH],
      );
      await importMedia(v, [file]);
      await appendToTimeline(v, name);
      await expect.poll(() => clipCount(v)).toBe(1);

      const shownRgba = await v.win.evaluate(async (w) => {
        const bmp: ImageBitmap = await (window as any).__veyra.viewerEngine('program').grab(Math.round((705600000 * 15) / 30), w);
        const c = new OffscreenCanvas(bmp.width, bmp.height);
        const g = c.getContext('2d')!;
        g.drawImage(bmp, 0, 0);
        return [...g.getImageData(0, 0, bmp.width, bmp.height).data];
      }, SW);
      const shown = lumaSmall(shownRgba, 4);
      console.log(name, { original: meanDiff(shown, original), asStored: meanDiff(shown, asStored) });
      // 8-bit HDR can't hold the picture exactly: FFmpeg's own decode of these files is 4 to 6
      // levels off the original, mostly in the shadows. Shown as stored, they are 17 to 34 off.
      expect(meanDiff(shown, original)).toBeLessThan(5);
      expect(meanDiff(shown, asStored)).toBeGreaterThan(8);
      if (name === 'pq') {
        // FFmpeg's conversion agrees (for HLG its zimg applies the OOTF per channel, not on
        // luminance as BT.2100 does, so saturated colors differ by design).
        const ffmpeg = lumaSmall(decode(file, 'zscale=t=linear:npl=203,format=gbrpf32le,zscale=p=bt709,zscale=t=bt709:m=bt709:r=tv'), 3);
        console.log(name, { ffmpeg: meanDiff(shown, ffmpeg) });
        expect(meanDiff(shown, ffmpeg)).toBeLessThan(3);
      }

      // The media pool thumbnail is converted the same way.
      await expect
        .poll(() => v.win.evaluate(() => (document.querySelector('.pool-item .thumb canvas') as HTMLCanvasElement | null)?.getContext('2d')!.getImageData(96, 54, 1, 1).data[3] ?? 0))
        .toBe(255);
      const thumbMean = await v.win.evaluate(() => {
        const d = (document.querySelector('.pool-item .thumb canvas') as HTMLCanvasElement).getContext('2d')!.getImageData(0, 0, 192, 108).data;
        let s = 0;
        for (let i = 0; i < d.length; i += 4) s += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
        return s / (d.length / 4);
      });
      const shownMean = shown.reduce((a, b) => a + b, 0) / shown.length;
      console.log(name, { thumbMean, shownMean });
      expect(Math.abs(thumbMean - shownMean)).toBeLessThan(3);

      // The Inspector says what the file is and what happens to it.
      await v.win.locator('.pool-item', { hasText: name }).click();
      await expect(v.win.locator('.kv div', { has: v.win.locator('dt', { hasText: /^Color$/ }) }).locator('dd')).toHaveText(label);

      // Export writes the SDR picture.
      await v.win.click('.tb-layouts button:has-text("Deliver")');
      await stubOpen(v.app, [dir]);
      await v.win.click('.ef-folder');
      await v.win.locator('.ef-preset', { hasText: 'H.264, high quality' }).first().click();
      await v.win.locator('.ef-name').fill('sdr');
      await v.win.locator('.ef-name').press('Enter');
      await v.win.click('.ef-actions .btn');
      await expect(v.win.locator('.eq-row', { hasText: 'sdr' })).toHaveClass(/done/, { timeout: 60_000 });
      const exported = lumaSmall(decode(join(dir, 'sdr.mp4'), 'select=eq(n\\,15)'), 3);
      console.log(name, { exported: meanDiff(exported, shown) });
      expect(meanDiff(exported, shown)).toBeLessThan(2.5);
      expect(v.errors).toEqual([]);
    } finally {
      await v.close();
    }
  });
