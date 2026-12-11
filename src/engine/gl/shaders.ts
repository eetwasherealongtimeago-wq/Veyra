/**
 * GLSL ES 3.0 shader library.
 * Conventions: all intermediate textures are premultiplied RGBA, uv.y = 0 is the TOP
 * row of the image (only the final present pass flips for the screen).
 */
import { GLSL_TO_SDR } from '@core/hdr';

const COMMON = `
precision highp float;
precision highp sampler3D;
in vec2 v_uv;
out vec4 o;
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec4 unpremul(vec4 c) { return c.a > 1e-5 ? vec4(c.rgb / c.a, c.a) : vec4(0.0); }
vec3 rgb2hsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  float e = 1.0e-10;
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}
vec3 hsv2rgb(vec3 c) {
  vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
`;

export const FS_COPY = `#version 300 es
${COMMON}
uniform sampler2D u_src;
void main() { o = texture(u_src, v_uv); }`;

/**
 * AI subject mask: keeps the subject, the background, or shows the mask. The mask (red channel,
 * already blurred for feather and choke) is remapped with smoothstep(u_lo, u_hi).
 */
export const FS_MATTE = `#version 300 es
${COMMON}
uniform sampler2D u_src;
uniform sampler2D u_mask;
uniform float u_lo;
uniform float u_hi;
uniform int u_mode;
void main() {
  vec4 c = texture(u_src, v_uv);
  float m = smoothstep(u_lo, u_hi, texture(u_mask, v_uv).r);
  if (u_mode == 2) o = vec4(vec3(m), 1.0);
  else if (u_mode == 1) o = c * (1.0 - m);
  else o = c * m;
}`;

/** Premultiplied → straight alpha, for pixels leaving the engine (PNG, ImageData, FFmpeg rgba). */
export const FS_STRAIGHT = `#version 300 es
${COMMON}
uniform sampler2D u_src;
void main() { o = unpremul(texture(u_src, v_uv)); }`;

/** Upload conversion: straight-alpha source → premultiplied, optional flip for canvas/image sources. */
/** Source import: premultiplies, and converts HDR or BT.2020 video to Rec. 709 SDR (core/hdr.ts). */
export const FS_IMPORT = `#version 300 es
${COMMON}
uniform sampler2D u_src;
uniform int u_premultiplied;
${GLSL_TO_SDR}
void main() {
  vec4 c = texture(u_src, v_uv);
  vec4 p = u_premultiplied == 1 ? c : vec4(c.rgb * c.a, c.a);
  if (u_transfer != 0 && p.a > 0.0) p.rgb = toSdr(p.rgb / p.a) * p.a;
  o = p;
}`;

export const FS_SOLID = `#version 300 es
${COMMON}
uniform vec4 u_color;
void main() { o = vec4(u_color.rgb * u_color.a, u_color.a); }`;

/**
 * Layer composite: samples the source through an inverse transform, crops it, applies
 * opacity and blends it over the backdrop with the selected blend mode.
 */
