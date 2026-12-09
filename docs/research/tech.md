# Veyra: technical research (Dec 2026)

Status: research notes, checked against npm registry metadata, package sources, GitHub release pages and
web search on 2026-12-09. Items marked **(verify)** could not be confirmed from a primary source and
need a quick test on real hardware. Package versions are from `registry.npmjs.org/<pkg>/latest`.

---

## 1. Electron, WebCodecs, WebGPU

**Versions**
- Latest stable: **Electron 45.6.2** (published 2026-12-08). 45.0.0 shipped 2026-10-21 with **Chromium 156.0.8078.48**, Node **24.22.0**, V8 15.6. 45.x patches moved to later 156 builds (156.0.8078.80 / .109).
- Electron 46 is in beta (`46.0.0-beta.1`). Supported lines: 45, 44 (Chromium 152), 43.
- Electron 45 breaking changes that affect us: 32-bit builds dropped (x64/arm64 only). Sandboxed preloads lost `Buffer`, `events`, `timers` and `url`, so preloads must use polyfills or IPC. ASAR `fs.open` descriptors no longer work with raw-fd consumers, so the FFmpeg binary and models must stay outside the asar. The sync `safeStorage` methods are deprecated (removal in 46).
- `package.json` already pins `electron ^45.6.2`. Good.

