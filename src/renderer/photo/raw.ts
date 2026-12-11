/**
 * Camera raw files in photo mode, developed with LibRaw (WebAssembly, in its own worker): real
 * demosaicing, white balance from the camera, automatic or a colour temperature, exposure and
 * highlight recovery in 16 bits, and noise reduction. The result becomes a pixel layer.
 */
import type LibRawType from 'libraw-wasm';
import type { LibRawSettings, Metadata } from 'libraw-wasm';

export const RAW_EXT = ['dng', 'cr2', 'cr3', 'crw', 'nef', 'nrw', 'arw', 'srf', 'sr2', 'raf', 'orf', 'rw2', 'pef', 'srw', 'x3f', '3fr', 'iiq', 'erf', 'kdc', 'mos', 'mrw', 'rwl', 'raw'];
export const isRaw = (path: string) => RAW_EXT.includes(path.split('.').pop()?.toLowerCase() ?? '');

export type WhiteBalance = 'camera' | 'auto' | 'daylight' | 'custom';

export interface RawSettings {
  wb: WhiteBalance;
  /** Custom white balance, in kelvin. */
  temp: number;
  /** Custom white balance: positive is more magenta, negative more green. */
  tint: number;
  /** Exposure in stops, applied to the linear data. */
  exposure: number;
  highlights: 'clip' | 'blend' | 'rebuild';
  noise: 'off' | 'light' | 'strong';
  /** Stretch levels so the brightest percent of pixels just clips (dcraw's default). */
  autoBright: boolean;
}

export const DEFAULT_RAW: RawSettings = { wb: 'camera', temp: 5500, tint: 0, exposure: 0, highlights: 'blend', noise: 'off', autoBright: true };

export interface RawInfo {
  width: number;
  height: number;
  /** "SONY ILME-FX30, ISO 800, 1/60 s, f/4, 35 mm" */
  camera: string;
  /** Custom white balance needs the camera's colour matrix. */
  canSetTemperature: boolean;
}

/** CIE xy of a white at temperature t (kelvin): the Planckian locus below 4000 K, daylight above. */
export function whiteXY(t: number): [number, number] {
  t = Math.max(1667, Math.min(25000, t));
  let x: number;
  if (t <= 4000) x = -0.2661239e9 / t ** 3 - 0.234358e6 / t ** 2 + 0.8776956e3 / t + 0.17991;
  else if (t <= 7000) x = -4.607e9 / t ** 3 + 2.9678e6 / t ** 2 + 0.09911e3 / t + 0.244063;
  else x = -2.0064e9 / t ** 3 + 1.9018e6 / t ** 2 + 0.24748e3 / t + 0.23704;
  const y = t <= 4000 ? -1.1063814 * x ** 3 - 1.3481102 * x ** 2 + 2.18555832 * x - 0.20219683 : -3 * x * x + 2.87 * x - 0.275;
  return [x, y];
}

/**
 * Camera channel multipliers (r, g, b, g2) that make a white at `temp` neutral, from the camera's
 * XYZ-to-camera matrix (rows r, g, b).
 */
export function multipliers(camXyz: number[][], temp: number, tint: number): [number, number, number, number] | null {
  const [x, y] = whiteXY(temp);
  const XYZ = [x / y, 1, (1 - x - y) / y];
  const cam = [0, 1, 2].map((r) => (camXyz[r] ?? [0, 0, 0]).reduce((a, v, i) => a + v * XYZ[i], 0));
  if (cam.some((v) => !(v > 1e-6))) return null;
  const g = 1 / cam[1];
  const mul = [1 / cam[0] / g, 1, 1 / cam[2] / g];
  mul[1] *= Math.pow(2, -tint / 100);
  return [mul[0], mul[1], mul[2], mul[1]];
}

/**
 * The camera's XYZ-to-camera matrix (rows r, g, b). LibRaw fills `cam_xyz` from its own table of
 * cameras; a DNG from a camera it doesn't list carries the matrix itself, for one or two
 * illuminants: the daylight one (D65, EXIF illuminant 21) is preferred.
 */