export const FS_LAYER = `#version 300 es
${COMMON}
uniform sampler2D u_dst;
uniform sampler2D u_src;
uniform mat3 u_inv;      // output pixel (centred, y down) -> source pixel (centred)
uniform vec2 u_outSize;
uniform vec2 u_srcSize;
uniform vec4 u_crop;     // left, top, right, bottom as fractions of the source
uniform float u_opacity;
uniform int u_mode;
uniform float u_feather; // edge feather in source pixels
uniform sampler2D u_mask; // layer mask in output (canvas) space: red = coverage
uniform int u_hasMask;
uniform int u_maskInvert;
uniform float u_maskDensity;

float dodge(float b, float s) { return b <= 0.0 ? 0.0 : s >= 1.0 ? 1.0 : min(1.0, b / (1.0 - s)); }
float burn(float b, float s) { return b >= 1.0 ? 1.0 : s <= 0.0 ? 0.0 : 1.0 - min(1.0, (1.0 - b) / s); }
vec3 blendSep(vec3 b, vec3 s, int m) {
  if (m == 1) return b * s;                                   // multiply
  if (m == 2) return b + s - b * s;                           // screen
  if (m == 3) return mix(2.0 * b * s, 1.0 - 2.0 * (1.0 - b) * (1.0 - s), step(0.5, b)); // overlay
  if (m == 4) {                                               // soft light (W3C)
    vec3 d = mix(sqrt(b), ((16.0 * b - 12.0) * b + 4.0) * b, step(b, vec3(0.25)));
    return mix(b + (2.0 * s - 1.0) * (d - b), b - (1.0 - 2.0 * s) * b * (1.0 - b), step(s, vec3(0.5)));
  }
  if (m == 5) return mix(2.0 * b * s, 1.0 - 2.0 * (1.0 - b) * (1.0 - s), step(0.5, s)); // hard light
  if (m == 6) return min(b, s);
  if (m == 7) return max(b, s);
  if (m == 8) return vec3(dodge(b.r, s.r), dodge(b.g, s.g), dodge(b.b, s.b));
  if (m == 9) return vec3(burn(b.r, s.r), burn(b.g, s.g), burn(b.b, s.b));
  if (m == 10) return abs(b - s);
  if (m == 11) return b + s - 2.0 * b * s;
  if (m == 12) return b + s;           // add (linear dodge)
  if (m == 13) return max(b - s, 0.0); // subtract
  return s;
}
float lum(vec3 c) { return dot(c, vec3(0.3, 0.59, 0.11)); }
vec3 clipColor(vec3 c) {
  float l = lum(c); float n = min(min(c.r, c.g), c.b); float x = max(max(c.r, c.g), c.b);
  if (n < 0.0) c = l + (c - l) * l / max(l - n, 1e-5);
  if (x > 1.0) c = l + (c - l) * (1.0 - l) / max(x - l, 1e-5);
  return c;
}
vec3 setLum(vec3 c, float l) { return clipColor(c + (l - lum(c))); }
float sat(vec3 c) { return max(max(c.r, c.g), c.b) - min(min(c.r, c.g), c.b); }
vec3 setSat(vec3 c, float s) {
  float mx = max(max(c.r, c.g), c.b); float mn = min(min(c.r, c.g), c.b);
  return mx > mn ? (c - mn) * s / (mx - mn) : vec3(0.0);
}
vec3 blendNonSep(vec3 b, vec3 s, int m) {
  if (m == 14) return setLum(setSat(s, sat(b)), lum(b)); // hue
  if (m == 15) return setLum(setSat(b, sat(s)), lum(b)); // saturation
  if (m == 16) return setLum(s, lum(b));                 // color
  return setLum(b, lum(s));                              // luminosity
}

void main() {
  vec2 outPx = v_uv * u_outSize - 0.5 * u_outSize;
  vec3 sp = u_inv * vec3(outPx, 1.0);
  vec2 suv = sp.xy / u_srcSize + 0.5;
  vec4 dst = texture(u_dst, v_uv);
  // crop + antialiased edges
  vec2 lo = vec2(u_crop.x, u_crop.y);
  vec2 hi = vec2(1.0 - u_crop.z, 1.0 - u_crop.w);
  vec2 px = 1.0 / u_srcSize;
  vec2 aa = max(fwidth(suv), px * 0.5) + px * u_feather;
  vec2 inside = smoothstep(lo - aa * 0.5, lo + aa * 0.5, suv) * (1.0 - smoothstep(hi - aa * 0.5, hi + aa * 0.5, suv));
  float cover = inside.x * inside.y;
  float m = 1.0;
  if (u_hasMask == 1) {
    float v = texture(u_mask, v_uv).r;
    if (u_maskInvert == 1) v = 1.0 - v;
    m = 1.0 - u_maskDensity * (1.0 - v);
  }
  vec4 src = texture(u_src, clamp(suv, vec2(0.0), vec2(1.0))) * cover * u_opacity * m;
  if (u_mode == 0) { o = src + dst * (1.0 - src.a); return; }
  vec4 s = unpremul(src); vec4 b = unpremul(dst);
  vec3 B = u_mode >= 14 ? blendNonSep(b.rgb, s.rgb, u_mode) : blendSep(b.rgb, s.rgb, u_mode);
  vec3 rgb = (1.0 - b.a) * src.rgb + (1.0 - s.a) * dst.rgb + s.a * b.a * clamp(B, 0.0, 64.0);
  o = vec4(rgb, s.a + b.a * (1.0 - s.a));
}`;

