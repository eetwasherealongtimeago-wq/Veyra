/**
 * Colour strings as stored in projects: #rgb, #rgba, #rrggbb, #rrggbbaa, rgb()/rgba(),
 * 'transparent' or ''. The UI shows and writes hex; alpha travels in the last two digits.
 */
export interface RGBA {
  /** 0 to 255 */
  r: number;
  g: number;
  b: number;
  /** 0 to 1 */
  a: number;
}

/** Parse a stored colour; empty and 'transparent' are fully transparent black, unknown text is null. */
export function parseColor(s: string | null | undefined): RGBA | null {
  const v = (s ?? '').trim().toLowerCase();
  if (v === '' || v === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(v);
  if (hex) {
    const h = hex[1].length <= 4 ? [...hex[1]].map((x) => x + x).join('') : hex[1];
    const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
    return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) / 255 : 1 };
  }
  const fn = /^rgba?\(([^)]*)\)$/.exec(v);
  if (fn) {
    const p = fn[1].split(/[\s,/]+/).filter(Boolean);
    if (p.length < 3 || p.length > 4) return null;
    const ch = (x: string) => Math.min(255, Math.max(0, x.endsWith('%') ? parseFloat(x) * 2.55 : parseFloat(x)));
    const a = p[3] === undefined ? 1 : Math.min(1, Math.max(0, p[3].endsWith('%') ? parseFloat(p[3]) / 100 : parseFloat(p[3])));
    const c = { r: ch(p[0]), g: ch(p[1]), b: ch(p[2]), a };
    return Object.values(c).some(Number.isNaN) ? null : c;
  }
  return null;
}

/** '#rrggbb', or '#rrggbbaa' when not opaque. */
export function toHex({ r, g, b, a }: RGBA): string {
  const h = (x: number) => Math.round(Math.min(255, Math.max(0, x))).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}${a >= 1 ? '' : h(a * 255)}`;
}

/** Whether drawing this colour would show anything. Unrecognised text counts as visible. */
export function isVisibleColor(s: string | null | undefined): boolean {
  return (parseColor(s)?.a ?? 1) > 0;
}
