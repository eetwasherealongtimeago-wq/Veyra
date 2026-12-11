/**
 * Writes small uncompressed DNG files for tests: a known linear-light scene mosaicked to an RGGB
 * Bayer pattern, as a camera with the given white balance would record it. A correct raw
 * converter gets the scene's sRGB colours back.
 */

type Linear = [number, number, number];

/** XYZ (D65) to linear sRGB. */
const XYZ_TO_SRGB = [
  [3.2406, -1.5372, -0.4986],
  [-0.9689, 1.8758, 0.0415],
  [0.0557, -0.204, 1.057],
];

export interface DngScene {
  width: number;
  height: number;
  /** Linear sRGB of each pixel, 0 to 1. */
  pixel: (x: number, y: number) => Linear;
  /** What the camera records for white, per channel (the as-shot neutral). */
  neutral: Linear;
}

export function makeDng(s: DngScene): Buffer {
  const { width: w, height: h, neutral } = s;
  const data = Buffer.alloc(w * h * 2);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const c = y % 2 === 0 ? (x % 2 === 0 ? 0 : 1) : x % 2 === 0 ? 1 : 2; // RGGB
      const v = s.pixel(x, y)[c] * neutral[c];
      data.writeUInt16LE(Math.max(0, Math.min(65535, Math.round(v * 65535))), (y * w + x) * 2);
    }
  // Camera = diag(neutral) · XYZ_TO_SRGB, so D65 white reads as the neutral.
  const cm = XYZ_TO_SRGB.flatMap((row, i) => row.map((v) => v * neutral[i]));

  type Entry = { tag: number; type: number; count: number; bytes: Buffer };
  const entries: Entry[] = [];
  const short = (tag: number, ...v: number[]) => {
    const b = Buffer.alloc(v.length * 2);
    v.forEach((x, i) => b.writeUInt16LE(x, i * 2));
    entries.push({ tag, type: 3, count: v.length, bytes: b });
  };
  const long = (tag: number, ...v: number[]) => {
    const b = Buffer.alloc(v.length * 4);
    v.forEach((x, i) => b.writeUInt32LE(x, i * 4));
    entries.push({ tag, type: 4, count: v.length, bytes: b });
  };
  const byte = (tag: number, ...v: number[]) => entries.push({ tag, type: 1, count: v.length, bytes: Buffer.from(v) });
  const ascii = (tag: number, t: string) => entries.push({ tag, type: 2, count: t.length + 1, bytes: Buffer.from(`${t}\0`, 'latin1') });
  const rational = (tag: number, signed: boolean, ...v: number[]) => {
    const b = Buffer.alloc(v.length * 8);
    v.forEach((x, i) => {
      const den = 1_000_000;
      if (signed) b.writeInt32LE(Math.round(x * den), i * 8);
      else b.writeUInt32LE(Math.round(x * den), i * 8);
      b.writeUInt32LE(den, i * 8 + 4);
    });
    entries.push({ tag, type: signed ? 10 : 5, count: v.length, bytes: b });
  };

  long(254, 0);
  long(256, w);
  long(257, h);
  short(258, 16);
  short(259, 1);
  short(262, 32803);
  ascii(271, 'Veyra');
  ascii(272, 'Test camera');
  long(273, 0); // strip offset, filled in below
  short(274, 1);
  short(277, 1);
  long(278, h);
  long(279, data.length);
  short(284, 1);
  short(33421, 2, 2);
  byte(33422, 0, 1, 1, 2);
  byte(50706, 1, 4, 0, 0);
  byte(50707, 1, 1, 0, 0);
  ascii(50708, 'Veyra test camera');
  long(50714, 0);
  long(50717, 65535);
  rational(50721, true, ...cm);
  rational(50728, false, ...neutral);
  short(50778, 21);
  entries.sort((a, b) => a.tag - b.tag);

  const ifdSize = 2 + entries.length * 12 + 4;
  let extra = 8 + ifdSize;
  const blobs: Buffer[] = [];
  const ifd = Buffer.alloc(ifdSize);
  ifd.writeUInt16LE(entries.length, 0);
  const extraOffsets = new Map<Entry, number>();
  for (const e of entries)
    if (e.bytes.length > 4) {
      extraOffsets.set(e, extra);
      blobs.push(e.bytes);
      extra += e.bytes.length + (e.bytes.length % 2);
      if (e.bytes.length % 2) blobs.push(Buffer.alloc(1));
    }
  const stripOffset = extra;
  entries.forEach((e, i) => {
    const o = 2 + i * 12;
    ifd.writeUInt16LE(e.tag, o);
    ifd.writeUInt16LE(e.type, o + 2);
    ifd.writeUInt32LE(e.count, o + 4);
    if (e.tag === 273) ifd.writeUInt32LE(stripOffset, o + 8);
    else if (e.bytes.length > 4) ifd.writeUInt32LE(extraOffsets.get(e)!, o + 8);
    else e.bytes.copy(ifd, o + 8);
  });
  ifd.writeUInt32LE(0, ifdSize - 4);
  const head = Buffer.from([0x49, 0x49, 42, 0, 8, 0, 0, 0]);
  return Buffer.concat([head, ifd, ...blobs, data]);
}

/** Linear light to an sRGB 8-bit value. */
export const toSrgb8 = (v: number) => Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055));