/** One color-grade node. */
export const FS_GRADE = `#version 300 es
${COMMON}
uniform sampler2D u_src;
uniform sampler2D u_curves;   // 256x1: r,g,b,master
uniform sampler2D u_hcurves;  // 256x1: hueVsSat, hueVsHue, lumVsSat
uniform sampler3D u_lut;
uniform int u_hasCurves;
uniform int u_hasHCurves;
uniform int u_hasLut;
uniform float u_lutSize;
uniform float u_lutMix;
uniform float u_exposure;
uniform float u_contrast;
uniform float u_pivot;
uniform float u_saturation;
uniform float u_vibrance;
uniform vec2 u_wb;            // temperature, tint (-100..100)
uniform vec4 u_tone;          // highlights, shadows, whites, blacks (-100..100)
uniform vec4 u_lift;
uniform vec4 u_gamma;
uniform vec4 u_gain;
uniform vec4 u_offset;
uniform float u_mix;
// qualifier
uniform int u_qual;
uniform vec4 u_qHue;          // centre(0..1), width, soft, invert
uniform vec4 u_qSatLum;       // satLow, satHigh, lumLow, lumHigh
uniform float u_qSoft;
// window
uniform int u_win;            // 0 off, 1 ellipse, 2 rect
uniform vec4 u_winRect;       // cx, cy, w, h  (fractions, centre-relative)
uniform vec3 u_winParams;     // rotation(rad), feather, invert
uniform vec2 u_aspect;        // frame w/h for round ellipses
uniform int u_showMask;

float curve(float x, int ch) {
  return texture(u_curves, vec2(clamp(x, 0.0, 1.0) * (255.0 / 256.0) + 0.5 / 256.0, 0.5))[ch];
}
float hcurve(float x, int ch) {
  return texture(u_hcurves, vec2(fract(x) * (255.0 / 256.0) + 0.5 / 256.0, 0.5))[ch];
}
vec3 applyLut(vec3 c) {
  vec3 uvw = clamp(c, 0.0, 1.0) * ((u_lutSize - 1.0) / u_lutSize) + 0.5 / u_lutSize;
  return texture(u_lut, uvw).rgb;
}
float softRange(float x, float lo, float hi, float soft) {
  return smoothstep(lo - soft, lo + 1e-4, x) * (1.0 - smoothstep(hi - 1e-4, hi + soft, x));
}

void main() {
  vec4 inp = unpremul(texture(u_src, v_uv));
  vec3 c = inp.rgb;
  vec3 orig = c;
  // offset
  c += u_offset.rgb + u_offset.a;
  // exposure (stops, applied in approx. linear light)
  c *= exp2(u_exposure / 2.2);
  // white balance
  float t = u_wb.x / 100.0; float tn = u_wb.y / 100.0;
  c *= vec3(1.0 + 0.2 * t - 0.05 * tn, 1.0 + 0.12 * tn, 1.0 - 0.2 * t - 0.05 * tn);
  // lift / gain (master in .a)
  vec3 lift = u_lift.rgb + u_lift.a;
  vec3 gain = 1.0 + u_gain.rgb + u_gain.a;
  c = c * gain + lift * (1.0 - c);
  // gamma
  vec3 g = 1.0 + u_gamma.rgb + u_gamma.a;
  c = sign(c) * pow(abs(c), 1.0 / max(g, vec3(0.05)));
  // contrast around pivot
  c = (c - u_pivot) * (1.0 + u_contrast / 100.0) + u_pivot;
  // tonal ranges
  float l = luma(clamp(c, 0.0, 1.0));
  float wS = 1.0 - smoothstep(0.0, 0.55, l);
  float wH = smoothstep(0.45, 1.0, l);
  float wB = 1.0 - smoothstep(0.0, 0.25, l);
  float wW = smoothstep(0.75, 1.0, l);
  c += (u_tone.y / 100.0) * 0.25 * wS + (u_tone.x / 100.0) * 0.25 * wH + (u_tone.w / 100.0) * 0.15 * wB + (u_tone.z / 100.0) * 0.15 * wW;
  // saturation + vibrance
  float L = luma(c);
  float s = u_saturation / 100.0;
  float curSat = sat3(c);
  float vib = 1.0 + (u_vibrance / 100.0) * (1.0 - clamp(curSat * 1.5, 0.0, 1.0));
  c = mix(vec3(L), c, s * vib);
  // curves (master then per channel)
  if (u_hasCurves == 1) {
    c = vec3(curve(c.r, 3), curve(c.g, 3), curve(c.b, 3));
    c = vec3(curve(c.r, 0), curve(c.g, 1), curve(c.b, 2));
  }
  if (u_hasHCurves == 1) {
    vec3 hsv = rgb2hsv(clamp(c, 0.0, 1.0));
    float hs = hcurve(hsv.x, 0) * 2.0;      // 0.5 = neutral
    float hh = (hcurve(hsv.x, 1) - 0.5);    // ±0.5 hue turns
    float ls = hcurve(luma(clamp(c, 0.0, 1.0)), 2) * 2.0;
    hsv.x = fract(hsv.x + hh);
    hsv.y = clamp(hsv.y * hs * ls, 0.0, 1.0);
    vec3 over = max(c - 1.0, 0.0);
    c = hsv2rgb(hsv) + over;
  }
  if (u_hasLut == 1) c = mix(c, applyLut(c), u_lutMix);

  // mask: qualifier × window
  float m = 1.0;
  if (u_qual == 1) {
    vec3 hsv = rgb2hsv(clamp(orig, 0.0, 1.0));
    float dh = abs(fract(hsv.x - u_qHue.x + 0.5) - 0.5);
    float hw = u_qHue.y * 0.5;
    float hm = 1.0 - smoothstep(hw, hw + u_qHue.z + 1e-4, dh);
    float sm = softRange(hsv.y, u_qSatLum.x, u_qSatLum.y, u_qSoft);
    float lm = softRange(luma(clamp(orig, 0.0, 1.0)), u_qSatLum.z, u_qSatLum.w, u_qSoft);
    float q = hm * sm * lm;
    m *= u_qHue.w > 0.5 ? 1.0 - q : q;
  }
  if (u_win > 0) {
    vec2 p = v_uv - 0.5 - u_winRect.xy;
    float cr = cos(u_winParams.x), sr = sin(u_winParams.x);
    p = vec2(cr * p.x + sr * p.y * (u_aspect.y / u_aspect.x), -sr * p.x * (u_aspect.x / u_aspect.y) + cr * p.y);
    vec2 h = max(u_winRect.zw * 0.5, vec2(1e-4));
    float d;
    if (u_win == 1) d = length(p / h);
    else { vec2 q2 = abs(p) / h; d = max(q2.x, q2.y); }
    float f = max(u_winParams.y, 1e-3);
    float w = 1.0 - smoothstep(1.0 - f, 1.0 + f, d);
    m *= u_winParams.z > 0.5 ? 1.0 - w : w;
  }
  m *= u_mix;
  if (u_showMask == 1) { o = vec4(vec3(m), 1.0); return; }
  vec3 res = mix(orig, c, m);
  o = vec4(res * inp.a, inp.a);
}`.replace('float curSat = sat3(c);', 'float curSat = max(max(c.r, c.g), c.b) - min(min(c.r, c.g), c.b);');