**Codecs in Electron** (verified in `electron/build/args/all.gn`: `proprietary_codecs = true`, `ffmpeg_branding = "Chrome"`)
- H.264, AAC and MP3 decode are included (bundled `ffmpeg` shared lib, `is_component_ffmpeg = true`). No flags needed.
- **HEVC decode**: hardware only, with no software fallback in stock Chromium/Electron. Electron ≥22 has it on Windows (D3D11VA; no "HEVC Video Extensions" needed; requires a GPU with HEVC decode) and on macOS ≥11 (VideoToolbox, which falls back to Apple's own software decoder on Macs without hardware support). Profiles: Main, Main10, Main Still. Rext (4:2:2/4:4:4) is partial and depends on the GPU (Apple Silicon: 8–10-bit 4:2:0/4:2:2/4:4:4; NVIDIA Turing–Ada: no 4:2:2; Blackwell: all). HDR PQ, HLG and DV P8.x work. DV P5 does not.
- **HEVC encode (WebCodecs)**: on by default since Chromium 130 on Windows and macOS. Before that it needed `--enable-features=PlatformHEVCEncoderSupport`. Electron ≥33 has it. **Main profile only.** Windows is hardware-only (MediaFoundation). macOS uses VideoToolbox, with a software VT encoder since M131, but that encoder can't do `latencyMode:'realtime'`. Limits: Apple Silicon up to 8192×4352@120; Windows' old 1080p30 cap was removed in M131.
- **H.264 encode**: hardware via MediaFoundation (Windows) and VideoToolbox (macOS). Chromium's software fallback is OpenH264. Electron inherits `rtc_use_h264` from `proprietary_codecs`, so it *should* be present **(verify)** with `VideoEncoder.isConfigSupported({codec:'avc1.640033', hardwareAcceleration:'prefer-software'})`.
- **AV1 encode**: software (libaom) everywhere. Hardware AV1 via MediaFoundation exists in Chromium's source for recent GPUs (RTX 40+, Arc, RDNA3) but isn't documented as default-on **(verify)**. No AV1 hardware encode on Mac. Treat AV1 export as slow and offer the FFmpeg `libsvtav1`/`av1_nvenc`/`av1_amf`/`av1_qsv` path.
- **AAC encode (AudioEncoder)**: platform encoders on Windows and macOS. Linux (dev only) has none. Always feature-detect, and fall back to `@mediabunny/aac-encoder` (WASM libavcodec AAC).
- **Not decodable by WebCodecs in Electron**: ProRes, DNxHD/HR, H.264 High10 or 4:2:2 (XAVC-I/S-I 10-bit; Chromium's bundled ffmpeg is 8-bit 4:2:0 only), MPEG-2, DV, interlaced AVCHD in many cases, and HEVC on GPUs without HEVC. Route these to `@mediabunny/prores` (ProRes) or to FFmpeg proxies (everything else).
- Rule: never hard-code capability. Probe at startup with `VideoDecoder.isConfigSupported(cfg)` and `VideoEncoder.isConfigSupported({...cfg, hardwareAcceleration:'prefer-hardware'})`, and cache the matrix per GPU (`app.getGPUInfo('basic')`).

**WebGPU**
- Follows Chromium defaults: on by default on Windows (D3D12) and macOS (Metal) since Chromium 113. Linux needs flags. It needs a **secure context**: load the UI from a custom scheme registered *before* `app.ready` with
  `protocol.registerSchemesAsPrivileged([{scheme:'veyra', privileges:{standard:true, secure:true, supportFetchAPI:true, stream:true, corsEnabled:true}}])`.
- Electron 45 fixed GPU-process kills when WebGPU falls back to SwiftShader in MSIX apps. Not relevant to NSIS installs.
- HDR output: WebGPU canvas `configure({format:'rgba16float', toneMapping:{mode:'extended'}, colorSpace:'display-p3'|'srgb'})` (Chrome 129+). WebGL2 equivalent: `gl.drawingBufferStorage(gl.RGBA16F, w, h)` (Chrome 122+) plus `drawingBufferColorSpace`.
- SharedArrayBuffer (WASM threads for ProRes, Whisper and RNNoise) requires cross-origin isolation. Have `protocol.handle('veyra', …)` return `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` on every response.

**VideoFrame → GPU (performance notes)**
- Hardware-decoded `VideoFrame`s are GPU-backed (SharedImage). `gl.texImage2D(..., frame)` / `texSubImage2D` and WebGPU `copyExternalImageToTexture({source: frame})` are GPU→GPU copies with YUV→RGB on the GPU, with no CPU readback. Software-decoded frames (AV1 via dav1d, VP9 sw, WASM decoders) are CPU-backed and pay an upload.
- WebGPU `device.importExternalTexture({source: videoFrame})` is the **zero-copy** path. Sample it in WGSL with `texture_external` + `textureSampleBaseClampToEdge`. A VideoFrame-sourced external texture stays valid until the frame is `close()`d (video-element sources expire at the end of the task), and the bind group must be rebuilt every frame.
- WebGL2: allocate once (`texStorage2D`) and update with `texSubImage2D(…, frame)`. Reallocating with `texImage2D` every frame is noticeably slower. Pass the color space explicitly (`gl.unpackColorSpace`) and don't rely on the default sRGB conversion.
- **Close every frame immediately** (`frame.close()` / mediabunny `sample.close()`). Hardware decoders have small output pools (~4–16 surfaces), and leaked frames stall `VideoDecoder` without an error.
- HDR caveat: uploads into WebGL and `importExternalTexture` convert to the destination colour space and may tone-map or clamp PQ/HLG. To get bit-exact 10-bit samples, `frame.copyTo()` the planes (CPU) and do YUV→RGB plus the transfer function in our own shader. Plan HDR grading as phase 2 **(verify current Chromium behaviour)**.

---

## 2. mediabunny (`mediabunny` 1.66.5, **MPL-2.0**, GPL-compatible)

- Pure TypeScript with zero dependencies. Read *and* write: **MP4, MOV (QTFF), WebM, MKV, Ogg, WAVE, MP3, ADTS (AAC), FLAC, MPEG-TS, HLS**. Write also supports CMAF/fragmented MP4. **No AVI, MXF, AIFF or MPEG-PS** (use FFmpeg for those).
- Codecs known to it: video `avc, hevc, vp9, av1, vp8, prores`. Audio `aac, opus, mp3, vorbis, flac, ac3, eac3, dts, truehd`, plus PCM (s16/24/32 LE/BE, f32/f64, u8, s8, ulaw, alaw). Subtitles: `webvtt`.
- Extension packages (all 1.66.5, MPL-2.0, peer-dep `mediabunny`):
  - `@mediabunny/prores`: WASM ProRes **decoder** (TurboRes). Multithreaded when cross-origin isolated.
  - `@mediabunny/aac-encoder`, `@mediabunny/mp3-encoder` (LAME), `@mediabunny/flac-encoder`, `@mediabunny/ac3` (AC-3/E-AC-3 dec+enc).
  - `@mediabunny/server`: polyfills all decoders and encoders in Node through `node-av` 7.1 (MIT bindings around FFmpeg libs, with hardware acceleration). This is a possible in-process alternative to the FFmpeg CLI for a utility process **(evaluate: native addon ABI vs Electron, bundled FFmpeg licence)**.
- `StreamSource` is **deprecated** (renamed `CustomSource`). The other sources are `BlobSource`, `BufferSource`, `UrlSource`, `FilePathSource` (Node), `ReadableStreamSource` and `RangedSource`.
- Timestamps are in **seconds** (float). `sample.microsecondTimestamp` is also available.

```ts
import { Input, ALL_FORMATS, BlobSource, UrlSource, CustomSource, VideoSampleSink,
  AudioBufferSink, EncodedPacketSink, CanvasSink } from 'mediabunny';

// a) Dropped File (Electron File objects are disk-backed and read lazily)
const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
// b) Custom protocol with Range support (preferred for project reopen): protocol.handle must answer 206
const input2 = new Input({ source: new UrlSource('veyra-media://asset/42', { parallelism: 2 }), formats: ALL_FORMATS });
// c) IPC-backed
const input3 = new Input({ formats: ALL_FORMATS, source: new CustomSource({
  getSize: () => window.veyra.fileSize(path),
  read: (start, end) => window.veyra.readRange(path, start, end), // -> Uint8Array | ReadableStream
  prefetchProfile: 'fileSystem', maxCacheSize: 32 << 20 }) });

const dur = await input.computeDuration();
const v = await input.getPrimaryVideoTrack();        // also getTracks()/getVideoTracks()/getAudioTracks()
const codec = await v!.getCodec();                   // 'avc' | 'hevc' | ... | null
const ok = await v!.canDecode();
const cs = await v!.getColorSpace();                 // VideoColorSpaceInit (primaries/transfer/matrix/fullRange)
const stats = await v!.computePacketStats(100);      // { averagePacketRate, averageBitrate, packetCount }
const tags = await input.getMetadataTags();

// Frame-accurate random access (decodes from the previous key frame)
const sink = new VideoSampleSink(v!, { hardwareAcceleration: 'prefer-hardware' });
const s = await sink.getSample(12.345);              // sample covering t, or null
const frame = s!.toVideoFrame(); /* upload */ frame.close(); s!.close();
for await (const smp of sink.samples(10, 20)) { /* playback range */ smp.close(); }
for await (const smp of sink.samplesAtTimestamps([1, 1.04, 1.08])) { smp?.close(); } // thumbnails/filmstrip
const thumbs = new CanvasSink(v!, { width: 160, fit: 'cover', poolSize: 8 });   // returns { canvas, timestamp, duration }

// Audio
const a = await input.getPrimaryAudioTrack();
for await (const { buffer, timestamp } of new AudioBufferSink(a!).buffers(0, 30)) { /* AudioBuffer */ }
// Packet-level (smart rendering / remux without re-encoding)
const pk = new EncodedPacketSink(v!); const key = await pk.getKeyPacket(5, { verifyKeyPackets: true });
```

```ts
import { Output, Mp4OutputFormat, StreamTarget, VideoSampleSource, CanvasSource, AudioBufferSource,
  VideoSample, Quality, canEncodeVideo, getFirstEncodableVideoCodec } from 'mediabunny';

const output = new Output({
  format: new Mp4OutputFormat({ fastStart: 'reserve' }),   // false | 'in-memory' | 'reserve' | 'fragmented'
  target: new StreamTarget(new WritableStream({ write: c => window.veyra.writeAt(outId, c.position, c.data) }),
                           { chunked: true, chunkSize: 16 << 20 }),
});
const video = new VideoSampleSource({ codec: 'hevc', bitrate: new Quality('high'), keyFrameInterval: 2,
  hardwareAcceleration: 'prefer-hardware', bitrateMode: 'variable', latencyMode: 'quality' });
// alternative: new CanvasSource(offscreenCanvas, {...}) then await canvasSource.add(timestamp, duration)
const audio = new AudioBufferSource({ codec: 'aac', bitrate: 192_000 });
output.addVideoTrack(video, { frameRate: 30 }); output.addAudioTrack(audio);
await output.start();
await video.add(new VideoSample(frameOrCanvas, { timestamp: t, duration: 1 / 30 })); // awaiting = backpressure
await audio.add(audioBuffer);
await output.finalize();
```

- Custom coders: extend `CustomVideoDecoder | CustomAudioDecoder | CustomVideoEncoder | CustomAudioEncoder`, implement `static supports(codec, config)`, `init()`, `decode(packet)` / `encode(sample, opts)`, `flush()` and `close()`, emit through `this.onSample(...)` / `this.onPacket(...)`, then call `registerDecoder(MyClass)` / `registerEncoder(MyClass)`. An FFmpeg-sidecar-backed decoder (piping raw frames) could plug in here.
- CSP: mediabunny and its extensions spawn `blob:` workers and need `'wasm-unsafe-eval'`. Allow both, or self-host the worker files (see `globalThis[Symbol.for('@mediabunny/aac-encoder:workerUrl')]`).
- Warning: loading two copies of mediabunny triggers a "loaded twice" error. Dedupe it in Vite.

---

## 3. FFmpeg sidecar binaries

Current FFmpeg: **9.0 "Lei"** (2026-08-04) with 9.0.1. A 9.1 branch is being built by BtbN (`n9.1-16-…`). **8.1 "Hoare"** (2026-03-16) is the previous stable line.

| Source | Platforms | FFmpeg | ffprobe | Licence / notes |
|---|---|---|---|---|
| `ffmpeg-static` 5.3.0 (npm, GPL-3.0+) | win/mac/linux | **6.1.1 only** (`binary-release-tag: b6.1.1`) | separate `ffprobe-*` assets on the same GH release, not in npm | **Stale; don't use.** Underlying builds come from gyan.dev, evermeet, osxexperts and johnvansickle |
| `@ffmpeg-installer/ffmpeg` / `@ffprobe-installer/ffprobe` | — | old (LGPL builds) | — | unmaintained |
| **BtbN/FFmpeg-Builds** (GitHub) | win64, winarm64, linux64, linuxarm64 (**no macOS**) | master, 8.1, 9.1 | yes (in zip) | variants `gpl`, `lgpl`, `nonfree`, `*-shared`. Floating URLs: `https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-n9.1-latest-win64-gpl-9.1.zip` (verified 200), `…/ffmpeg-n9.1-latest-linux64-gpl-9.1.tar.xz`. Keeps 14 dailies plus month-end builds for 2 years, so **pin a dated `autobuild-YYYY-MM-DD-HH-MM` tag + SHA-256** in CI |
| **jellyfin-ffmpeg** portable (GitHub) | `mac64`, `macarm64`, `win64-clang`, `winarm64-clang`, `linux64`, `linuxarm64` | 8.1.3-2 (Nov 2026) | yes | `--enable-gpl --enable-version3`. Fork with about 107 patches. Its Windows/Linux builds link **fdk-aac** through a patch that removes fdk-aac from FFmpeg's `nonfree` list (`0026-remove-fdk-aac-from-nonfree.patch`), which is GPL-questionable, so **don't redistribute its win/linux builds**. Its mac builds exclude fdk-aac and use AudioToolbox instead |
| martin-riedl.de | macOS arm64/x64, Linux | release (8.1.1 seen) + snapshots | yes (separate zips) | GPL static builds. Stable redirect URLs exist **(verify exact path; host unreachable from here)** |
| evermeet.cx | macOS **x64 only** | release | yes | maintainer won't do arm64 builds |
| osxexperts.net | macOS arm64 | release | yes | manual download page, no stable API |

**Recommendation**
- Windows and Linux: **BtbN `gpl` static** (pinned tag + checksum).
- macOS: build our own in GitHub Actions on `macos-15` (arm64) and `macos-15-intel` / `macos-26-intel` (x64). Use static x264, x265, SVT-AV1, opus, lame, vpx, dav1d and zimg, with VideoToolbox and AudioToolbox, and pass `--enable-gpl --enable-version3 --disable-ffplay --disable-doc`. Cache the build (about 20–40 min). Interim option: download the jellyfin `macarm64-gpl`/`mac64-gpl` tarballs (GitHub-hosted, reliable in CI).
- Ship the binaries in `extraResources` (outside the asar). electron-builder/osx-sign ad-hoc-signs nested Mach-O files. List them in `mac.binaries` to be safe.

**Encoder/feature availability** (`ffmpeg -hide_banner -encoders`, to be checked in CI with a smoke test)
- Always built in (native FFmpeg): `prores_ks`, `prores_aw`, `dnxhd` (DNxHD + DNxHR profiles), `aac`, `pcm_*`, `flac`, `mjpeg`, `ffv1`. Native `opus` is experimental, so use `libopus`.
- BtbN gpl (scripts.d confirms): `libx264`, `libx265`, `libsvtav1`, `libaom`, `librav1e`, `libvvenc`, `libvpx`, `libopus`, `libmp3lame`, `libvorbis`, `libdav1d`, `libzimg`, `libplacebo`, `libvmaf`, `librubberband`, `libvidstab`, `libass`, and the **whisper filter** (`50-whisper.sh`). Hardware: **NVENC** (`h264_nvenc`, `hevc_nvenc`, `av1_nvenc` via ffnvcodec), **AMF** (`h264_amf`, `hevc_amf`, `av1_amf`), **QSV** (`h264_qsv`, … via oneVPL), **Media Foundation** (`h264_mf`, `hevc_mf`), plus D3D11VA/D3D12VA/Vulkan hwaccel. No fdk-aac in `gpl`.
- macOS builds: `h264_videotoolbox`, `hevc_videotoolbox`, `prores_videotoolbox`, `aac_at`, plus the libraries above. `*_nvenc`/`*_amf`/`*_qsv` don't exist on Mac.
- Useful filters: `scdet`, `select='gt(scene,0.3)'`, `ebur128=peak=true`, `loudnorm` (2-pass), `arnndn`, `afftdn`, `anlmdn`, `zscale`/`tonemap`/`libplacebo`, `lut3d=file.cube`, `whisper`.

---

## 4. electron-builder (26.18.0; electron-updater 6.8.11)

Facts from `app-builder-lib` 26.18.0 `macOptions.d.ts`:
- `mac.identity`: **not set** means search the keychain; if nothing is found, signing is skipped with *no automatic ad-hoc fallback*, and the unsigned arm64 app won't launch. **`null` means skip signing entirely.** **`"-"` means explicit ad-hoc signing.**
- Ad-hoc signing with `hardenedRuntime: true` (the default) means library validation rejects Electron's pre-signed frameworks. Set **`hardenedRuntime: false`** (the hardened runtime only matters for notarisation), or add the `com.apple.security.cs.disable-library-validation` entitlement.

```yaml
# electron-builder.yml
appId: org.veyra.app
productName: Veyra
publish: null                      # also run `electron-builder --publish never`: no latest*.yml or GitHub upload
asar: true
extraResources: [{ from: "vendor/ffmpeg/${os}-${arch}", to: "ffmpeg" }]
mac:
  target:
    - { target: dmg, arch: [arm64, x64] }
    - { target: zip, arch: [arm64, x64] }   # zip is what the custom updater downloads
  identity: "-"                    # ad-hoc
  hardenedRuntime: false
  gatekeeperAssess: false
  notarize: false
  binaries: ["Contents/Resources/ffmpeg/ffmpeg", "Contents/Resources/ffmpeg/ffprobe"]
  minimumSystemVersion: "12.0"
  artifactName: "${productName}-${version}-mac-${arch}.${ext}"
  extendInfo:
    NSLocalNetworkUsageDescription: "Veyra discovers your other devices on the local network."
    NSBonjourServices: ["_veyra._tcp"]
dmg: { sign: false, writeUpdateInfo: false }
win:
  target: [{ target: nsis, arch: [x64] }]
  signAndEditExecutable: true      # still edits the exe resources (icon, version) without a cert
  verifyUpdateCodeSignature: false
  artifactName: "${productName}-${version}-win-${arch}-setup.${ext}"
nsis:
  oneClick: true                   # default
  perMachine: false                # default: per-user, installs to %LOCALAPPDATA%\Programs\veyra
  allowElevation: false
  packElevateHelper: false         # elevate.exe only needed for per-machine updates
  differentialPackage: false       # no .blockmap
  deleteAppDataOnUninstall: false
  runAfterFinish: true
```

- Per-arch builds: `electron-builder --mac --arm64` on `macos-15` and `--x64` on `macos-15-intel` (cross-building x64 on arm64 also works if there are no native modules). Runners: `macos-13` was retired 2025-12-04 and `macos-14` on 2026-11-02. `macos-latest` is now macOS 26. `macos-15-intel` and `macos-26-intel` are the x64 labels; `macos-15-intel` is the *last* x86 image line, retired around Aug–Fall 2027.
- Custom Windows updater: download `…-setup.exe` with Node `https` (no MOTW), then
  `spawn(exe, ['/S', '--updated', '--force-run'], {detached:true, stdio:'ignore'}).unref(); app.quit()`.
  These are the flags electron-updater's `NsisUpdater.doInstall` passes: `--updated` keeps app data and skips shortcut churn, `/S` is NSIS silent, and `--force-run` relaunches after a silent install. `/currentuser` and `/allusers` force the install mode. The oneClick installer closes the running app itself, but quit first to avoid file locks.
- electron-updater is not needed. Its macOS path uses Squirrel.Mac (`autoUpdater`), which **requires a Developer ID signature**, so we need a custom updater on Mac regardless. On Windows its signature check runs only if `publisherName` is set in `app-update.yml`.
- Optional: `electronFuses` config (e.g. `enableEmbeddedAsarIntegrityValidation`, `onlyLoadAppFromAsar`). Fuses are applied before signing, which is fine with ad-hoc signing.

---

## 5. macOS Gatekeeper without a Developer ID (Sequoia 15 / Tahoe 26)

- **Quarantine is opt-in per writing app.** Browsers, Mail, AirDrop and Messages add `com.apple.quarantine`. **`curl`, `scp`, `git` and plain file writes do not.** Apple DTS itself recommends curl for getting test builds onto a machine without quarantine. Archive Utility propagates quarantine to extracted files; `ditto -x -k` and Node unzip libraries don't add it.
- **Node `https` + `fs` downloads from inside Veyra are *not* quarantined.** Electron's Info.plist has no `LSFileQuarantineEnabled` (checked `shell/browser/resources/mac/Info.plist`). Electron `DownloadItem` (`will-download`) behaviour is unconfirmed, and the `gatemaker` npm package exists precisely to add quarantine to Electron downloads, which implies they aren't quarantined by default **(verify with `xattr -l`)**. Use Node/`net` for updater downloads either way.
- **Apple Silicon** runs no unsigned native code. An **ad-hoc signature is sufficient** when the file isn't quarantined: Gatekeeper's first-launch assessment only applies to quarantined items. Broken signatures are always blocked, so re-sign after *any* bundle modification: `codesign --force --deep --sign - Veyra.app`. (`--deep` is deprecated for real signing but fine for ad-hoc.)
- If the user downloads the dmg/zip with a browser, the app is quarantined. In Sequoia 15+ the **Control-click → Open bypass is gone**. The user must try to open the app, then go to **System Settings → Privacy & Security → "Open Anyway"** (available for about an hour after the attempt) and enter an admin password. Cleanest documented alternative: `xattr -dr com.apple.quarantine /Applications/Veyra.app` (only our app). `spctl --master-disable` plus "Anywhere" only allows un-notarised *signed* apps and is not needed.
- **Recommended install path:** a `curl -fsSL https://…/install.sh | sh` script. It downloads the per-arch zip with curl, unzips it with `ditto -x -k`, moves the app to `~/Applications/Veyra.app` (no admin rights needed), runs `codesign --verify --deep --strict` as a sanity check, and opens the app. No quarantine is involved and there is no Gatekeeper prompt.
- **Self-update gotchas**
  - Never overwrite files inside the running bundle. Modified pages of signed Mach-O files can get the process SIGKILLed (code signature invalid). Instead, download and unzip to a temp dir on the same volume (e.g. `~/Applications/.veyra-update/Veyra.app`), verify it, quit, and have a detached `/bin/sh` helper wait for the PID, `mv` the old bundle aside, `mv` the new one in (an atomic rename), then `open` it.
  - **App Management TCC** (Ventura+) blocks apps from modifying *other* apps' bundles. Self-replacement by the same app is generally allowed, and ad-hoc apps have no Team ID for cross-app rules. Test this on 15/26 **(verify)**. If it is blocked, the user grants permission in System Settings → Privacy & Security → App Management. No API exists to request it.
  - **Ad-hoc identity changes every build.** The designated requirement is the cdhash, so after each update macOS forgets TCC grants (microphone, camera, screen recording, Files & Folders, Local Network). Keychain items (Electron `safeStorage` "Veyra Safe Storage") prompt again or become inaccessible. **Don't rely on `safeStorage` for the GitHub token persistence across updates** (or accept a re-login). Document the re-prompts.
  - Quarantined apps launched from Downloads run under **App Translocation** (a read-only random path), so self-update can't work. Detect `/AppTranslocation/` in `app.getAppPath()` and tell the user to move the app.

---

## 6. Windows: MOTW, SmartScreen, Smart App Control

- `Invoke-WebRequest`/`irm` (PowerShell 5.1 and 7) and `curl.exe` **do not write `Zone.Identifier`** (community-confirmed; no official Microsoft doc). Browsers, Outlook and Teams do. Run `Unblock-File path` to remove the ADS, or check for it with `Get-Item path -Stream Zone.Identifier`.
- **SmartScreen AppRep** only evaluates files carrying MOTW, at ShellExecute time. An unsigned installer downloaded with `irm` and started from PowerShell shows **no SmartScreen dialog**. Browser downloads show "Windows protected your PC → More info → Run anyway".
- Installer one-liner: `irm https://…/install.ps1 | iex`. Set `$ProgressPreference='SilentlyContinue'` (5.1's progress bar makes `iwr` about 10× slower), download with `Invoke-WebRequest -OutFile`, then `Start-Process $exe -ArgumentList '/S' -Wait`. Per-user NSIS needs no UAC prompt.
- **Risk: Smart App Control (SAC).** When SAC is *On*, unsigned binaries (installer, `Veyra.exe`, `ffmpeg.exe`) without cloud reputation are **blocked regardless of MOTW**, with no per-app override. SAC is on only for some clean installs. Since KB5083769 (Apr 2026) / 25H2, admins can toggle it back on. Defender heuristics also sometimes flag unsigned NSIS stubs.
  - **Mitigation:** apply to **SignPath Foundation** (free OV signing for OSI-licensed OSS, built from GitHub Actions; the publisher shows as "SignPath Foundation"; needs MFA, a code-signing policy page and per-release approval). Azure Artifact Signing is the paid alternative.
- Windows Defender Firewall prompts the first time Veyra listens on a TCP port or UDP 5353 for LAN discovery. Per-user installs can't pre-create rules. Prefer outbound-initiated connections where possible.

---

## 7. Local speech-to-text (text-based editing)

| Option | Licence | GPU | Word timestamps | Notes |
|---|---|---|---|---|
| **whisper.cpp CLI sidecar** (v1.9.6, Nov 2026) | MIT (models MIT) | Metal (mac, default), Vulkan (`-DGGML_VULKAN=1`) / CPU on Windows, CoreML optional | yes: `-ojf` (JSON with per-token `t0/t1`), `-ml 1 -sow` (word-split segments), `--dtw large.v3.turbo` (better token timing) | Built-in VAD (`--vad -vm ggml-silero-*.bin`). Build in CI with cmake (`whisper-cli`). We control flags; no Node ABI issues |
| transformers.js (`@huggingface/transformers` 4.3.2) | Apache-2.0 | WebGPU (renderer), WASM, onnxruntime-node | `return_timestamps:'word'` (needs `*_timestamped` ONNX exports with cross-attentions) | Easiest integration. **Open v4 bug #1590**: WebGPU fp16 encoder gives degraded segments and timestamps for `whisper-large-v3-turbo_timestamped`; the workaround (fp32 encoder) is about 2.5 GB. Small models (`onnx-community/whisper-base`, `-small`, `Xenova/whisper-tiny.en`) work |
| sherpa-onnx-node 2.0.4 | Apache-2.0 | CPU (CoreML/DirectML options) | yes (Whisper, Parakeet TDT, SenseVoice) | Prebuilt for win-x64 and darwin-x64/arm64. NVIDIA **Parakeet-TDT-0.6B v2/v3** (CC-BY-4.0) is fast and accurate with native word timestamps (v3: 25 European languages) |
| FFmpeg `whisper` filter (FFmpeg ≥8.0, in BtbN builds) | MIT lib + GPL build | GPU via whisper.cpp | segment-level only (`max_len`) | `-af "whisper=model=ggml-base.en.bin:language=auto:format=json:destination=out.json"`. Good for captions, too coarse for word editing |
| Node addons (`@fugood/whisper.node`, `whisper-cpp-node`, `smart-whisper`, `@kutalia/whisper-node-addon`) | MIT | varies | varies | Prebuild coverage and maintenance vary; not worth the native-module ABI coupling |

**Recommendation: a whisper.cpp `whisper-cli` sidecar** built in our CI (Metal on mac; Vulkan + CPU fallback on Windows; same release pipeline as FFmpeg). Steps:
1. FFmpeg extracts 16 kHz mono PCM (`-ar 16000 -ac 1 -f wav`).
2. Run `whisper-cli -m ggml-large-v3-turbo-q5_0.bin -f in.wav -ojf -of out --dtw large.v3.turbo --vad -vm ggml-silero-v5.1.2.bin -l auto -pp`.
3. Parse the tokens into words.

- Models download on demand from Hugging Face `ggerganov/whisper.cpp`. Approximate sizes: tiny 75 MB, base 142 MB, small 466 MB, medium 1.5 GB, large-v3-turbo 1.6 GB (q5_0 ≈ 550 MB), large-v3 2.9 GB.
- Default to `base`/`small` on CPU-only machines and `large-v3-turbo` on Apple Silicon or Vulkan GPUs.
- Keep transformers.js (WebGPU, `whisper-base`) as a zero-install fallback, and consider sherpa-onnx + Parakeet for English/EU speed.

---

## 8. LAN discovery/transfer; GitHub sign-in

**mDNS / DNS-SD**
- **`bonjour-service` 1.4.4** (MIT, TypeScript rewrite of `bonjour`, last release 2026-07-28; deps `multicast-dns` and `fast-deep-equal`) handles both **publish and browse**: `new Bonjour().publish({name, type:'veyra', port, txt})` and `.find({type:'veyra'}, cb)`. Run it in the main or a utility process.
- `@homebridge/ciao` 1.4.2 (MIT, active Dec 2026) is RFC 6762/6763-compliant but **advertise-only (no browsing)**. `multicast-dns` 7.2.5 (2022) is the low-level fallback.
- Transfer: a plain HTTPS/HTTP server on an ephemeral port. Pair devices with a short code or QR and pin a self-signed certificate fingerprint from the TXT record, then stream files with Range/resume.
- Gotchas:
  - macOS 15+ **Local Network privacy** prompt. Add `NSLocalNetworkUsageDescription` and `NSBonjourServices` (`_veyra._tcp`). The grant resets on each ad-hoc update (section 5).
  - Windows Firewall prompt on first listen.
  - Multiple NICs/VPNs: bind to the right interfaces.
  - Port 5353 conflicts with OS responders (bonjour-service uses `reuseAddr`).

**GitHub "sign in" for private-repo sync: device flow**
- Flow (no client secret; enable "Device Flow" in the app settings first):
  1. `POST https://github.com/login/device/code` with `client_id` (and `scope` for OAuth Apps). Send `Accept: application/json`. The response is `{device_code, user_code, verification_uri: https://github.com/login/device, expires_in: 900, interval: 5}`.
  2. Poll `POST https://github.com/login/oauth/access_token` with `client_id`, `device_code` and `grant_type=urn:ietf:params:oauth:grant-type:device_code`.
  3. Handle the errors `authorization_pending`, `slow_down` (add 5 s to the interval), `expired_token`, `access_denied`, `incorrect_device_code` and `device_flow_disabled`.
  - Library: `@octokit/auth-oauth-device` (needs `clientId` only).
- **OAuth App**: client_id only. Private repo contents need the **`repo`** scope, which grants full access to *all* the user's private repos (there's no narrower classic scope), and tokens don't expire.
- **Preferred: a GitHub App with Device Flow enabled.**
  - Fine-grained permissions: **Contents: Read & write** (Metadata: read is implicit). The user installs the app on *only* the sync repo.
  - User tokens expire after 8 h, and refresh tokens last 6 months. **Refreshing a device-flow token doesn't require `client_secret`.** Refresh tokens rotate on use.
  - Embedding the public client_id in GPL source is fine.
  - Use the Contents API (`PUT /repos/{o}/{r}/contents/{path}`, 100 MB file limit) or Git Data API for small JSON/project files. Use Git LFS or Releases for media; don't sync media through the Contents API.

---

## 9. Colour management in WebGL2/WebGPU

- **OpenColorIO** (BSD-3-Clause, v2.5.x) has **no official JS/WASM build**. OpenRV-Web ships its own OCIO-in-WASM pipeline (third-party), and `ocio-rs` (Rust port) can emit WGSL.
- **Practical path: bake OCIO at build time.** OCIO's `GpuLanguage` includes **`GPU_LANGUAGE_GLSL_ES_3_0`** (= WebGL2), as confirmed in `OpenColorTypes.h`. A Python build script using `pip install opencolorio` generates the shader text plus LUT textures for a fixed set of transforms, which we ship as assets:
  ```py
  cfg = OCIO.Config.CreateFromBuiltinConfig("studio-config-latest")   # ACES 2.0 configs in OCIO ≥2.4
  gpu = cfg.getProcessor("ACEScg", "sRGB - Display", "ACES 2.0 - SDR 100 nits (Rec.709)", OCIO.TRANSFORM_DIR_FORWARD).getDefaultGPUProcessor()
  d = OCIO.GpuShaderDesc.CreateShaderDesc(language=OCIO.GPU_LANGUAGE_GLSL_ES_3_0, functionName="ocioDisplay")
  gpu.extractGpuShaderInfo(d); open("aces_srgb.glsl","w").write(d.getShaderText())  # + d.get3DTextures(), d.getUniforms()
  ```
  Port the GLSL to WGSL later with naga/tint, or use `ocio-rs`.
- **Hand-written shader transforms** (exact formulas are public in ITU specs):
  - YCbCr→RGB: Kr/Kb are BT.601 (0.299/0.114), BT.709 (0.2126/0.0722) and BT.2020-NCL (0.2627/0.0593). Handle limited vs full range (Y 16–235, C 16–240 at 8-bit; ×4 at 10-bit).
  - Transfer functions: sRGB (IEC 61966-2-1), BT.709 OETF / BT.1886 EOTF (γ 2.4), **PQ ST 2084 / BT.2100**: m1=2610/16384, m2=2523/4096·128, c1=3424/4096, c2=2413/4096·32, c3=2392/4096·32, 10 000 cd/m². **HLG BT.2100**: a=0.17883277, b=0.28466892, c=0.55991073, plus the HLG OOTF γ=1.2 at 1000 nits.
  - Gamut: BT.709↔BT.2020 matrix (BT.2087), with Display-P3 via XYZ.
  - HDR→SDR tone mapping: **BT.2390 EETF** (ITU-R Report BT.2390).
  - Reference implementations: **libplacebo** GLSL (LGPL-2.1+, GPL-compatible), **colour-science** (BSD-3, Python, for test vectors), Chromium `gfx::ColorTransform` (BSD).
- **ACES**: ACES 2.0 reference CTL lives at `github.com/aces-aswf/aces-core` (Apache-2.0, GPL-3 compatible). The easiest route is OCIO-baked shaders. Use ACEScct as the grading working space and ACEScg as the linear compositing space.
- **.cube LUTs** (Adobe/Resolve spec): parse `LUT_3D_SIZE`, `DOMAIN_MIN`/`DOMAIN_MAX` and `TITLE`. Data order is **red fastest**.
  - Upload as WebGL2 `TEXTURE_3D` `RGBA16F`, which is filterable in core WebGL2. `RGB32F` linear filtering needs `OES_texture_float_linear`.
  - Sample at `(c*(N-1)+0.5)/N` for correct texel centres.
  - Use hardware trilinear for preview and **tetrahedral** interpolation for export quality. Support 1D `LUT_1D_SIZE` too. FFmpeg `lut3d=file.cube:interp=tetrahedral` serves as a reference.
- Pipeline: decode to linear scene-referred floats (`RGBA16F` render targets; WebGL2 needs `EXT_color_buffer_float`), composite in linear Rec.709/ACEScg, apply the display transform last. Export encodes to the target space and tags `colr`/VUI. mediabunny passes `VideoColorSpaceInit` through to the encoder config.

---

## 10. Reusable GPL-compatible libraries

| Need | Pick | Licence | Notes |
|---|---|---|---|
| Timeline UI | **Build our own** (DOM/canvas + `@tanstack/react-virtual` 3.14, pointer events, or `@dnd-kit/core` 6.3 for drag and drop); reference `@xzdarcy/react-timeline-editor` 1.0.0 | MIT | Pro NLE needs (ripple/roll/slip/slide, magnetic snapping, thousands of clips) outgrow generic timelines. `animation-timeline-js` 2.3.5 (MIT, canvas, 2024) is another reference. OpenCut (MIT) is mid-rewrite to a Rust core, so use it as a reference only |
| Waveform peaks | Our own Worker: mediabunny `AudioSampleSink` → min/max per bucket, multi-resolution (256/1024/4096 spp), cached to disk | — | `@waveform-playlist/webaudio-peaks` 12.0.4 (MIT, Dec 2026) is drop-in. BBC `audiowaveform` (GPL-3 CLI), `waveform-data`/`peaks.js` (LGPL-3.0) are format and UI references. `wavesurfer.js` 8.1.2 (BSD-3) suits audio-only panels |
| Loudness (EBU R128 / BS.1770) | Offline: FFmpeg `ebur128=peak=true` / `loudnorm` (ground truth) + `ebur128-wasm` 3.0.0 (Apache-2.0, Rust `ebur128` crate, last release 2022). Real-time: own AudioWorklet (K-weighting biquads, 400 ms/3 s windows, gating) | Apache-2.0 | `@audio/loudness` 1.4.0 (MIT, BS.1770-4 + true peak, new in 2026, low adoption) is worth a look. Validate against EBU Tech 3341/3342 test signals |
| Noise reduction | Real-time: **RNNoise** via `@sapphi-red/web-noise-suppressor` 0.4.2 (MIT; RNNoise, Speex and noise-gate AudioWorklets) or `@shiguredo/rnnoise-wasm` (Apache-2.0). Render: FFmpeg `arnndn`/`afftdn`/`anlmdn` | MIT/BSD-3 | RNNoise runs at 48 kHz in 480-sample frames. DeepFilterNet3 (MIT/Apache) gives better quality; WASM builds exist (`deepfilternet3-noise-filter`, LiveKit-oriented) |
| Motion tracking | `@techstark/opencv-js` 5.0.0-release.1 (Apache-2.0, about 10 MB WASM): `goodFeaturesToTrack` + `calcOpticalFlowPyrLK`, `matchTemplate`, `CamShift` | Apache-2.0 | KCF/CSRT trackers are in opencv_contrib and not in the default opencv.js, so a custom build is needed. `@mediapipe/tasks-vision` 1.3.0 (Apache-2.0) covers face/pose/object detection and segmentation (auto-reframe, background removal) |
| Scene-cut detection | FFmpeg `scdet=threshold=10` (logs `lavfi.scd.time`) or `select='gt(scene,0.3)',metadata=print`. GPU-native: downscale to 64×36 in WebGL, HSV histogram delta (PySceneDetect `ContentDetector` algorithm, BSD-3) | — | Run during import as a background job |

**Licence notes for GPL-3.0:**
- Compatible: MIT, BSD, ISC, Apache-2.0 (GPL-3 only, not GPL-2-only), MPL-2.0 (via the §3.3 secondary licence), LGPL-2.1+/3.0 and CC-BY-4.0 (model weights).
- Avoid: fdk-aac; `remotion` core ("SEE LICENSE IN LICENSE.md", a company licence); any `nonfree` FFmpeg build.

---

## Contradictions or risks vs the assumed stack
1. **Unsigned on Windows is not "just SmartScreen".** Smart App Control blocks unsigned EXEs outright where it's enabled. Plan for SignPath Foundation (free OSS signing) even without Apple membership.
2. **Ad-hoc macOS updates reset TCC and Keychain trust** on every version (cdhash-based identity). Expect re-prompts for microphone, Local Network and folder access, and don't store long-lived secrets via `safeStorage`.
3. **`ffmpeg-static` is stuck at FFmpeg 6.1.1.** Use BtbN (win/linux) and our own or jellyfin builds (mac). No single maintained GPL source covers win + mac + linux cleanly, and jellyfin's win/linux builds include fdk-aac.
4. **WebCodecs HEVC encode is Main-only and hardware-dependent on Windows. AV1 hardware encode isn't dependable.** 10-bit/4:2:2 H.264, ProRes, DNx, MPEG-2 and DV decode are absent, so the FFmpeg sidecar is a core path (proxies, mezzanine export), not an edge case. mediabunny's ProRes WASM decoder narrows the gap.
5. HDR in WebGL with VideoFrame uploads may be tone-mapped or clamped by Chromium. True HDR grading likely needs WebGPU + rgba16float + manual plane handling. Schedule it after the WebGL2 SDR pipeline.
6. `electron-updater` on macOS can't work without Developer ID (Squirrel.Mac), which confirms the custom-updater decision. On Windows, reuse NSIS's `/S --updated --force-run` contract.

## Sources (primary where possible)
- npm registry JSON for every package/version above. Package sources inspected: `mediabunny@1.66.5` (`src/*.ts`), `app-builder-lib@26.18.0` (`macOptions.d.ts`, `nsisOptions.d.ts`, NSIS templates), `electron-updater@6.8.11` (`NsisUpdater.js`), `@huggingface/transformers@4.3.2`.
- Electron 45 release notes: github.com/electron/electron/releases/tag/v45.0.0. Electron build args and Info.plist: raw.githubusercontent.com/electron/electron/main/{build/args/all.gn, shell/browser/resources/mac/Info.plist}.
- HEVC status: github.com/StaZhu/enable-chromium-hevc-hardware-decoding.
- Chrome WebGPU: developer.chrome.com/blog/new-in-webgpu-116 (VideoFrame external textures), -129 (HDR toneMapping). Intent to Ship WebGL drawingBufferStorage (M122).
- FFmpeg: github.com/BtbN/FFmpeg-Builds (README, scripts.d, releases), github.com/jellyfin/jellyfin-ffmpeg (releases, builder/scripts.d, debian/patches/series), FFmpeg `configure`/`doc/filters.texi` (master), eugeneware/ffmpeg-static releases. FFmpeg 9.0: phoronix.com/news/FFmpeg-9.0-Released.
- whisper.cpp README/CLI README (ggml-org/whisper.cpp, v1.9.6). transformers.js issue #1590.
- OpenColorIO `include/OpenColorIO/OpenColorTypes.h`; ACES: github.com/aces-aswf/aces-core.
- Gatekeeper/quarantine: Apple DTS forum thread 706442 ("Resolving Trusted Execution Problems"), eclecticlight.co (2024-08-10 Sequoia Gatekeeper; 2026-08-11 non-notarised code on Tahoe), Apple support mh40616. App Management: developer.apple.com/forums/thread/715220.
- MOTW: learn.microsoft.com Invoke-WebRequest/Unblock-File, textslashplain.com (MOTW; 2026-04-28 Smart App Control), support.microsoft.com Smart App Control FAQ. SignPath: signpath.org/terms.
- GitHub device flow / GitHub App token refresh: docs.github.com (authorizing-oauth-apps#device-flow; refreshing-user-access-tokens). Runner images: github.blog changelog 2025-09-19, 2026-02-26, 2026-10-01.
