# Veyra

A video editor for Windows and macOS: editing, colour, audio, titles and delivery in one workspace. It works offline, needs no account, and keeps your projects in files you own.

## Quick install

**macOS** (Apple Silicon or Intel, macOS 12 or later). Open Terminal and paste:

```sh
curl -fsSL https://github.com/eetwasherealongtimeago-wq/Veyra/releases/latest/download/install.sh | sh
```

**Windows** (10 or 11, 64-bit). Open PowerShell and paste:

```powershell
irm https://github.com/eetwasherealongtimeago-wq/Veyra/releases/latest/download/install.ps1 | iex
```

Veyra opens when the install finishes. After that, start it from Launchpad or Spotlight on a Mac, or from the Start menu on Windows. No administrator password, account or Apple Developer membership is needed. To update, use Settings, Updates inside Veyra, or run the same command again.

### If the install stops

- **`curl: (22) The requested URL returned error: 404`** or **`(404) Not Found`**: no release has been published yet, so there is nothing to download. Check the [releases page](https://github.com/eetwasherealongtimeago-wq/Veyra/releases); to publish one, see [Publishing a release](#publishing-a-release).
- **"checksum mismatch"**: the download was damaged or changed on the way. Nothing was installed; run the command again.
- **Windows says Smart App Control blocked it**: Smart App Control only allows commercially signed apps and has no per-app exception, so Veyra can't run while it's on. The script changes nothing in that case.

### What the install does

Each script downloads the build for your computer from this repository's releases, checks it against the release's `SHA256SUMS.txt`, installs it for your user account only, and runs a hidden start-up check before finishing. macOS installs go in `~/Applications`, Windows installs in `%LOCALAPPDATA%\Programs\Veyra`.

Veyra is not signed with a paid Apple or Microsoft certificate, so the scripts install it in a way that needs no exception from system security:

- **macOS.** Files downloaded by `curl` aren't quarantined, so Gatekeeper has nothing to block. The app is signed ad hoc on your Mac (Apple Silicon requires a signature to run anything; an ad-hoc one needs no developer account). Gatekeeper, SIP and every other setting stay as they are. If you download the zip with a browser instead, macOS will ask you to approve it in System Settings, Privacy & Security.
- **Windows.** Files downloaded by PowerShell carry no "downloaded from the internet" mark, so SmartScreen doesn't prompt.

Options: `sh -s -- --beta` or `--version 1.2.3` on macOS (for example `curl -fsSL …/install.sh | sh -s -- --beta`); `$env:VEYRA_CHANNEL='beta'` or `$env:VEYRA_VERSION='1.2.3'` before the command on Windows.

### Uninstall

In Veyra, open Settings, General and click **Uninstall Veyra**. Veyra quits and removes itself. Tick **Also delete Veyra's settings, caches, crash recovery and version history** to remove everything it stored; leave it off to keep them for a later install. Your projects, media and exports are never touched.

Or from a terminal, with Veyra closed:

```sh
curl -fsSL https://github.com/eetwasherealongtimeago-wq/Veyra/releases/latest/download/install.sh | sh -s -- --uninstall --purge
```

```powershell
$env:VEYRA_UNINSTALL='1'; $env:VEYRA_PURGE='1'; irm https://github.com/eetwasherealongtimeago-wq/Veyra/releases/latest/download/install.ps1 | iex
```

Leave out `--purge` (or `VEYRA_PURGE`) to keep settings and version history. On Windows, Veyra is also listed in Settings, Apps, Installed apps.

### Build it on your computer

To build the latest code yourself instead of downloading a release, paste one line. It downloads the source, builds Veyra on your computer and installs it the same way as above. No Xcode, Visual Studio or administrator rights are needed. If Node.js 22 or later isn't installed, the script downloads Node.js 24 from nodejs.org for the build only and checks it against nodejs.org's checksums. Allow 5 to 15 minutes and about 3 GB of free space while it builds; the build folder is deleted afterwards.

**macOS**, in Terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/eetwasherealongtimeago-wq/Veyra/HEAD/scripts/build-install.sh | sh
```

**Windows**, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/eetwasherealongtimeago-wq/Veyra/HEAD/scripts/build-install.ps1 | iex
```

To build a particular branch, tag or commit, add `-s -- --ref v0.2.0` after `sh` on macOS, or run `$env:VEYRA_REF='v0.2.0'` first on Windows. From a checkout, `sh scripts/build-install.sh` or `.\scripts\build-install.ps1` builds that checkout.

### Updates

Settings, Updates checks this repository's releases (stable, or beta for pre-releases). A download is verified against its published checksum before anything changes; on macOS the new app is also unpacked and signed ad hoc locally. Installing hands over to a small helper that swaps the app after Veyra quits, starts the new version, and puts the previous one back automatically if the new one doesn't start. The previous version is kept so you can switch back from the same screen. Projects, settings and caches live outside the app and are never touched.

## What's in it

- **Edit.** Source and program viewers, a multi-track timeline with insert, overwrite, append, lift and extract, ripple, roll, slip and slide tools, razor, linked audio and video, markers, transitions, titles, colour mattes and adjustment layers. Keyframes on every parameter. Keyboard presets for people coming from Premiere Pro, DaVinci Resolve or Final Cut Pro, and a command palette.
- **Colour.** Serial grade nodes with lift, gamma, gain and offset wheels, curves, hue-versus curves, an HSL qualifier, windows and 3D LUTs, with waveform, parade, vectorscope and histogram scopes. Grading runs in 16-bit float on the GPU.
- **Composite.** A node page for a clip's picture, as in Fusion: lay other media, text, colors and shapes over the clip with Merge nodes and blend modes, mask them with shapes or mattes, add any video effect as a node, and pin graphics to a tracker with Transform nodes. Any node's image can be shown in the viewer.
- **Tracking and stabilization.** Track an object in the viewer and make a title, a clip, a composition node or a Color window follow it. The Stabilize effect smooths camera shake or holds a shot still.
- **AI, on this computer.** Transcription with word-level editing and captions, voice denoise, and subject masks that cut people out of video without a green screen. Models download only when first needed, are shared by video and photo mode, and can be managed and removed in Settings, AI. No account, no subscription, nothing leaves the computer.
- **Photo.** Pick Photo on the start screen for its own workspace: a tool rail with selections, brush, eraser, clone and healing, gradients and fills, painted layers and layer masks, a Develop panel for photographs, image, text, color fill and adjustment layers with blend modes, and the full color grade and every video effect, all in 16-bit float. Photos are `.veyraphoto` files that video projects use directly. Camera raw files open through LibRaw with white balance, exposure, highlight recovery and noise reduction. AI tools: select subject, object select with a hover preview, a remove brush and remove selected area, remove background, 2× and 4× upscaling, noise and compression clean-up, and lens blur from a depth map. Exports PNG with transparency, JPEG or WebP at any scale. See [docs/research/photo.md](docs/research/photo.md) for the plan.
- **Audio.** A mixer with per-track faders, pan, mute and solo, meters, loudness targets, and effects such as EQ, compression, limiting, de-essing, gating, delay and reverb.
- **Effects.** Colour, blur, keying, stylising and distortion effects, blend modes and transforms, all previewed in real time.
- **Media.** Imports what FFmpeg can read. Phone video plays upright, and HDR (HLG, PQ) is converted to SDR so it doesn't look flat. H.264, HEVC and VP9 play through the system's hardware decoders; ProRes, DNxHR and other formats get an optimized copy in the background. That copy is high-quality 8-bit H.264 and exports read from it too, so 10-bit and 4:2:2 precision from those formats isn't preserved yet. Variable-frame-rate phone footage stays in sync. Proxies are optional and exports always use the originals.
- **Deliver.** H.264, HEVC, AV1, VP9, ProRes 422 and 422 HQ, DNxHR HQ, FFV1, WAV and AAC, with a render queue. Every export is checked after it's written (stream layout, duration and decoded frames) and marked Verified, so a broken file is caught before you send it.
- **Never lose work.** Saves are atomic. Every edit is journalled within half a second, so a crash loses nothing; Veyra offers to recover on the next start. Every save is kept in version history, and restoring an earlier version can be undone. Moved or renamed media relinks by content fingerprint.

## Moving projects between computers

No Veyra server is involved in any of these:

- **Synced folder.** Choose your iCloud Drive, Dropbox, OneDrive or Syncthing folder in Settings, Sync. New projects are saved there, Open project lists them, and if another computer saved the same project while it was open here, Veyra asks which version to keep instead of overwriting (the other goes to version history).
- **Package.** Share, Package writes a single `.veyrapack` file, with or without media, to move by USB drive, AirDrop or email. It's a standard tar archive with a SHA-256 for every file; a damaged or half-copied package is refused rather than opened incomplete.
- **Nearby computers.** With local network sharing on, Veyra finds other copies on the same network and sends projects directly. Every transfer has to be accepted on the receiving computer.
- **GitHub (optional).** Sign in with a fine-grained token limited to a private `veyra-projects` repository in your own account. Every upload becomes a commit, so the repository is also a history of the project. Media stays on your devices.

## Privacy

No account, no telemetry, no analytics. Veyra connects to the internet only when you ask it to: checking for updates (also on start-up, which you can turn off), GitHub sync, and your local network when sharing is on.

## Building from source

Requires Node.js 22 or later and FFmpeg on your `PATH` (or set `VEYRA_FFMPEG` and `VEYRA_FFPROBE`).

```sh
npm ci
npm run dev          # run with hot reload
npm test             # unit tests
npm run build && npx playwright test   # end-to-end tests (Linux needs xvfb-run)
node scripts/fetch-ffmpeg.mjs && npm run dist   # packages for this platform into dist/
```

### Publishing a release

Set the version in `package.json` and add a section to `CHANGELOG.md`. Then either push a tag `v<version>`, or open the Actions tab on GitHub, choose release and Run workflow, which creates the tag once the packages pass. The release workflow builds macOS (arm64, x64) and Windows packages, installs each with its install script, runs the app's self-test, and publishes the files with `SHA256SUMS.txt`. A tag with a hyphen (`v0.3.0-beta.1`) is published as a pre-release for the beta channel. If GitHub has no Apple Silicon runner free and the macOS arm64 build sits in the queue, tick **Build the Apple Silicon version on an Intel Mac** under Run workflow: that build is then checked for the right architecture and signature but not started before publishing, and the install script runs its self-test when it's installed.

One-click "Sign in with GitHub" needs an OAuth app: register one (free, with device flow enabled) under your GitHub account's Developer settings and set its client ID as the repository variable `VEYRA_GITHUB_CLIENT_ID`. Without it, sign-in uses a personal access token.

## Licence

GPL-3.0-or-later. Release builds include FFmpeg (GPL); see `LICENSE-ffmpeg.txt` in the app's resources.