/** Generic per-pixel effects selected by u_kind. */
export const FS_EFFECT_PIXEL = `#version 300 es
${COMMON}
uniform sampler2D u_src;
uniform int u_kind;
uniform vec4 u_a;
uniform vec4 u_b;
uniform vec4 u_c;
uniform vec2 u_size;
uniform float u_time;

void main() {
  vec2 uv = v_uv;
  if (u_kind == 20) { // pixelate: a.x = block size px
    vec2 bs = max(vec2(u_a.x), vec2(1.0)) / u_size;
    uv = (floor(uv / bs) + 0.5) * bs;
  } else if (u_kind == 21) { // mirror: a.x horizontal, a.y vertical
    if (u_a.x > 0.5 && uv.x > 0.5) uv.x = 1.0 - uv.x;
    if (u_a.y > 0.5 && uv.y > 0.5) uv.y = 1.0 - uv.y;
  } else if (u_kind == 22) { // lens distortion: a.x amount
    vec2 p = uv - 0.5; float r2 = dot(p, p);
    uv = 0.5 + p * (1.0 + u_a.x * r2 * 2.0);
  } else if (u_kind == 23) { // affine warp (stabilize): rows b.xyz, c.xyz on uv - 0.5
    vec2 p = uv - 0.5;
    uv = vec2(dot(u_b.xy, p) + u_b.z, dot(u_c.xy, p) + u_c.z) + 0.5;
  }
  vec4 src = texture(u_src, uv);
  if ((u_kind == 22 || u_kind == 23) && (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0)) src = vec4(0.0);
  vec4 p = unpremul(src);
  vec3 c = p.rgb;
  float a = p.a;
  if (u_kind == 1) { // brightness / contrast: a.x brightness(-100..100) a.y contrast(-100..100)
    c = (c - 0.5) * (1.0 + u_a.y / 100.0) + 0.5 + u_a.x / 200.0;
  } else if (u_kind == 2) { // hue/sat/lightness: a.x hue deg, a.y sat %, a.z lightness
    vec3 hsv = rgb2hsv(clamp(c, 0.0, 1.0));
    hsv.x = fract(hsv.x + u_a.x / 360.0);
    hsv.y = clamp(hsv.y * (1.0 + u_a.y / 100.0), 0.0, 1.0);
    c = hsv2rgb(hsv);
    c = u_a.z >= 0.0 ? mix(c, vec3(1.0), u_a.z / 100.0) : c * (1.0 + u_a.z / 100.0);
  } else if (u_kind == 3) { // black & white: a.x amount, b.rgb weights
    float l = dot(c, u_b.rgb / max(u_b.r + u_b.g + u_b.b, 1e-3));
    c = mix(c, vec3(l), u_a.x / 100.0);
  } else if (u_kind == 4) { // invert: a.x amount
    c = mix(c, 1.0 - c, u_a.x / 100.0);
  } else if (u_kind == 5) { // posterize: a.x levels
    float lv = max(2.0, u_a.x);
    c = floor(c * lv) / (lv - 1.0);
  } else if (u_kind == 6) { // tint: b.rgb black color, c.rgb white color, a.x amount
    float l = luma(c);
    c = mix(c, mix(u_b.rgb, u_c.rgb, l), u_a.x / 100.0);
  } else if (u_kind == 7) { // levels: a = inBlack, inWhite, gamma, _ ; b = outBlack, outWhite
    c = clamp((c - u_a.x) / max(u_a.y - u_a.x, 1e-4), 0.0, 1.0);
    c = pow(c, vec3(1.0 / max(u_a.z, 0.01)));
    c = mix(vec3(u_b.x), vec3(u_b.y), c);
  } else if (u_kind == 8) { // vignette: a.x amount(-100..100), a.y size(0..1), a.z feather(0..1), a.w roundness
    vec2 q = (v_uv - 0.5);
    q.x *= mix(1.0, u_size.x / u_size.y, u_a.w);
    float d = length(q) * 1.4142;
    float v = smoothstep(u_a.y, u_a.y + max(u_a.z, 1e-3), d);
    c = u_a.x >= 0.0 ? c * (1.0 - v * u_a.x / 100.0) : mix(c, vec3(1.0), v * -u_a.x / 100.0);
  } else if (u_kind == 9) { // chroma key: b.rgb key color, a.x similarity, a.y smoothness, a.z spill
    vec3 ycc = mat3(0.2126, -0.1146, 0.5, 0.7152, -0.3854, -0.4542, 0.0722, 0.5, -0.0458) * c;
    vec3 kcc = mat3(0.2126, -0.1146, 0.5, 0.7152, -0.3854, -0.4542, 0.0722, 0.5, -0.0458) * u_b.rgb;
    float d = distance(ycc.yz, kcc.yz);
    float k = smoothstep(u_a.x, u_a.x + max(u_a.y, 1e-3), d);
    a *= k;
    // spill suppression: remove key hue from the remaining edge pixels
    float spill = pow(1.0 - k, 0.5) * u_a.z;
    vec3 kn = normalize(u_b.rgb + 1e-4);
    float amt = max(0.0, dot(c, kn) - luma(c));
    c = mix(c, c - kn * amt + luma(kn) * amt, clamp(spill, 0.0, 1.0));
    if (u_a.w > 0.5) { o = vec4(vec3(a), 1.0); return; }
  } else if (u_kind == 10) { // luma key: a.x threshold, a.y softness, a.z invert
    float l = luma(c);
    float k = smoothstep(u_a.x - u_a.y, u_a.x + u_a.y + 1e-4, l);
    a *= u_a.z > 0.5 ? 1.0 - k : k;
  } else if (u_kind == 11) { // grain: a.x amount, a.y size, a.z color(0..1)
    vec2 g = floor(v_uv * u_size / max(u_a.y, 1.0));
    float t = floor(u_time * 24.0);
    float n = hash(g + t) - 0.5;
    vec3 nc = vec3(hash(g + t + 1.3), hash(g + t + 2.7), hash(g + t + 4.1)) - 0.5;
    c += mix(vec3(n), nc, u_a.z) * u_a.x / 100.0 * 0.35;
  } else if (u_kind == 12) { // opacity/alpha: a.x
    a *= u_a.x / 100.0;
  } else if (u_kind == 13) { // edge feather (alpha vignette): a.x px
    vec2 d = min(v_uv, 1.0 - v_uv) * u_size;
    float f = max(u_a.x, 1.0);
    a *= smoothstep(0.0, f, min(d.x, d.y));
  } else if (u_kind == 14) { // color balance shadows/mids/highlights: a=shadows rgb, b=mids, c=highlights
    float l = luma(c);
    float ws = 1.0 - smoothstep(0.0, 0.5, l);
    float wh = smoothstep(0.5, 1.0, l);
    float wm = 1.0 - ws - wh;
    c += (u_a.rgb * ws + u_b.rgb * wm + u_c.rgb * wh) / 100.0 * 0.3;
  } else if (u_kind == 15) { // sepia: a.x amount
    vec3 s = vec3(dot(c, vec3(0.393, 0.769, 0.189)), dot(c, vec3(0.349, 0.686, 0.168)), dot(c, vec3(0.272, 0.534, 0.131)));
    c = mix(c, s, u_a.x / 100.0);
  } else if (u_kind == 16) { // threshold: a.x level
    c = vec3(step(u_a.x, luma(c)));
  } else if (u_kind == 17) { // fill color: b.rgba color, a.x amount (keeps alpha)
    c = mix(c, u_b.rgb, u_a.x / 100.0);
  }
  o = vec4(c * a, a);
}`;

