# Veyra Product Research: Premiere vs. Resolve (state as of Dec 2026)

Scope: the current releases of Adobe Premiere (renamed from "Premiere Pro" with v26.0) and DaVinci Resolve 21.x, plus ideas from Final Cut Pro, Kdenlive, Shotcut and CapCut. Output: a feature inventory, user pain points, prioritized Veyra design decisions, and shortcut conventions.

Method note: the sandbox could not fetch `helpx.adobe.com` or `blackmagicdesign.com` directly. Facts come from search-indexed release notes, press coverage (PetaPixel, NoFilmSchool, Newsshooter, RedShark, CineD, ProVideo Coalition, DPReview), Adobe Community and Blackmagic forum threads, and Puget Systems. Forum complaints are anecdotal and self-selected, but they recur. Verify version-specific details before quoting them publicly.

## 0. Version baseline

| Product | Current (Dec 2026) | Model | Notable recent milestones |
|---|---|---|---|
| Adobe Premiere | 27.0 (Nov 2026, MAX) | Subscription (CC Pro / Premiere single app) + generative credits | 25.0 Properties panel; 25.2 Generative Extend GA + Media Intelligence search; 26.0 (Jan 2026) rename + Object Mask; 27.0 Color Mode replaces Lumetri panel, AI Assistant, Generative Media tool, Separate Crosstalk; Intel Macs dropped |
| DaVinci Resolve | 21.2.1 (Dec 2, 2026) | Free + Studio one-time ~$295 | 19 IntelliTrack/UltraNR/text-based editing; 20 (May 2025) IntelliScript, SmartSwitch, keyframe curve editor; 21 (Jun 2026) Photo page, IntelliSearch, CineFocus, OGraf/Lottie; 21.1 AI assistant integration; 21.2 M5 perf, Gen 6 LUTs |
| Final Cut Pro | 12.x (12.0 Jan 2026) | One-time Mac App Store, also in Apple Creator Studio subscription | Transcript Search, Visual Search, Beat Detection (12.0); Magnetic Mask (11) |
| Kdenlive | 25.12 / 26.x | GPL, free | Local Whisper STT, SAM2 object masks (25.04), OTIO export, new docking system (25.12) |
| Shotcut | 26.11 (Nov 2026) | GPL, free | HW decode (26.1), HDR + experimental OFX/VST2 (26.6), stock "Elements" (26.7), auto ducking (26.9), Audio Mixing Assistant (26.11) |
| CapCut desktop | rolling | Freemium, aggressive Pro gating | Auto captions/styles, templates, AI cutout; paywall creep and ToS controversy |

## 1. Feature inventory

### 1.1 Media management / ingest
| Area | Premiere | Resolve | Worth borrowing elsewhere |
|---|---|---|---|
| Ingest | Media Browser; ingest settings (copy/transcode/create proxies) through Media Encoder | Media page; Clone tool with checksum-verified offload; Media Storage browser | Shotcut: no import step, drag file straight to timeline |
| Organization | Bins, labels, metadata, Productions (multi-project shared bins) | Media Pool, Smart Bins, Power Bins (cross-project), keywords, clip attributes | FCP: keyword collections, smart collections, favorite/reject ranges, roles |
| Search | Media Intelligence + Search panel: natural-language visual/transcript search (25.2), across open projects (25.6) | IntelliSearch: search media by content (21), Slate ID reads slates (21, Studio) | FCP 12 Visual Search + Transcript Search (Apple silicon only) |
| Relink | Link Media dialog; "Relink others automatically"; Offline All | Relink selected clips / Relink to folder; Change source folder | none notable |
| Project storage | Single `.prproj` file (gzipped XML) + auto-save copies | Project Library (database: disk/PostgreSQL/Blackmagic Cloud); `.drp` export; `.dra` archive | Kdenlive/Shotcut: open MLT XML project files |

### 1.2 Editing and trimming tools
| Area | Premiere | Resolve |
|---|---|---|
| Core edits | Insert/overwrite, 3/4-point, source patching, replace, fit-to-fill (via edit overlay), match frame | Insert, overwrite, replace, fit-to-fill, place on top, append, ripple overwrite, close-up (Cut page), Source Tape and Sync Bin (Cut) |
| Trim | Ripple/roll/slip/slide/rate-stretch tools; Trim Monitor; Q/W ripple trim to playhead; "Ripple Edit Live Feedback" (beta Jul 2025, default later; off-switch only arrived in 26.5/27.0 after complaints) | Trim mode (T), dynamic JKL trim, slip/slide, asymmetric trim; Cut page "safe trimming" mode guards against accidental overwrites (20) |
| Retime | Speed/Duration, time remapping, Optical Flow; Generative Extend adds frames at head or tail (26.2) | Retime controls/curves, Speed Warp (AI frame interpolation), 4-point Bezier retime (21) |
| Keyframing | Effect Controls mini-timeline; Properties panel (25.0) edits multiple clips at once | Keyframe curve editor in a timeline drawer (20); Fusion effect params keyframable from Edit/Cut curves (21) |
| Text-based | Transcript panel: delete or extract words, filler-word ("uh/um") detection in 18+ languages | Text-based editing on timeline (19); IntelliScript builds a timeline from a script with alternate takes on extra tracks (20); IntelliCut removes silences (20) |