export function cameraMatrix(meta: Metadata | undefined): number[][] | null {
  const cd = meta?.color_data;
  const usable = (m: number[][] | undefined) => !!m && m.length >= 3 && m.slice(0, 3).some((r) => r.some((v) => v !== 0));
  if (usable(cd?.cam_xyz)) return cd!.cam_xyz.slice(0, 3);
  const dng = (cd?.dng_color ?? []).filter((d) => usable(d.colormatrix));
  const pick = dng.find((d) => d.illuminant === 21) ?? dng[0];
  return pick ? pick.colormatrix.slice(0, 3).map((r) => r.slice(0, 3)) : null;
}

/** The channel multipliers LibRaw will use for `s` (r, g, b), when they can be known in advance. */
function usedMultipliers(s: RawSettings, meta: Metadata | undefined, custom: number[] | null): number[] | null {
  const cd = meta?.color_data;
  const ok = (m: number[] | undefined) => (m && m.slice(0, 3).every((v) => v > 0) ? m.slice(0, 3) : null);
  if (custom) return custom.slice(0, 3);
  // Automatic white balance is measured while developing: daylight's spread is the estimate.
  if (s.wb === 'camera') return ok(cd?.cam_mul) ?? ok(cd?.pre_mul);
  return ok(cd?.pre_mul);
}

export function librawSettings(s: RawSettings, meta: Metadata | undefined, half: boolean): LibRawSettings {
  const cx = cameraMatrix(meta);
  const custom = s.wb === 'custom' && cx ? multipliers(cx, s.temp, s.tint) : null;
  // With highlight recovery LibRaw scales by the largest multiplier instead of the smallest, which
  // leaves headroom for the unclipped channels and darkens the picture: brighten it back, so
  // switching between Clip and Blend doesn't change the exposure. Auto brightness does it anyway.
  const mul = s.highlights !== 'clip' && !s.autoBright ? usedMultipliers(s, meta, custom) : null;
  const headroom = mul ? Math.max(...mul) / Math.min(...mul) : 1;
  return {
    halfSize: half,
    useCameraWb: s.wb === 'camera',
    useAutoWb: s.wb === 'auto',
    userMul: custom,
    outputColor: 1, // sRGB primaries, on LibRaw's BT.709 curve (see srgbFromBt709)
    outputBps: 16,
    userQual: half ? 0 : 3, // AHD for the final picture
    highlight: s.highlights === 'clip' ? 0 : s.highlights === 'blend' ? 2 : 5,
    bright: Number.isFinite(headroom) && headroom > 1 ? Math.min(8, headroom) : 1,
    expCorrec: s.exposure !== 0,
    expShift: Math.pow(2, s.exposure),
    expPreser: s.exposure > 0 ? 0.8 : 0,
    fbddNoiserd: s.noise === 'off' ? 0 : s.noise === 'light' ? 1 : 2,
    threshold: s.noise === 'off' ? 0 : s.noise === 'light' ? 100 : 300,
    noAutoBright: !s.autoBright,
  };
}

/**
 * LibRaw's tone curve (power 0.45, toe slope 4.5: BT.709) solved the way LibRaw's gamma_curve
 * does, so it can be undone exactly. The wasm build ignores the `gamm` setting, so the output is
 * always on this curve.
 */
function bt709Curve(pwr = 0.45, ts = 4.5) {
  const bnd = [0, 0];
  bnd[ts >= 1 ? 1 : 0] = 1;
  let g2 = 0;
  for (let i = 0; i < 48; i++) {
    g2 = (bnd[0] + bnd[1]) / 2;
    bnd[(Math.pow(g2 / ts, -pwr) - 1) / pwr - 1 / g2 > -1 ? 1 : 0] = g2;
  }
  return { pwr, ts, g2, g4: g2 * (1 / pwr - 1) };
}