/** Separable gaussian blur pass. */
export const FS_BLUR = `#version 300 es
${COMMON}
uniform sampler2D u_src;
uniform vec2 u_dir;     // texel step direction (already divided by size)
uniform float u_sigma;  // in texels
uniform int u_taps;
void main() {
  vec4 acc = texture(u_src, v_uv);
  float wsum = 1.0;
  float s2 = 2.0 * u_sigma * u_sigma;
  for (int i = 1; i <= 64; i++) {
    if (i > u_taps) break;
    // linear-sampling trick: sample between texel pairs
    float o1 = float(2 * i - 1);
    float o2 = float(2 * i);
    float w1 = exp(-(o1 * o1) / s2);
    float w2 = exp(-(o2 * o2) / s2);
    float w = w1 + w2;
    float off = (o1 * w1 + o2 * w2) / max(w, 1e-6);
    acc += (texture(u_src, v_uv + u_dir * off) + texture(u_src, v_uv - u_dir * off)) * w;
    wsum += 2.0 * w;
  }
  o = acc / wsum;
}`;

/** Directional / zoom blur. */
export const FS_MOTION_BLUR = `#version 300 es
${COMMON}
uniform sampler2D u_src;
uniform int u_kind;       // 0 directional, 1 radial zoom
uniform vec2 u_vec;       // direction*length in uv, or centre for zoom
uniform float u_amount;
void main() {
  vec4 acc = vec4(0.0);
  const int N = 24;
  for (int i = 0; i < N; i++) {
    float t = float(i) / float(N - 1) - 0.5;
    vec2 uv = u_kind == 0 ? v_uv + u_vec * t : u_vec + (v_uv - u_vec) * (1.0 - u_amount * (t + 0.5));
    acc += texture(u_src, uv);
  }
  o = acc / float(N);
}`;