### 1.3 Timeline UX
- Premiere: track-based; sequence tabs with label colors (25.3); Sequence Index panel listing every clip (26.2); rounded-corner clip redesign (25.1); nests; adjustment layers; source-patching and track-targeting UI; "Live Ripple" visual feedback.
- Resolve: track-based Edit page plus the separate "Cut" page (dual-timeline, aimed at fast/FCP-like work); compound clips, Fusion clips, multiple timelines in tabs, stacked timelines, track/clip colors, vertical-video layouts (20); Fairlight track folders (21).
- FCP: trackless Magnetic Timeline, connected clips, storylines, auditions (alternate takes in one slot), roles drive audio lanes and stems.
- CapCut: single main track + overlay tracks, auto-snap, very short learning curve; keyframe easing presets.

### 1.4 Multicam
- Premiere: multicam source sequences synced by timecode, audio or markers; angle switching in Program monitor; audio-follows-video option. Users keep requesting robust multi-layer audio sync since PluralEyes died. MAX 2026 coverage mentions AI camera sync, but its scope is unconfirmed.
- Resolve: multicam clips (sync by TC/audio/in-out), live angle switching on Edit/Cut; AI Multicam SmartSwitch cuts angles by active speaker (20). Known gap: Fairlight's handling of multiple audio tracks inside multicam clips (Larry Jordan).

### 1.5 Audio
| Area | Premiere | Resolve (Fairlight) |
|---|---|---|
| Model | Essential Sound (tag Dialogue/Music/SFX/Ambience then one-click repair/loudness), Audio Track Mixer with submixes, clip mixer; deeper work round-trips to Audition | Full DAW page: buses, sends, ADR tool, 6-band clip EQ on Cut/Edit/Fairlight (21), immersive (Atmos/ambisonics up to 7th order in 21.2.1), track folders (21) |
| AI | Enhance Speech, Auto Ducking (Music/Ambience tagged only; voice-vs-voice not supported), Remix (retimes music), audio category auto-tagging; Enhance Audio improved and Separate Crosstalk (2 speakers + ambience, 1 credit/sec) in 27.0 | Voice Isolation, Dialogue Leveler, Dialogue Separator (19), Music Remixer (19), Ducker, AI Audio Assistant auto-mix (20), VoiceConvert (20), IntelliCut checkerboard by speaker and ADR cue generation (20), Detect Music Beats (20), Fairlight Animator (audio drives Fusion animation, 21) |
| Live waveform | Live waveform editing (25.4) | Native |

### 1.6 Color
| Area | Premiere | Resolve |
|---|---|---|
| Grading UI | 27.0 Color Mode: a separate grading mode with HUD scopes per control and "teach as you work" controls; the Lumetri panel is retired, but the Lumetri effect remains for legacy grades. Colorists object that nodes and lift/gamma/gain wheels are absent | Color page: node graph (serial/parallel/layer), primaries (wheels, log wheels, HDR zones), curves, qualifiers (HSL/RGB/3D), Power Windows + tracker, Magic Mask v2, Color Warper/Chroma Warp (20), ColorSlice (19), layer-list node view + 8-layer stacks (21), gallery/stills, groups, shot match, versions |
| Color management | Wide-gamut working-space presets (25.2), better log/wide-gamut handling and grade-matching GPU thumbnails (26.0); users still call wide-gamut tone mapping "unusable compared to Resolve" | RCM / DaVinci Wide Gamut Intermediate, ACES (improved in 21), CSTs, Adobe RGB (21), HDR monitoring controls (21), Gen 6 LUTs (21.2), Dolby Vision/HDR10+ (Studio) |
| Scopes | Lumetri Scopes (waveform, parade, vectorscope, histogram) | Waveform, parade, vectorscope, histogram, CIE chromaticity; up to 4 scopes; HDR nit scale |
| Masking | Object Mask: hover and click, AI tracking (26.0); shape masks with add/subtract/intersect (26.0/26.2) | Magic Mask (Studio), Power Windows, IntelliTrack (19, Studio), Depth Map, Relight, Face Refinement, CineFocus refocus (21, Studio) |

### 1.7 Compositing, Fusion, motion-graphics templates
- Premiere: Essential Graphics plus MOGRT templates built in After Effects (Dynamic Link); 90+ GPU effects/transitions from the Film Impact acquisition (25.5); Multi Transitions (25.4). Heavy MOGRT timelines are a known cause of export failures.
- Resolve: Fusion page with a full node compositor (3D, particles, planar/camera tracker, Set Extender AI). 21 adds 70+ Krokodove graphics, 100+ motion-graphics tools, OGraf (EBU HTML graphics standard) and Lottie support, and a Macro Editor that publishes effects to the Edit page. Fusion is powerful but alien to editors (see 2.2).
- Takeaway: Resolve 21 adopting OGraf and Lottie confirms open web-tech graphics as the direction. Veyra's Electron/Chromium stack has a native advantage here.

### 1.8 Titles, text, captions
- Premiere: Text panel and Essential Graphics; captions from Speech to Text with styles; caption translation into 27+ languages (25.2); single-word synced captions (26.3).
- Resolve: Text+ (Fusion), multi-layer text; subtitle tracks; Animated Subtitles (20); transcription in 60+ languages (20).
- CapCut: best-in-class animated caption styles and templates, which drives the short-form creator market.

### 1.9 Transitions and effects
- Premiere: Mercury GPU effects, Film Impact transitions, Warp Stabilizer, Morph Cut, Lumetri effect; legacy effects mixed with new GPU ones.
- Resolve: Resolve FX (Studio-gated: noise reduction, UltraNR, Speed Warp, SuperScale, Face Refinement, Relight, UltraSharpen, Motion Deblur), OFX plugin support, Fusion templates.
- Shotcut 26.6 and Kdenlive (roadmap) are adding OpenFX: OFX is the plugin standard to support.

