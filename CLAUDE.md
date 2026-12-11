# Veyra

Electron video editor (Windows, macOS). GPL-3.0. No server: accounts, telemetry and cloud services are out of scope; sync goes through user-owned folders, LAN, packages or the user's own GitHub repo.

## Commands

- `npm run dev`: run with hot reload. `npm run build`: bundle into `out/`.
- `npm run typecheck`, `npm test` (vitest, `tests/`).
- E2E (Playwright drives the built app, `e2e/`): `npm run build && xvfb-run -a -s "-screen 0 1920x1080x24" npx playwright test --trace off`. Needs `ffmpeg` on PATH.
- `electron . --self-test`: hidden window, checks FFmpeg encoders, WebGL2, isolation and H.264 decode, prints JSON, exits 0/1. Install scripts and CI rely on it. `VEYRA_SELF_TEST_SHOT=<png>` also saves a screenshot (CI uploads one per OS as `screenshot-<target>`).
- `node scripts/fetch-ffmpeg.mjs [target]` then `npx electron-builder`: package into `dist/`. FFmpeg sources are in `scripts/ffmpeg-sources.json`.
- `--smoke` exposes `window.__veyra` (store, transports, engine) for test scripts. The app opens on the start screen; the e2e `launch()` helper clicks Create unless given `{ home: true }`.
- `Veyra --uninstall [--purge]`: same as Settings, Uninstall (`src/main/uninstall.ts`); CI uses it on every package.
- `scripts/build-install.sh` / `.ps1`: one-line build from source and install on a user's machine; tested by `build-from-source.yml`.

## Layout

- `src/core`: pure model. Time in flicks (`time.ts`), timeline edits (`timeline.ts`), undo via Immer patches (`history.ts`), effects and params, project serialization.
- `src/engine`: renderer-side media engine. WebGL2 render worker per viewer (`render/`, `gl/`), WebCodecs decode (`decode/`), Web Audio graph (`audio/`), export worker (WebCodecs or FFmpeg pipe), analysis.
- `src/renderer`: React UI. `app/` shell and dialogs, `panels/` (timeline is canvas), `services/` (commands, session/journal, export, share, updates), `state/` (Zustand), `ui/` controls.
- Composite page: `clip.video.comp` is a node graph (`core/comp.ts`; node params are ParamSpecs like effects, so `EffectParam` edits and keyframes them). `Renderer.evalComp` evaluates it at sequence size; its output replaces the clip's picture before the clip's transform, and the Clip node reads the clip's graded, effected picture (`clipPicture`). `panels/Composite.tsx` is the graph and node settings; the viewer shows a node's own image through the worker's `compView`. `TransformOverlay.layerMapping` follows the comp so tracker and transform overlays line up.
- Photo mode: a project with `mode: 'photo'` is one sequence named Canvas whose video tracks are layers (top track = top layer, one clip each, `core/photo.ts`). `App.tsx` swaps in `PhotoWorkspace` (`panels/Layers.tsx`, a still `Viewer`); commands carry `mode: 'photo'` and `inMode()` decides which keys, menus and palette entries apply. Research and plan: `docs/research/photo.md`.
- `src/main`: Electron main. `services/` register IPC in `registry.ts`: project (atomic save, conflict check), media (ffprobe/ffmpeg jobs), package (`.veyrapack` tar + sha256 manifest), share (LAN discovery/transfer, GitHub sync), updater (+ `update-helpers.ts` swap scripts). `protocols.ts` serves `veyra-media://` and `veyra-app://` with COOP/COEP.
- `src/shared`: IPC types, semver. `src/preload`: the `window.veyra` bridge.
- `docs/research/`: competitor and technology research behind design decisions.

## Conventions

- UI: neutral grays, one accent `#F2558E`, white outline marks selection, IBM Plex Sans Condensed, 3 px radius, dense layout. Sentence case; no all-caps, no middle-dot joined strings, no exclamation marks. Errors say what happened and what to do.
- Every control must work end to end. Verify UI changes by launching the app and screenshotting, not only by tests.
- Main imports only `electron` and `node:*`; everything else is bundled, so all npm packages are devDependencies.
- User files are written atomically (`src/main/atomic.ts`).
- No network requests the user didn't ask for: Chromium background services and dictionary downloads are disabled in `src/main/index.ts`. Without a GPU, WebGL falls back to SwiftShader and the UI says so (`services/gpu.ts`).

## Releases

Version in `package.json`, a `## <version>` section in `CHANGELOG.md`, then tag `v<version>` or run `release.yml` from the Actions tab (it creates the tag after packaging passes). `release.yml` packages (via `package.yml`), installs with `install.sh`/`install.ps1`, self-tests, and publishes assets named `Veyra-<v>-mac-<arch>.zip`, `Veyra-<v>-win-x64-setup.exe` plus `SHA256SUMS.txt`; the updater and install scripts depend on those names. macOS builds are ad-hoc signed only (no Apple account, no notarization).