/** Combine: unsharp mask and glow use the blurred copy. */
export const FS_COMBINE = `#version 300 es
${COMMON}
uniform sampler2D u_src;
uniform sampler2D u_blur;
uniform int u_kind;       // 0 sharpen, 1 glow, 2 drop shadow
uniform vec4 u_a;
uniform vec4 u_color;
uniform vec2 u_offset;    // uv offset for shadow
void main() {
  vec4 s = texture(u_src, v_uv);
  if (u_kind == 0) {
    vec4 b = texture(u_blur, v_uv);
    vec4 r = s + (s - b) * (u_a.x / 100.0) * 2.0;
    o = vec4(clamp(r.rgb, 0.0, max(r.a, 0.0) * 64.0), s.a);
  } else if (u_kind == 1) {
    vec4 b = texture(u_blur, v_uv);
    o = s + vec4(b.rgb * (u_a.x / 100.0) * 2.0, 0.0);
    o.a = max(s.a, min(1.0, o.a));
  } else {
    float sa = texture(u_blur, v_uv - u_offset).a * u_color.a;
    vec4 sh = vec4(u_color.rgb * sa, sa);
    o = s + sh * (1.0 - s.a);
  }
}`;

/** Bright-pass for glow. */
export const FS_BRIGHTPASS = `#version 300 es
${COMMON}
uniform sampler2D u_src;
uniform float u_threshold;
void main() {
  vec4 c = texture(u_src, v_uv);
  float l = luma(c.rgb / max(c.a, 1e-4));
  o = c * smoothstep(u_threshold, u_threshold + 0.1, l);
}`;

/** Transitions between two premultiplied layers. */
export const FS_TRANSITION = `#version 300 es
${COMMON}
uniform sampler2D u_from;
uniform sampler2D u_to;
uniform float u_p;
uniform int u_kind;
uniform vec4 u_color;
uniform float u_soft;
uniform vec2 u_aspect;
void main() {
  float p = clamp(u_p, 0.0, 1.0);
  vec4 a = texture(u_from, v_uv);
  vec4 b = texture(u_to, v_uv);
  if (u_kind == 0) { o = mix(a, b, p); return; }                               // dissolve
  if (u_kind == 1) {                                                             // dip to color
    vec4 col = vec4(u_color.rgb, 1.0);
    o = p < 0.5 ? mix(a, col, p * 2.0) : mix(col, b, (p - 0.5) * 2.0);
    return;
  }
  if (u_kind >= 2 && u_kind <= 5) {                                              // wipes L,R,U,D
    float x = u_kind == 2 ? 1.0 - v_uv.x : u_kind == 3 ? v_uv.x : u_kind == 4 ? 1.0 - v_uv.y : v_uv.y;
    float edge = p * (1.0 + u_soft) - u_soft;
    float m = smoothstep(edge, edge + u_soft + 1e-4, x);
    o = mix(b, a, m);
    return;
  }
  if (u_kind == 6 || u_kind == 7) {                                              // slide in from right / left
    float dir = u_kind == 6 ? 1.0 : -1.0;
    vec2 uvb = v_uv - vec2(dir * (1.0 - p), 0.0);
    vec4 bb = (uvb.x >= 0.0 && uvb.x <= 1.0) ? texture(u_to, uvb) : vec4(0.0);
    o = bb + a * (1.0 - bb.a);
    return;
  }
  if (u_kind == 8) {                                                             // push
    vec2 uva = v_uv + vec2(p, 0.0);
    vec2 uvb = v_uv - vec2(1.0 - p, 0.0);
    o = uva.x <= 1.0 ? texture(u_from, uva) : texture(u_to, uvb);
    return;
  }
  if (u_kind == 9) {                                                             // zoom through
    vec2 c = v_uv - 0.5;
    vec4 za = texture(u_from, 0.5 + c / (1.0 + p * 2.0));
    vec4 zb = texture(u_to, 0.5 + c * (1.0 + (1.0 - p) * 0.5));
    o = mix(za, zb, smoothstep(0.3, 0.7, p));
    return;
  }
  if (u_kind == 10) {                                                            // blur dissolve (mip based)
    float lod = sin(p * 3.14159) * 6.0;
    o = mix(textureLod(u_from, v_uv, lod), textureLod(u_to, v_uv, lod), smoothstep(0.35, 0.65, p));
    return;
  }
  if (u_kind == 11) {                                                            // iris
    vec2 q = (v_uv - 0.5) * u_aspect / max(u_aspect.x, u_aspect.y);
    float r = length(q) / 0.7072;
    float m = smoothstep(p * (1.0 + u_soft) - u_soft, p * (1.0 + u_soft), r);
    o = mix(b, a, m);
    return;
  }
  o = mix(a, b, p);
}`;