### 1.10 AI feature matrix
| Capability | Premiere | Resolve | Gate |
|---|---|---|---|
| Transcription / captions / text-based edit | Yes (+translation) | Yes (60+ langs; speaker ID Studio) | Resolve speaker detection: Studio |
| Semantic media search | Media Intelligence (25.2) | IntelliSearch (21) | Resolve: likely Studio |
| Auto reframe | Auto Reframe Sequence | Smart Reframe | Resolve: Studio |
| Scene/cut detection | Scene Edit Detection | Scene Cut Detection | |
| Voice isolation / cleanup | Enhance Speech/Enhance Audio, Separate Crosstalk | Voice Isolation, Dialogue Separator | Premiere Crosstalk: credits; Resolve: Studio |
| Object masking | Object Mask (26.0) | Magic Mask v2 | Resolve: Studio |
| Generative extend/fill/remove | Generative Extend, Generative Remove (beta), Generative Media tool (video/image/music/SFX; partner models Google/Kling/Runway/Luma) | Set Extender (20) | Premiere: generative credits |
| Assembly / agents | AI Assistant panel (27.0, burns credits with no estimate shown before a prompt runs); local MCP for Claude/ChatGPT announced for early 2027 | IntelliScript, SmartSwitch, Audio Assistant; AI assistant integration (21.1-21.2.1: organize, transcribe, remove silence) | |
| Restoration | n/a natively | UltraNR, SuperScale, Speed Warp, Motion Deblur, de-aging/blemish (21) | Studio |

### 1.11 Export / delivery
- Premiere: Export mode (single deliverable, quick); Media Encoder queue for batch and watch folders; HW H.264/HEVC encode; ProRes/DNx; captions sidecar/burn-in; Frame.io publish.
- Resolve: Deliver page render queue (multiple jobs, per-clip renders, IMF/DCP in Studio), Quick Export, render-in-place, smart cache reuse; distributed rendering (Studio). Multiple jobs can be queued and run with one click.
- FCP: Compressor-integrated share destinations and roles-based stems. Shotcut: export metadata and cover art.

### 1.12 Collaboration / sharing
- Premiere: Team Projects (cloud, all CC plans), Productions (shared local/SAN projects with locking), Frame.io V4 panel with access controls (25.6); Frame.io bundled with CC Pro.
- Resolve: multi-user via shared Project Library (PostgreSQL or Blackmagic Cloud, Project Server free); automatic bin/timeline locks, "accept updates" for timeline changes; Blackmagic Cloud media sync; Photo page joins collaboration (21); marker PDF export (21.1).

### 1.13 Proxies, optimized media, performance
- Premiere: proxies attached to master clips (ingest or Create Proxies), toggle button; media cache (peak files, conformed audio, indexes); preview renders; HW decode (Quick Sync/NVDEC/VideoToolbox) for H.264/HEVC including 10-bit 4:2:2 on NVIDIA Blackwell (26.2); dropped OpenCL 1.x (25.6) and Intel Macs (27.0).
- Resolve: four overlapping concepts: Proxy media (portable files), Optimized media (internal, not exportable, location tied to cache), Render cache (Smart/User), and Timeline proxy resolution. Free version: single GPU, UHD 60p cap, no HW H.264/H.265 10-bit decode on most platforms, and no H.264/H.265/AAC at all on Linux free (AAC missing on Linux even in Studio). 21.2: 5x faster effects on M5 Pro/Max.

### 1.14 Customization
- Premiere: fully dockable panels, unlimited saved workspaces, keyboard editor (Ctrl/Cmd+Alt/Opt+K) with Avid/FCP presets, UXP panel extensions and scripting.
- Resolve: fixed page layouts with limited panel toggling (a "locked-down UI" is a top complaint), Workspace presets, keyboard editor with Premiere/FCP/Avid/Pro Tools presets, Python/Lua scripting API (Studio for external scripting), control panels per page.

## 2. User complaints and weaknesses

### 2.1 Premiere
1. **Crashes and regressions after updates.** Recurring Adobe Community threads report crashes "every few clicks" with Sony/iPhone H.264/H.265 across v25.1 to 25.6, "constant crashes despite paid subscription" (Dec 2025), and M4 Max running worse than an M1 Pro on 25.x. In Premiere 27 on new macOS, the timeline degrades over a session. The usual workaround is rolling back a version, which signals regression-prone releases.
2. **Project corruption.** "The project appears to be damaged" errors where every auto-save is also corrupt, because auto-save copies the already-broken state (2025 threads, including betas). Users manually bisect auto-saves or rebuild through XML or After Effects import.
3. **Media offline and relink pain.** Relinks don't persist after save/reopen. Proxies "randomly unattach". Proxy relink fails on audio-channel mismatch even for proxies Premiere made itself. "Relink others automatically" fails on 1,500 clips with matching names (26.3, Jul 2026). Productions are called "absolutely unreliable". Community advice is "never click Offline All".
4. **Export failures with useless errors.** "Error compiling movie", "Error code 3: Unknown error", GPU accelerated-renderer errors (-1609629690/-1609629695), 52 GB memory spikes, and MOGRT-heavy timelines failing with errors that point at the wrong file. Users bisect timelines by hand.
5. **Disk bloat.** Media cache and peak files land on the system drive despite preferences (70 GB+ reports), and the settings sometimes reset.
6. **Subscription and AI-credit fatigue.** In May 2025 All Apps became CC Pro at about +$10/mo; the cheaper Standard plan cut credits from 1,000 to 25. Separate Crosstalk costs 1 credit per second. The AI Assistant burns credits without an estimate. Some regions report roughly 50% increases.
7. **Color depth.** Lumetri is a single fixed stack with no nodes and weak qualifiers, and clipped highlights can't be recovered downstream. 27.0 Color Mode is beta-quality by Adobe's own advice ("don't do client work"), drops lift/gamma/gain wheels, and has small wheels with wasted space.
8. **Forced behavior changes.** Live Ripple Edit feedback changed muscle memory with no off-switch for months. A 26.0.1 text-based-editing regression broke ripple delete.
9. **Collaboration reliability.** Team Projects stuck in "Updating" loops, empty "Resolve Conflicts" dialogs, endless sequence copies, and reports that it only works for small projects.
10. **Audio gaps.** Essential Sound is shallow (real mixing goes to Audition), auto-ducking can't duck voice against voice, and multi-track OBS files land with tracks one frame off (2026).