let lut16: Uint8Array | null = null;
/** 16-bit BT.709-encoded values to 8-bit sRGB. */
export function srgbFromBt709(): Uint8Array {
  if (lut16) return lut16;
  const { pwr, ts, g2, g4 } = bt709Curve();
  lut16 = new Uint8Array(65536);
  for (let i = 0; i < 65536; i++) {
    const y = i / 65536;
    const r = y < g2 ? y / ts : Math.pow((y + g4) / (1 + g4), 1 / pwr);
    const v = r <= 0.0031308 ? 12.92 * r : 1.055 * Math.pow(r, 1 / 2.4) - 0.055;
    lut16[i] = Math.round(255 * Math.min(1, Math.max(0, v)));
  }
  return lut16;
}

function cameraLine(m: Metadata): string {
  const parts = [`${m.camera_make ?? ''} ${m.camera_model ?? ''}`.trim()];
  if (m.iso_speed) parts.push(`ISO ${Math.round(m.iso_speed)}`);
  if (m.shutter) parts.push(m.shutter >= 1 ? `${Math.round(m.shutter * 10) / 10} s` : `1/${Math.round(1 / m.shutter)} s`);
  if (m.aperture) parts.push(`f/${Math.round(m.aperture * 10) / 10}`);
  if (m.focal_len) parts.push(`${Math.round(m.focal_len)} mm`);
  return parts.filter(Boolean).join(', ');
}

/** An open raw file. Each development decodes the file again with new settings. */
export class RawFile {
  private lib: LibRawType | null = null;
  private meta: Metadata | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  info!: RawInfo;

  private constructor(private bytes: Uint8Array) {}

  static async open(path: string): Promise<RawFile> {
    const res = await fetch(window.veyra.fs.mediaUrl(path));
    if (!res.ok) throw new Error(`the file couldn’t be read (HTTP ${res.status})`);
    const f = new RawFile(new Uint8Array(await res.arrayBuffer()));
    const { default: LibRaw } = await import('libraw-wasm');
    f.lib = new LibRaw();
    // LibRaw takes the buffer it's given: hand it copies so the file can be developed again.
    await f.lib.open(f.bytes.slice(), { halfSize: true });
    f.meta = await f.lib.metadata(true);
    if (!f.meta || !f.meta.width) throw new Error('it isn’t a camera raw file LibRaw can read');
    const cx = cameraMatrix(f.meta);
    f.info = {
      width: f.meta.flip && f.meta.flip >= 5 ? f.meta.height : f.meta.width,
      height: f.meta.flip && f.meta.flip >= 5 ? f.meta.width : f.meta.height,
      camera: cameraLine(f.meta),
      canSetTemperature: !!cx && !!multipliers(cx, 5500, 0),
    };
    return f;
  }

  /** Develop the picture (half size for previews). Calls run one at a time. */
  develop(s: RawSettings, half: boolean): Promise<ImageData> {
    const run = async () => {
      if (!this.lib) throw new Error('The raw file was closed');
      await this.lib.open(this.bytes.slice(), librawSettings(s, this.meta, half));
      const out = await this.lib.imageData();
      if (!out || !out.width) throw new Error('LibRaw couldn’t decode this file');
      const { width: w, height: h, colors } = out;
      const src = out.data;
      // 8-bit output (not requested, but handled) is looked up at the middle of each step.
      const lut = srgbFromBt709();
      const k = src instanceof Uint16Array ? 1 : 256;
      const o = k === 1 ? 0 : 128;
      const img = new ImageData(w, h);
      const d = img.data;
      const g = colors > 1 ? 1 : 0;
      const b = colors > 2 ? 2 : 0;
      for (let i = 0, j = 0; i < w * h; i++, j += colors) {
        d[i * 4] = lut[src[j] * k + o];
        d[i * 4 + 1] = lut[src[j + g] * k + o];
        d[i * 4 + 2] = lut[src[j + b] * k + o];
        d[i * 4 + 3] = 255;
      }
      return img;
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined);
    return p;
  }

  close() {
    this.lib?.dispose();
    this.lib = null;
  }
}