/** Final presentation into the viewer canvas (flips Y, letterboxes, checkerboard for alpha). */
export const FS_PRESENT = `#version 300 es
${COMMON}
uniform sampler2D u_src;
uniform vec4 u_rect;        // x, y, w, h of the frame inside the canvas (pixels, y down)
uniform vec2 u_canvas;
uniform vec4 u_bg;
uniform int u_checker;
uniform int u_channel;      // 0 rgb, 1 r, 2 g, 3 b, 4 alpha
uniform int u_zebra;
uniform float u_time;
uniform int u_nearest;      // zoomed in: show whole pixels instead of smoothing between them
void main() {
  vec2 px = vec2(v_uv.x, 1.0 - v_uv.y) * u_canvas;
  vec2 uv = (px - u_rect.xy) / u_rect.zw;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) { o = u_bg; return; }
  vec4 c;
  if (u_nearest == 1) {
    ivec2 ts = textureSize(u_src, 0);
    c = texelFetch(u_src, clamp(ivec2(uv * vec2(ts)), ivec2(0), ts - 1), 0);
  } else c = texture(u_src, uv);
  vec3 base = vec3(0.0);
  if (u_checker == 1) {
    vec2 cell = floor(px / 10.0);
    base = mix(vec3(0.16), vec3(0.24), mod(cell.x + cell.y, 2.0));
  }
  vec3 rgb = c.rgb + base * (1.0 - c.a);
  if (u_channel == 1) rgb = vec3(rgb.r);
  else if (u_channel == 2) rgb = vec3(rgb.g);
  else if (u_channel == 3) rgb = vec3(rgb.b);
  else if (u_channel == 4) rgb = vec3(c.a);
  if (u_zebra == 1 && luma(rgb) > 0.95 && mod(px.x + px.y + u_time * 40.0, 12.0) < 6.0) rgb = mix(rgb, vec3(0.0), 0.6);
  o = vec4(clamp(rgb, 0.0, 1.0), 1.0);
}`;

/**
 * Rec.709 limited-range 4:2:0 for video encoders. Each RGBA8 texel packs four
 * neighbouring samples. Rows [0, H) hold Y. After them come the U rows, then the V
 * rows, two chroma rows per texture row (the texture is exactly 2 × u_qw texels wide),
 * so each plane is one contiguous span. Chroma is sited left (the H.264/HEVC default):
 * a 1-2-1 filter across x and the mean of the two rows across y.
 */
export const FS_YUV420 = `#version 300 es
${COMMON}
uniform sampler2D u_src;
uniform ivec2 u_size;
uniform int u_qw;
vec3 px(int x, int y) {
  return clamp(texelFetch(u_src, clamp(ivec2(x, y), ivec2(0), u_size - 1), 0).rgb, 0.0, 1.0);
}
vec3 chromaRgb(int x, int y) {
  vec3 c = vec3(0.0);
  for (int r = 0; r < 2; r++) c += px(2 * x - 1, 2 * y + r) + 2.0 * px(2 * x, 2 * y + r) + px(2 * x + 1, 2 * y + r);
  return c / 8.0;
}
void main() {
  ivec2 f = ivec2(gl_FragCoord.xy);
  vec4 v;
  if (f.y < u_size.y) {
    for (int k = 0; k < 4; k++) v[k] = (16.0 + 219.0 * luma(px(f.x * 4 + k, f.y))) / 255.0;
  } else {
    int ch = (u_size.y + 1) / 2;
    int q = (f.y - u_size.y) * 2 + (f.x >= u_qw ? 1 : 0);
    bool isU = q < ch;
    int row = isU ? q : q - ch;
    int x0 = (f.x % u_qw) * 4;
    for (int k = 0; k < 4; k++) {
      vec3 c = chromaRgb(x0 + k, row);
      float L = luma(c);
      float d = isU ? (c.b - L) / 1.8556 : (c.r - L) / 1.5748;
      v[k] = (128.0 + 224.0 * d) / 255.0;
    }
  }
  o = v;
}`;

/** Scope point-cloud vertex shader: one point per sample pixel. */
export const VS_SCOPE = `#version 300 es
precision highp float;
uniform sampler2D u_src;
uniform ivec2 u_grid;
uniform vec2 u_out;   // accumulation target size in pixels
uniform int u_kind;   // 0 luma waveform, 1 RGB parade, 2 vectorscope, 3 histogram
uniform int u_comp;   // component for parade/histogram passes
out vec4 v_col;
void main() {
  int id = gl_VertexID;
  ivec2 cell = ivec2(id % u_grid.x, id / u_grid.x);
  vec2 uv = (vec2(cell) + 0.5) / vec2(u_grid);
  // Fetch real pixels: filtering would invent values where regions meet.
  ivec2 ts = textureSize(u_src, 0);
  vec4 c = texelFetch(u_src, min(ivec2(uv * vec2(ts)), ts - 1), 0);
  vec3 rgb = clamp(c.a > 1e-4 ? c.rgb / c.a : vec3(0.0), 0.0, 1.0);
  float L = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
  vec2 pos;
  v_col = vec4(1.0);
  if (u_kind == 0) {
    pos = vec2(uv.x, L);
    v_col = vec4(0.55, 1.0, 0.65, 1.0);
  } else if (u_kind == 1) {
    float v = u_comp == 0 ? rgb.r : u_comp == 1 ? rgb.g : rgb.b;
    pos = vec2((uv.x + float(u_comp)) / 3.0, v);
    v_col = u_comp == 0 ? vec4(1.0, 0.3, 0.3, 1.0) : u_comp == 1 ? vec4(0.3, 1.0, 0.4, 1.0) : vec4(0.35, 0.5, 1.0, 1.0);
  } else if (u_kind == 2) {
    float cb = -0.1146 * rgb.r - 0.3854 * rgb.g + 0.5 * rgb.b;
    float cr = 0.5 * rgb.r - 0.4542 * rgb.g - 0.0458 * rgb.b;
    pos = vec2(cb, cr) * 0.9 + 0.5;
    v_col = vec4(mix(vec3(0.8), rgb * 1.2 + 0.2, 0.7), 1.0);
  } else {
    float v = u_comp == 0 ? rgb.r : u_comp == 1 ? rgb.g : u_comp == 2 ? rgb.b : L;
    pos = vec2(v, float(id % int(u_out.y)) / max(u_out.y - 1.0, 1.0));
    v_col = u_comp == 0 ? vec4(1, 0, 0, 1) : u_comp == 1 ? vec4(0, 1, 0, 1) : u_comp == 2 ? vec4(0, 0, 1, 1) : vec4(1);
  }
  // Land on pixel centres so 0 and 1 stay inside the target.
  pos = (floor(clamp(pos, 0.0, 1.0) * (u_out - 1.0) + 0.5) + 0.5) / u_out;
  gl_Position = vec4(pos * 2.0 - 1.0, 0.0, 1.0);
  gl_PointSize = 1.0;
}`;