### 2.2 DaVinci Resolve
1. **Stability per release.** Forum threads include "DaVinci Resolve 20 Unusable", crashes moving color-wheel or transform sliders, crashes while relinking in bins, and 21.0 shipping with 10+ known issues that "felt like a beta". Resolve 21 beta lost timeline data after save.
2. **Opaque database model.** Projects live in a Project Library DB, not files. A crash during save can corrupt `Project.db`. Failed library upgrades can make every project unreachable. Library backups fail with generic errors, and network-library backup isn't possible in-app. Projects opened in 21.2 can't be reopened in 20.3.2 (one-way upgrades). Recovery vendors exist for this.
3. **Free-version codec walls.** Hardware decode of H.264/H.265 (especially 10-bit 4:2:2 camera and phone files) is Studio-only. Free users see "media offline" or audio-only on 10-bit 4:2:2. Linux free has no H.264/H.265, and no AAC even on Studio. Users pre-transcode with FFmpeg or Shutter Encoder.
4. **"Your GPU memory is full."** A long-running modal error that halts work. Fixes include switching CUDA/OpenCL/Metal and lowering timeline resolution, and sometimes nothing works.
5. **Page-based, locked UI.** Context switching between Edit, Fusion, Color and Fairlight. The Cut page duplicates the Edit page, and many pros disable it ("unusable beyond 4-5 tracks"). Shortcuts differ between pages. Free-form docking and custom workspaces are limited, and control surfaces only work on some pages. The UI is often called "confusing to learn".
6. **Fusion complexity.** Node-only workflow for simple titles; "the most unstable, twisted and difficult to use" page (forum). Editors avoid it for lower-thirds. 21 finally exposes Fusion params in Edit-page curves.
7. **Fairlight gaps.** Multicam multi-track audio, missing basics (fill L/R, soft clip) per long-standing threads, and switchers calling it "infuriatingly buggy and slow".
8. **Proxy, optimized media and cache confusion.** Four concepts for one goal. Optimized media is non-portable and its location is forced. Old caches are never cleaned up automatically.
9. **Studio paywall for AI.** Magic Mask, Smart Reframe, Voice Isolation, UltraNR, SuperScale, IntelliTrack, CineFocus and noise reduction are all Studio. That is fair one-time pricing, but it means free users hit walls.
10. **Editing depth.** Forum users say it has "nowhere near the range of editing tools and keyboard shortcuts of Avid or Premiere".

### 2.3 Shared pain (both apps)
- **Variable-frame-rate phone/OBS footage drifts out of sync** in both apps ("Premiere cannot handle VFR properly"). The standard advice is to transcode to CFR in HandBrake or Shutter Encoder first.
- **Upgrade anxiety.** Users keep old versions installed because projects upgrade one-way and new builds regress.
- **Blocking operations:** audio conforming, indexing, analysis, and AI jobs that lock the UI.

### 2.4 Others
- FCP: Mac-only; the magnetic timeline is polarizing for track-based editors; the subscription bundle (Creator Studio) raises lock-in worries; Visual Search misses some instances.
- Kdenlive: the 25.12 docking rewrite broke existing custom layouts; historically stability and performance (decoding) lag behind; 10/12-bit color is still on the roadmap.
- Shotcut: OFX/VST2 support is "experimental, may crash" (26.6); the UI is utilitarian.
- CapCut: features silently moved behind Pro (auto captions); Pro features applied in the project then paywalled at export; billing and cancellation complaints; ToS content-rights controversy (Jun 2025).

## 3. Veyra design decisions (prioritized)

Legend: **P0** = core v1 (ship-blocking), **P1** = next major, **P2** = later. Each item names the pain it answers.

