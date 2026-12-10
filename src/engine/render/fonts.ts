/**
 * Fonts for titles. Workers don't see the page's @font-face rules, so the bundled
 * IBM Plex families are registered on the worker's own FontFaceSet. The page registers
 * them too, to measure titles the same way (TransformOverlay).
 */
import f0 from '@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-300-normal.woff2?url';
import f1 from '@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff2?url';
import f2 from '@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-italic.woff2?url';
import f3 from '@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-500-normal.woff2?url';
import f4 from '@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-600-normal.woff2?url';
import f5 from '@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-700-normal.woff2?url';
import f6 from '@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-700-italic.woff2?url';
import f7 from '@fontsource/ibm-plex-sans-condensed/files/ibm-plex-sans-condensed-latin-400-normal.woff2?url';
import f8 from '@fontsource/ibm-plex-sans-condensed/files/ibm-plex-sans-condensed-latin-500-normal.woff2?url';
import f9 from '@fontsource/ibm-plex-sans-condensed/files/ibm-plex-sans-condensed-latin-600-normal.woff2?url';
import f10 from '@fontsource/ibm-plex-sans-condensed/files/ibm-plex-sans-condensed-latin-700-normal.woff2?url';
import f11 from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-400-normal.woff2?url';
import f12 from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-400-italic.woff2?url';
import f13 from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-600-normal.woff2?url';
import f14 from '@fontsource/ibm-plex-serif/files/ibm-plex-serif-latin-700-normal.woff2?url';
import f15 from '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2?url';
import f16 from '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-600-normal.woff2?url';

const FACES: [string, string, string, string][] = [
  ['IBM Plex Sans', f0, '300', 'normal'],
  ['IBM Plex Sans', f1, '400', 'normal'],
  ['IBM Plex Sans', f2, '400', 'italic'],
  ['IBM Plex Sans', f3, '500', 'normal'],
  ['IBM Plex Sans', f4, '600', 'normal'],
  ['IBM Plex Sans', f5, '700', 'normal'],
  ['IBM Plex Sans', f6, '700', 'italic'],
  ['IBM Plex Sans Condensed', f7, '400', 'normal'],
  ['IBM Plex Sans Condensed', f8, '500', 'normal'],
  ['IBM Plex Sans Condensed', f9, '600', 'normal'],
  ['IBM Plex Sans Condensed', f10, '700', 'normal'],
  ['IBM Plex Serif', f11, '400', 'normal'],
  ['IBM Plex Serif', f12, '400', 'italic'],
  ['IBM Plex Serif', f13, '600', 'normal'],
  ['IBM Plex Serif', f14, '700', 'normal'],
  ['IBM Plex Mono', f15, '400', 'normal'],
  ['IBM Plex Mono', f16, '600', 'normal'],
];

let loading: Promise<void> | null = null;
export function loadTitleFonts(): Promise<void> {
  return (loading ??= (async () => {
    const set = (self as unknown as { fonts?: FontFaceSet }).fonts ?? (typeof document !== 'undefined' ? document.fonts : undefined);
    if (!set) return;
    await Promise.all(
      FACES.map(async ([family, url, weight, style]) => {
        try {
          const face = new FontFace(family, `url(${url})`, { weight, style });
          await face.load();
          set.add(face);
        } catch {
          /* fall back to system fonts */
        }
      }),
    );
  })());
}
