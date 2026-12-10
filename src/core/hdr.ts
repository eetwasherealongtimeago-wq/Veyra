/**
 * HDR and wide-gamut sources in an SDR Rec. 709 pipeline. Phones record HDR (HLG, or PQ for
 * Dolby Vision and HDR10) in BT.2020 by default; shown as stored, that looks flat and dull.
 * The renderer converts such frames on import, in the shader twin of `toSdr` below:
 *
 * - decode the transfer to display light: HLG through its inverse OETF and the OOTF of a
 *   1000-nit display (system gamma 1.2), PQ through its EOTF;
 * - put HDR reference white (203 nits, ITU-R BT.2408) at SDR white;
 * - convert BT.2020 primaries to BT.709;
 * - roll highlights above 80 % off smoothly, keeping hue, so a 1000-nit peak lands at white;
 * - encode for a BT.1886 (gamma 2.4) display, the SDR reference.
 *
 * These are the conventions FFmpeg's zscale uses (npl=203), so a file converted there and
 * the same file shown here agree.
 */
import type { MediaVideoInfo } from './model';

/** 0: as stored, 1: HLG, 2: PQ, 3: SDR with BT.2020 primaries. */
export type SourceTransfer = 0 | 1 | 2 | 3;

export interface SourceColor {
  transfer: SourceTransfer;
  /** BT.2020 primaries. */
  wide: boolean;
}

const AS_STORED: SourceColor = { transfer: 0, wide: false };

export function sourceColor(v: Pick<MediaVideoInfo, 'colorTransfer' | 'colorPrimaries'> | undefined): SourceColor {
  if (!v) return AS_STORED;
  const wide = v.colorPrimaries === 'bt2020';
  if (v.colorTransfer === 'arib-std-b67') return { transfer: 1, wide };
  if (v.colorTransfer === 'smpte2084') return { transfer: 2, wide };
  return wide ? { transfer: 3, wide } : AS_STORED;
}

/** How the Inspector describes a source's color, or null for ordinary SDR video. */
export function colorDescription(v: Pick<MediaVideoInfo, 'colorTransfer' | 'colorPrimaries'> | undefined): string | null {
  const c = sourceColor(v);
  if (c.transfer === 1) return 'HDR, HLG. Shown and exported in SDR';
  if (c.transfer === 2) return 'HDR, PQ. Shown and exported in SDR';
  if (c.transfer === 3) return 'Wide gamut, BT.2020. Converted to Rec. 709';
  return null;
}

export const REFERENCE_WHITE_NITS = 203;
export const HDR_PEAK_NITS = 1000;
/** Highlights above this (1 = SDR white) are rolled off. */
export const KNEE = 0.8;

const HLG = { a: 0.17883277, b: 0.28466892, c: 0.55991073 };
const PQ = { m1: 0.1593017578125, m2: 78.84375, c1: 0.8359375, c2: 18.8515625, c3: 18.6875 };
/** Linear BT.2020 to linear BT.709 (row-major). */
export const BT2020_TO_709 = [1.660491, -0.587641, -0.07285, -0.124551, 1.1329, -0.008349, -0.018151, -0.100579, 1.11873];

const hlgInverseOetf = (e: number) => (e <= 0.5 ? (e * e) / 3 : (Math.exp((e - HLG.c) / HLG.a) + HLG.b) / 12);
const pqEotf = (e: number) => {
  const p = Math.pow(Math.max(e, 0), 1 / PQ.m2);
  return Math.pow(Math.max(p - PQ.c1, 0) / (PQ.c2 - PQ.c3 * p), 1 / PQ.m1);
};
/** BT.1886 with a black level of zero: SDR code value to relative display light, and back. */
const sdrEotf = (v: number) => Math.pow(Math.max(v, 0), 2.4);
const sdrInverseEotf = (l: number) => Math.pow(l, 1 / 2.4);

/** Extended Reinhard above the knee: slope 1 at the knee, `peak` lands at 1. */
export function rollOff(x: number, peak = HDR_PEAK_NITS / REFERENCE_WHITE_NITS): number {
  if (x <= KNEE) return x;
  const t = (x - KNEE) / (1 - KNEE);
  const tp = (peak - KNEE) / (1 - KNEE);
  return Math.min(1, KNEE + ((1 - KNEE) * t * (1 + t / (tp * tp))) / (1 + t));
}

