import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';

/**
 * ONNX Runtime points at its 27 MB WebAssembly file next to itself, so Vite would copy it into
 * the app. Veyra downloads it on demand instead (src/main/services/ai.ts) and passes its path in
 * ort.env.wasm.wasmPaths, so drop the reference to keep the installer small.
 */
const noBundledOrtWasm = (): Plugin => ({
  name: 'veyra-no-bundled-ort-wasm',
  enforce: 'pre',
  transform(code, id) {
    if (!/onnxruntime-web[\\/]dist[\\/].*\.mjs$/.test(id)) return null;
    const out = code.replace(/new URL\((["'])(ort-wasm[\w.-]*\.wasm)\1,\s*import\.meta\.url\)/g, 'new URL($1$2$1, "veyra-app://ort-not-bundled/")');
    return out === code ? null : { code: out, map: null };
  },
});

const alias = {
  '@core': resolve(import.meta.dirname, 'src/core'),
  '@shared': resolve(import.meta.dirname, 'src/shared'),
  '@engine': resolve(import.meta.dirname, 'src/engine'),
  '@renderer': resolve(import.meta.dirname, 'src/renderer'),
};

export default defineConfig({
  main: {
    resolve: { alias },
    // Optional OAuth app client id for one-click GitHub sign-in (set as a CI variable for releases).
    define: { __VEYRA_GITHUB_CLIENT_ID__: JSON.stringify(process.env.VEYRA_GITHUB_CLIENT_ID ?? '') },
    build: {
      outDir: 'out/main',
      rollupOptions: { input: { index: resolve(import.meta.dirname, 'src/main/index.ts') } },
    },
  },
  preload: {
    resolve: { alias },
    build: {
      outDir: 'out/preload',
      externalizeDeps: false,
      rollupOptions: {
        input: { index: resolve(import.meta.dirname, 'src/preload/index.ts') },
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    root: resolve(import.meta.dirname, 'src/renderer'),
    resolve: { alias },
    plugins: [react(), noBundledOrtWasm()],
    worker: { format: 'es', plugins: () => [noBundledOrtWasm()] },
    build: {
      outDir: 'out/renderer',
      target: 'esnext',
      rollupOptions: { input: { index: resolve(import.meta.dirname, 'src/renderer/index.html') } },
    },
  },
});