### 3.1 Reliability and project integrity
- **P0. Project = folder bundle with snapshot + append-only operation journal.** Every edit is a serialized command appended to `journal.ndjson` and fsync'd within ≤1 s (batched). Snapshots are taken every 5 min or 500 ops. Opening a project loads the latest valid snapshot and replays the journal. "Save" just creates a named checkpoint. Answers: Premiere corrupt auto-saves; Resolve `Project.db` corruption on crash-during-save.
- **P0. Atomic writes everywhere.** Write temp, fsync, then rename. Each snapshot has a SHA-256 checksum and is validated on load. If the newest is invalid, the loader automatically falls back to the newest valid one and tells the user exactly what was lost (N ops, timestamp).
- **P0. Tiered retention.** Keep the last 20 snapshots, hourly for 48 h, and daily for 14 d, with an optional mirror to a second drive or folder. The UI shows a "Project history" timeline of restore points.
- **P0. Human-readable, versioned schema.** JSON per timeline and bin, plus a manifest. Unknown fields are preserved on round-trip. Upgrades never happen in place: the original is kept as `*.v{N}.bak`. An older Veyra opens a newer project read-only with a clear banner. Answers: Resolve one-way 21.2 to 20.3.2 lock-in and failed library upgrades.
- **P0. Process isolation.** Decode, render, export, FFmpeg, AI and plugins run in Electron `utilityProcess` workers or sidecars. A worker crash resets that worker, shows a placeholder frame, and logs the clip and effect; the editor UI never dies. Handle WebGPU `device.lost` by recreating the device and re-uploading.
- **P0. Safe-mode open.** Opens with effects, plugins and GPU effects bypassed, and lets the user disable an offending clip or effect. Answers: "project crashes on open, new project works".
- **P0. Persistent undo.** Undo history is stored in the project journal, survives restarts, and is unlimited, with a History panel for jumping to any state.
- **P0. Release discipline.** Stable and beta channels install side-by-side. CI runs performance and regression tests against large fixture projects (2,000+ clips, 4K HEVC, multicam). Any behavior change ships behind a preference with the old default for at least one release (counter to Premiere's Live Ripple).
- **P1. Opt-in local crash bundles.** Last N ops, media metadata (no media), GPU and driver info, and deterministic op-replay for repro.

### 3.2 Media management and relinking
- **P0. Media identity = fingerprint.** Built from xxHash3 of the first/middle/last 1 MB, file size, duration, stream layout, start timecode, and reel/camera serial metadata. Relink order: fingerprint, then filename + duration + TC, then filename only. Relinking one clip auto-resolves all clips in the same folder tree. A preview table shows match confidence. There is no destructive "Offline All".
- **P0. Relative paths and search roots.** Paths are stored relative to the project plus a list of user "media roots". Moving the project folder with its media opens with zero relinks. Watched roots auto-heal when drives remount under new letters or volume names (Windows drive letters vs. macOS `/Volumes`).
- **P0. Non-blocking import.** Clips are editable instantly. Peaks, thumbnails, indexing and analysis run in a Jobs panel with progress, and nothing modal blocks the app (unlike Premiere's "conforming audio").
- **P0. VFR detection and conform.** On import, probe PTS and flag VFR with a bin badge. Play by timestamp mapping to timeline frames so audio stays sample-locked. Offer a one-click background CFR transcode. Answers: VFR drift in both apps, plus OBS multi-track offsets.
- **P0. No codec walls.** H.264/HEVC 8/10-bit 4:2:0/4:2:2, ProRes, DNxHR, AV1, VP9, AAC/Opus/PCM on all platforms. Use WebCodecs (OS hardware decoders: VideoToolbox / Media Foundation / NVDEC paths) first and fall back to the FFmpeg sidecar automatically. A codec-support matrix ships in-app. Answers: Resolve free/Linux gaps.
- **P1. Checksum-verified offload.** Copy cards to 1-2 destinations with xxHash/MD5 verification and reports; understands camera card structures (XAVC, BRAW, R3D, ARRI). Can auto-create proxies and apply keywords on ingest.
- **P1. FCP-style organization.** Keyword collections, smart bins (rule-based), favorite/reject ranges, hover-scrub thumbnails, filmstrip view, and cross-project shared bins.
- **P2. Local semantic search.** CLIP-class embeddings plus transcript index, run on-device ("man in red jacket at night"). Parity with Media Intelligence, IntelliSearch and FCP Visual Search, without the cloud.

### 3.3 Proxies, caching, performance
- **P0. Two concepts only.** (1) **Proxies**: user-visible, portable, fingerprint-linked to the source. Mismatched audio-channel layouts are allowed, so proxy audio is ignored and original audio is always used. (2) **Render cache**: automatic, disposable, and content-addressed by effect-graph hash. Drop Resolve's "optimized media" and "timeline proxy resolution" as separate concepts; playback resolution is just a viewer setting.
- **P0. Adaptive real-time playback.** WebCodecs decode, a WebGPU compositor in linear float16, frame-ahead prefetch, and automatic viewer-resolution step-down (Full, 1/2, 1/4) with an on-screen indicator instead of silent dropped frames.
- **P0. Background smart render cache.** Heavy segments (stacked effects, AI effects, Fusion-like comps) render while the user is idle and are reused by export when settings match.
- **P0. Cache governance.** A cache location and size quota per project or globally, LRU eviction, and a "cache usage" panel with one-click purge. The cache never writes to the system drive when the user has chosen another location. Answers: Premiere media-cache bloat and Resolve's manual cleanup.
- **P0. Latency budgets enforced in CI.** Timeline interactions under 16 ms at 2,000 clips (virtualized rendering, immutable model with structural sharing). Scrub-to-frame under 100 ms for long-GOP via keyframe index and auto-generated tiny intra "scrub proxies".
- **P1. Graceful GPU memory pressure.** Tile or downscale and show a non-blocking toast instead of a "GPU memory is full" modal.

### 3.4 Workspace and UX (page-less)
- **P0. Unified page-less workspace.** Edit, Color, Audio, Graphics and Deliver are layout presets over one shared timeline, viewer and selection, not modal pages. Every panel (scopes, mixer, grade, node comp, transcript) is dockable in any layout. Switching layouts keeps the playhead, selection and undo stack. Answers: Resolve page switching, the Cut/Edit duplication, and Fusion context switches.
- **P0. One context-aware Inspector.** Modeled on Premiere 25's Properties panel: multi-clip editing, and the same controls whether invoked from the timeline, viewer or a layout.
- **P0. Global shortcut consistency.** One keymap with context scoping, so the same action uses the same key in every layout (answers Resolve's Cut vs. Edit shortcut drift).
- **P0. Jobs panel.** Imports, proxies, AI analysis, transcription and exports are all background, cancellable and resumable.
- **P0. First-run "Coming from?" chooser.** Premiere, Resolve, FCP or Avid selects the keymap preset and layout. Free-form docking, plus saved workspaces per monitor setup and "reset layout".
- **P1. Command palette.** Ctrl/Cmd+Shift+P lists every action with its shortcut; menus are searchable.
- **P1. Dual-monitor clean feed** and full-screen viewer, free (Resolve gates clean feed behind Studio).
- **P1. "Simple mode" as a visibility filter on the same project.** Not a separate page, so beginners can grow into the full UI without migrating projects (CapCut-level onboarding without the Cut-page trap).

### 3.5 Editing
- **P0. Track-based timeline with pro edit set.** Insert, overwrite, replace, fit-to-fill, place on top, append; 3/4-point editing; source patching and track targeting; sync locks; match frame and reverse match frame; nests and compounds opened in place; multiple timeline tabs.
- **P0. Full trim toolset.** Ripple, roll, slip, slide and rate stretch; trim mode with dynamic JKL trimming; "safe trim" guard (Resolve 20) that blocks accidental overwrite of adjacent clips; live ripple feedback with an off-switch.
- **P1. FCP-inspired opt-ins.** Clip connections (B-roll and titles move with their anchor clip) and Auditions (alternate takes in one slot), layered on the track model rather than replacing it.
- **P1. Timeline keyframe/curve drawer.** Bezier handles and easing presets (CapCut-style "ease in/out" chips); speed ramps with Bezier curves; optical-flow retime.
- **P1. Text-based editing.** A transcript panel bound to the timeline: delete or extract words to ripple; filler-word and silence detection with review-before-apply; speaker labels.
- **P1. Multicam.** Auto-sync N angles by waveform, timecode or markers, including multichannel audio per angle (Resolve's Fairlight multicam-audio gap). Live switching during playback, with audio that either follows video or stays fixed to a chosen angle. **P2:** AI speaker-based auto-switch.

### 3.6 Audio
- **P0. Real mixer in 32-bit float.** Tracks, buses, sends, track/clip FX, pan, and metering with LUFS momentary/short-term/integrated and true-peak. Clip gain and track volume are clearly separated, and audio editing is sample-accurate.
- **P0. Loudness targets.** Presets for -14 YouTube, -16 podcast, -23 EBU R128 and -24 ATSC A/85. "Normalize clip to LUFS" and export-time compliance checks.
- **P1. Role tagging.** Dialogue, Music, SFX and Ambience roles drive one-click cleanup presets, auto ducking (any role against any role, including voice against voice), and stem export.
- **P1. Local AI audio, free.** Speech enhancement and denoise (DeepFilterNet/RNNoise-class via ONNX Runtime), dialogue leveler, music retime (Remix-like), beat detection, and two-speaker separation as P2.
- **P1. Sandboxed plugin hosting.** VST3, AU and CLAP run in a separate process, so a crashing plugin never kills the session. Track folders (Resolve 21 idea).

### 3.7 Color
- **P0. Scene-referred color management on by default.** OCIO 2 with ACES 2.0 or a linear wide-gamut working space. Automatic input transforms from camera metadata (S-Log3, V-Log, C-Log, LogC, Apple Log, HLG/PQ phones). Output transforms to Rec.709 (2.4/2.2/sRGB), P3-D65 and Rec.2100 PQ/HLG, plus per-viewer display transforms. The pipeline is float end to end, so clipped values can still be recovered downstream (unlike Lumetri's reported behavior).
- **P0. One grade model, two views.** A "Grade stack" list view (Lumetri/Color-Mode simplicity, like Resolve 21's layer-list view) and an optional node-graph view of the same data. Controls: Basic (exposure, contrast, WB), lift/gamma/gain + log/offset wheels, curves (custom, hue-vs-hue/sat/lum), HSL/3D qualifiers, shape and AI masks with tracking, and LUT nodes. Serves editors and colorists without forcing either UI. Answers: the Lumetri ceiling and Color Mode dropping wheels.
- **P0. GPU scopes.** Waveform, RGB parade, vectorscope with skin-tone line, histogram, CIE xy, false color, and an HDR nit scale. Scopes are dockable anywhere and read from the post-transform signal.
- **P1. Grading workflow.** Copy/paste and append grades, versions, adjustment and group grades (pre/post clip), stills gallery with wipe, shot match, and per-clip auto-balance.
- **P1. HDR10 delivery** with MaxCLL/MaxFALL and mastering-display metadata, plus HLG. **P2:** Dolby Vision (license), and control surfaces (Tangent/Loupedeck) mappable in every layout.

### 3.8 Graphics, compositing, titles
- **P0. Layer compositing on the timeline.** Blend modes, transforms, keyframes, shape masks with boolean modes, and adjustment layers.
- **P0. Titles and graphics as HTML/CSS + Lottie rendered to texture.** Uses Electron's offscreen rendering or a canvas pipeline. Templates follow an open format (OGraf-compatible manifest with exposed parameters), which replaces the MOGRT/After Effects dependency. It is web-native and diffable, and its fonts are tracked as project dependencies.
- **P1. Captions.** Styled animated captions (CapCut-class) generated from transcripts; SRT/VTT/TTML/SCC import/export; translation via local model or BYO API key.
- **P1. Optional node compositor ("Comp" panel).** Opens in place from a timeline clip; uses the same keyframe/curve editor and the same effects; no page switch. Fusion power without the context jump.
- **P1. Tracking.** Point/planar trackers, and AI object masks (SAM2-class, local) attachable to any effect or grade.
- **P2.** 3D text and cameras.

### 3.9 AI policy and features
- **P0. Local-first, free AI policy.** Models run on-device (ONNX Runtime with WebGPU/DirectML/CoreML backends) and are downloaded on demand with versions pinned per project for reproducibility. No credits, no account, and no feature gated by tier. Cloud and generative features are BYO API key only, with a cost and time estimate shown before every run. Answers: Adobe credit metering and Resolve's Studio AI paywall.
- **P1. Local analysis features.** Whisper-class transcription with diarization; scene-cut detection; auto reframe to 9:16, 1:1 and 4:5 with a subject-tracking keyframe path the user can edit; silence removal; beat markers.
- **P1. AI object and person masks** with temporal propagation; background removal.
- **P2. BYO-provider generative plugins.** Generative extend, remove and fill through a plugin interface. Outputs land as new versioned media, never overwriting originals.
- **P2. Automation API + local MCP server.** Every action is an undoable command, the same command bus as the journal. Parity with Adobe's announced MCP and Resolve's 21.x assistant, but with no lock-in and visible diffs of what an agent changed.

### 3.10 Export and delivery
- **P0. Export from an immutable snapshot in a separate process.** Keep editing while it renders. Includes a render queue, parallel jobs, presets (YouTube 4K, Vimeo, ProRes 422 HQ master, DNxHR, HW H.264/HEVC/AV1, image sequences), and watch folders as P1.
- **P0. Preflight before export.** Checks for offline media, missing fonts and plugins, VFR sources, loudness out of target, illegal broadcast levels, and odd-dimension or 4:2:0 issues. Shows a fix-it list with jump-to-clip.
- **P0. Actionable failures.** Errors name the exact timeline time, track, clip and effect, with options to retry, skip the segment, or replace it with a slate and continue. Exports are chunked into segments and concatenated, so a failure resumes from the last good chunk. Answers: "Error compiling movie / Error code 3" and manual timeline bisecting.
- **P1. Multi-deliverable jobs.** One job produces 16:9 + 9:16 + stems + captions sidecars; smart render passes through untouched intra-frame segments.
- **P1. Interchange.** OpenTimelineIO import/export (covers FCPXML, EDL, AAF adapters), plus Premiere XML and FCPXML direct, for an exit path and roundtrips.

### 3.11 Collaboration
- **P1. Text-based, diffable project format** (follows from 3.1) that works over any sync folder or NAS, with per-bin and per-timeline locks like Resolve. No proprietary server required.
- **P1. Review loop.** Markers and comments import/export as CSV/EDL/Frame.io-style JSON, marker report PDF/CSV, and export with burned-in timecode and watermarks.
- **P2. Real-time multi-user editing** built on the op journal as a CRDT/OT log.

### 3.12 Customization and extensibility
- **P0. Keymap editor.** Visual keyboard, presets (Veyra, Premiere, Resolve, FCP, Avid), conflict detection, context scopes, and JSON import/export.
- **P0. Saved workspaces** per monitor configuration; every panel can float on any display.
- **P1. Plugins.** OpenFX for video (the OFX ecosystem used by Resolve, Shotcut 26.6 and Kdenlive's roadmap), VST3/AU/CLAP for audio, and a TypeScript extension API for panels, scripts and importers.
- **P1. Headless CLI.** `veyra render <project> --preset <name>` and `veyra relink --root <dir>` for render farms and CI.

### 3.13 Trust and business model
- **P0. No paywall.** GPL with no login, no telemetry by default, full offline use, and no paywalled codecs or features. User content is never licensed to the project (the opposite of CapCut's ToS).
- **P0. Compatibility promise.** Every Veyra version opens every older project; newer projects open read-only in older versions. The promise is documented and tested.

## 4. Keyboard shortcut conventions

Principle: adopt keys that are identical across Premiere, Resolve and FCP as-is. Where the apps diverge, the Veyra default follows the 2-of-3 majority and binds the Premiere key as a secondary alias wherever it doesn't conflict. The first-run chooser switches the whole map to a Premiere, Resolve, FCP or Avid preset. Mac: Ctrl becomes Cmd and Alt becomes Opt.

### 4.1 Shared conventions to adopt by default
| Action | Key | Notes |
|---|---|---|
| Play / stop | Space | All |
| Shuttle reverse / pause / forward | J / K / L | Repeat J or L for 2x, 4x, 8x; hold K + tap J/L to step a frame; hold K + hold J/L for slow-mo (all three apps) |
| Mark In / Out | I / O | All |
| Mark clip under playhead | X | Premiere and Resolve "mark clip"; FCP selects clip range |
| Clear In / Out / both | Alt+I / Alt+O / Alt+X | Resolve and FCP; Premiere on Mac (Windows Premiere uses Ctrl+Shift+I/O/X, so add as alias) |
| Go to In / Out | Shift+I / Shift+O | All |
| Step 1 frame back / forward | Left / Right | All |
| Previous / next edit point | Up / Down | All |
| Timeline start / end | Home / End | All |
| Add marker | M | All |
| Match frame | F | Premiere and Resolve (FCP uses Shift+F) |
| Extend edit to playhead | E | Premiere and Resolve |
| Speed / retime | Ctrl+R | Premiere Speed/Duration, Resolve Retime Controls |
| Duplicate while dragging | Alt+drag | All |
| Undo / redo | Ctrl+Z / Ctrl+Shift+Z | All (also bind Ctrl+Y on Windows) |
| Keyboard customization | Ctrl+Alt+K | Premiere and Resolve |
| Copy / cut / paste | Ctrl+C / Ctrl+X / Ctrl+V | All |

### 4.2 Divergent actions: Veyra default + aliases
| Action | Premiere | Resolve | FCP | Veyra default (alias) |
|---|---|---|---|---|
| Split / add edit at playhead | Ctrl+K | Ctrl+B | Cmd+B | Ctrl+B (alias Ctrl+K) |
| Selection tool | V | A | A | A (alias V) |
| Blade / razor tool | C | B | B | B (alias C) |
| Trim mode / ripple tool | B (ripple), N (roll) | T | T | T; Premiere preset keeps B/N |
| Zoom to fit timeline | \ | Shift+Z | Shift+Z | Shift+Z (alias \) |
| Zoom in / out | = / - | Ctrl+= / Ctrl+- | Cmd+= / Cmd+- | = / - and Ctrl+= / Ctrl+- (both) |
| Snapping toggle | S | N | N | N; Premiere preset keeps S |
| Insert / overwrite from source | , / . | F9 / F10 | W / D | F9 / F10 (alias , and . in the Premiere preset; Resolve and FCP use , and . for nudge) |
| Nudge clip 1 frame | Alt+Left / Alt+Right | , / . | , / . | , / . (alias Alt+Left/Right) |
| Ripple trim start / end to playhead | Q / W | Ctrl+Shift+[ / ] (Shift+[ / ] = trim without ripple) | Opt+[ / Opt+] | Q / W (alias Ctrl+Shift+[ / ]); Shift+[ / ] = trim without ripple |
| Ripple delete | Shift+Delete | Backspace / Shift+Backspace (sources vary by OS and version) | Delete (magnetic) | Shift+Delete and Shift+Backspace = ripple; Delete = lift, leaving a gap |
| Link / unlink | Ctrl+L | Ctrl+Alt+L | n/a | Ctrl+L |
| Add default transition | Ctrl+D (V), Ctrl+Shift+D (A), Shift+D (both) | Ctrl+T (alias Alt+T video, Shift+T audio) | Cmd+T | Ctrl+T (alias Ctrl+D) |
| Enable / disable clip | Shift+E | D | V | D (alias Shift+E) |
| Shift + arrow step | 5 frames | 1 second | 10 frames | 1 second (configurable) |
| Next / previous marker | Shift+M / Ctrl+Shift+M | Shift+Down / Shift+Up | Ctrl+' / Ctrl+; | Shift+M / Ctrl+Shift+M (alias Shift+Up/Down) |
| Maximize panel under cursor | ` | n/a | n/a | ` |
| Command palette | n/a | n/a | n/a | Ctrl+Shift+P (Veyra-specific) |

Verify the Resolve mappings for ripple delete and the trim variants against current builds; third-party cheat sheets disagree.

## 5. Key sources
- Premiere 25.x-27.0: petapixel.com/2025/04/02 (25.2 Generative Extend/search), blog.adobe.com/en/publish/2025/11/19 (25.6), petapixel.com/2026/01/20 (26 rebrand, Object Mask), dpreview.com (MAX 2025 masks), community.adobe.com "Welcome to Adobe Premiere 27.0" and "Color Mode" announcements, nofilmschool.com/adobe-max-2026-updates, cutsio.com/blog/adobe-max-2026-video-editors-announcements, cut.pro (MAX 2026 MCP), digitalcameraworld.com (27.0 AI), petapixel.com/2026/04/15 (Color Mode), videomaker.com (Color Mode), helpx.adobe.com release notes (via search index).
- Resolve 19-21.2.1: petapixel.com/2025/04/04 (R20), newsshooter.com/2025/05/27 (R20 final), mixonline.com (R20 AI audio), engadget.com (IntelliScript), blackmagicdesign.com/media/partial/release/20260414-01 (R21), petapixel.com/2026/06/03 (R21 final), newsshooter.com/2026/06/02, thebytelab.com and cinapex.pro (R21 breakdowns), newsshooter.com/2026/11/04 and 2026/12/02 (21.2, 21.2.1), redsharknews.com (21.1, 21.2), techradar.com (R21 reviews), digitalproduction.com/2026/03/18 (switching guide).
- Premiere complaints: community.adobe.com threads: "constant crashes despite paid subscription" (1621369), "crashing constantly with H.265 v25.1-25.6", "project file corrupted & autosaves also won't open" (1331881), "relinked media doesn't stay linked" (1417706), "full resolution media does not relink after proxy workflow" (1631058), "error compiling movie" FAQ, export error codes (1332285), "Premiere keeps filling my C drive" (1358422), Team Projects sync loops (1331759, 1498314), ripple-edit revert threads (1550681), "M4 Max worse than M1 Pro" (1418437), Premiere 27 lag (1655855); theregister.com/2025/05/20 and 80.lv (pricing backlash); cined.com (AI Assistant credits).
- Resolve complaints: forum.blackmagicdesign.com: "DaVinci Resolve 20 Unusable" (t=222362), "can't open my project" (t=221228), "R21 beta project crashes" (t=235536), library backup failure (t=222782), "Why is Fusion so buggy" (p=532417), Cut page feedback (p=494738/498907), GPU memory full threads, Linux AAC/H.264 threads (p=906623, p=416015); gillware.com (Resolve DB recovery); pugetsystems.com (H.264/H.265 HW decode support in Resolve Studio); provideocoalition.com (AAC: Kdenlive beats Resolve on Linux); larryjordan.com (Fairlight multicam); Capterra/G2 reviews.
- Cross-app: Adobe Community VFR threads (1412540) and OBS forum; frame.io workflow guide (Resolve proxies); elements.tv (proxy vs optimized vs cache).
- Others: newsshooter.com/2026/01/28 (FCP 12), provideocoalition.com (FCP 12), kdenlive.org 25.08/25.12 releases, heise.de (Kdenlive SAM masks), phoronix.com Shotcut 26.x, shotcut.org/blog, veed.io and podcastle.ai (CapCut ToS; competitor-authored), filmora/androidauthority (CapCut paywall).