/** A stored RGB value (0..1, already through the YUV matrix) as Rec. 709 SDR. */
export function toSdr(rgb: [number, number, number], c: SourceColor): [number, number, number] {
  if (c.transfer === 0) return rgb;
  let lin: number[];
  if (c.transfer === 1) {
    const s = rgb.map(hlgInverseOetf);
    const ys = 0.2627 * s[0] + 0.678 * s[1] + 0.0593 * s[2];
    const gain = (HDR_PEAK_NITS * Math.pow(Math.max(ys, 1e-6), 0.2)) / REFERENCE_WHITE_NITS;
    lin = s.map((x) => x * gain);
  } else if (c.transfer === 2) lin = rgb.map((e) => (pqEotf(e) * 10000) / REFERENCE_WHITE_NITS);
  else lin = rgb.map(sdrEotf);
  if (c.wide) {
    const m = BT2020_TO_709;
    lin = [0, 1, 2].map((r) => Math.max(0, m[r * 3] * lin[0] + m[r * 3 + 1] * lin[1] + m[r * 3 + 2] * lin[2]));
  }
  if (c.transfer !== 3) {
    const peak = Math.max(lin[0], lin[1], lin[2]);
    if (peak > KNEE) lin = lin.map((x) => (x * rollOff(peak)) / peak);
  }
  return lin.map((l) => sdrInverseEotf(Math.min(1, Math.max(0, l)))) as [number, number, number];
}

/** GLSL for the import pass: `vec3 toSdr(vec3 rgb)` driven by u_transfer and u_wide. */
export const GLSL_TO_SDR = `
uniform int u_transfer;
uniform int u_wide;
vec3 hlgInverseOetf(vec3 e) {
  return mix(e * e / 3.0, (exp((e - ${HLG.c}) / ${HLG.a}) + ${HLG.b}) / 12.0, step(0.5, e));
}
vec3 pqEotf(vec3 e) {
  vec3 p = pow(max(e, 0.0), vec3(1.0 / ${PQ.m2}));
  return pow(max(p - ${PQ.c1}, 0.0) / (${PQ.c2} - ${PQ.c3} * p), vec3(1.0 / ${PQ.m1}));
}
vec3 toSdr(vec3 rgb) {
  if (u_transfer == 0) return rgb;
  vec3 lin;
  if (u_transfer == 1) {
    vec3 s = hlgInverseOetf(rgb);
    float ys = dot(s, vec3(0.2627, 0.678, 0.0593));
    lin = s * (${HDR_PEAK_NITS.toFixed(1)} * pow(max(ys, 1e-6), 0.2) / ${REFERENCE_WHITE_NITS.toFixed(1)});
  } else if (u_transfer == 2) {
    lin = pqEotf(rgb) * (10000.0 / ${REFERENCE_WHITE_NITS.toFixed(1)});
  } else {
    lin = pow(max(rgb, 0.0), vec3(2.4));
  }
  if (u_wide == 1) {
    // GLSL matrices are column-major: this is the transpose of the row-major table.
    lin = max(mat3(${[0, 3, 6, 1, 4, 7, 2, 5, 8].map((i) => BT2020_TO_709[i].toFixed(6)).join(', ')}) * lin, 0.0);
  }
  if (u_transfer != 3) {
    float peak = max(lin.r, max(lin.g, lin.b));
    if (peak > ${KNEE.toFixed(2)}) {
      float k = ${KNEE.toFixed(2)};
      float t = (peak - k) / (1.0 - k);
      float tp = (${(HDR_PEAK_NITS / REFERENCE_WHITE_NITS).toFixed(6)} - k) / (1.0 - k);
      float y = min(1.0, k + (1.0 - k) * t * (1.0 + t / (tp * tp)) / (1.0 + t));
      lin *= y / peak;
    }
  }
  lin = clamp(lin, 0.0, 1.0);
  return pow(lin, vec3(1.0 / 2.4));
}
`;