export const FS_SCOPE_POINT = `#version 300 es
precision highp float;
in vec4 v_col;
uniform float u_intensity;
out vec4 o;
void main() { o = vec4(v_col.rgb * u_intensity, 1.0); }`;

/** Tone-map the additive scope accumulation into a displayable image. */
export const FS_SCOPE_RESOLVE = `#version 300 es
${COMMON}
uniform sampler2D u_src;
uniform float u_gain;
void main() {
  vec3 c = texture(u_src, v_uv).rgb;
  vec3 m = 1.0 - exp(-c * u_gain);
  o = vec4(m, 1.0);
}`;

/**
 * Place a layer mask in output space: the mask raster covers u_r (x, y, w, h in output uv) and
 * everything outside it shows the layer (white).
 */
export const FS_MASKPLACE = `#version 300 es
${COMMON}
uniform sampler2D u_src;
uniform vec4 u_r;
void main() {
  vec2 uv = (v_uv - u_r.xy) / u_r.zw;
  float v = uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0 ? 1.0 : texture(u_src, uv).r;
  o = vec4(v, v, v, 1.0);
}`;

/** Mix two images by an amount times a mask (adjustment layers with a mask). */
export const FS_MASKMIX = `#version 300 es
${COMMON}
uniform sampler2D u_from;
uniform sampler2D u_to;
uniform sampler2D u_mask;
uniform int u_hasMask;
uniform int u_maskInvert;
uniform float u_maskDensity;
uniform float u_p;
void main() {
  float m = 1.0;
  if (u_hasMask == 1) {
    float v = texture(u_mask, v_uv).r;
    if (u_maskInvert == 1) v = 1.0 - v;
    m = 1.0 - u_maskDensity * (1.0 - v);
  }
  o = mix(texture(u_from, v_uv), texture(u_to, v_uv), u_p * m);
}`;

/**
 * Composite page shape: a rectangle (rounded corners) or ellipse, soft-edged, in output pixels
 * from the frame's centre with y down. Premultiplied color × coverage.
 */
export const FS_COMP_SHAPE = `#version 300 es
${COMMON}
uniform vec2 u_outSize;
uniform vec2 u_center;
uniform vec2 u_half;
uniform float u_rot;
uniform float u_round;
uniform float u_feather;
uniform int u_ellipse;
uniform int u_invert;
uniform vec4 u_color;
void main() {
  vec2 p = v_uv * u_outSize - 0.5 * u_outSize - u_center;
  float c = cos(u_rot);
  float s = sin(u_rot);
  vec2 q = vec2(c * p.x + s * p.y, -s * p.x + c * p.y);
  float d;
  if (u_ellipse == 1) {
    vec2 h = max(u_half, vec2(1e-3));
    float k = length(q / h);
    vec2 g = q / (h * h) / max(k, 1e-5);
    d = (k - 1.0) / max(length(g), 1e-5);
  } else {
    vec2 e = abs(q) - (u_half - vec2(u_round));
    d = length(max(e, 0.0)) + min(max(e.x, e.y), 0.0) - u_round;
  }
  float a = 1.0 - smoothstep(-0.5 * u_feather - 0.75, 0.5 * u_feather + 0.75, d);
  if (u_invert == 1) a = 1.0 - a;
  o = vec4(u_color.rgb * u_color.a, u_color.a) * a;
}`;

/**
 * Composite page masks. The mask value is the mask image's alpha or brightness (premultiplied,
 * so transparent counts as black), optionally inverted. Mode 0 writes the value to every
 * channel (for a merge's mask); mode 1 multiplies the image by it (Matte node).
 */
export const FS_COMP_MASK = `#version 300 es
${COMMON}
uniform sampler2D u_src;
uniform sampler2D u_mask;
uniform int u_channel;
uniform int u_invert;
uniform int u_mode;
void main() {
  vec4 m = texture(u_mask, v_uv);
  float v = clamp(u_channel == 1 ? luma(m.rgb) : m.a, 0.0, 1.0);
  if (u_invert == 1) v = 1.0 - v;
  o = u_mode == 0 ? vec4(v, v, v, 1.0) : texture(u_src, v_uv) * v;
}`;
