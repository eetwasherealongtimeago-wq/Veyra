# Changelog

## 0.3.0

- AI features that run on this computer, without an account or a subscription. Models download only when a feature first needs one (or from Settings, AI), from pinned Hugging Face files checked by SHA-256, into one folder that video and photo mode share. Settings, AI shows what each model is for, its size, the storage used, the processor in use (a real GPU through WebGPU, otherwise the CPU), and downloads, deletes and cache cleanup. Models load when used and are unloaded after a few idle minutes.
- Voice denoise (Audio effects): removes background noise from speech in playback and export, with an optional speech gate. It ships with the app.
- Transcription: transcribe a clip with Whisper in about 100 languages. The Edit layout's Transcript tab follows the source viewer; click a word to seek, search, and mark or edit the timeline by selecting words. Captions come from the transcripts of a sequence, follow its edits, and become titles on a Captions track or SRT and WebVTT files.
- Subject mask (Video effects, Keying): cuts people or any main subject out of a clip without a green screen. Analyze once; then keep the subject, the background or show the mask, with shrink and feather, in real time.
- Composite page (Shift+2): build a clip's picture from nodes, as in Fusion. Lay other media, text, solid colors and shapes over the clip with Merge nodes and 18 blend modes, cut them out with shape masks or Matte nodes, add any video effect as a node, and move, scale, rotate and fade with Transform nodes, which can follow a tracker so a graphic stays pinned to something that moves. Adding a source with a node selected lays it over that node, and a shape goes into its mask. Double-click a node to see its own image in the viewer. Parameters animate with keyframes, compositions export like everything else, and the clip keeps its grade, effects and transform on top. Color, Audio and Deliver move to Shift+3, Shift+4 and Shift+5.
- Photos are saved as `.veyraphoto` files that video projects can use directly as stills.
- Photo mode is now its own workspace. A tool rail (move, rectangle and ellipse select, lasso and polygon lasso, magic wand, crop, eyedropper, healing brush, clone stamp, brush, eraser, gradient, paint bucket, text, hand, zoom) with the keys Photoshop users expect, an options bar for the current tool, foreground and background colors, and a dock with Properties, History and Layers. Zoom with Ctrl and the wheel or a pinch, pan with Space or the wheel.
- Painted layers and layer masks: paint, erase, clone and heal on empty layers or masks; selections with feather, grow, shrink, border, invert and reselect; fill, delete, copy, cut and paste pixels; layer via copy and cut, merge down, flatten, rasterize; crop, trim, rotate, flip and resize the image. Layer thumbnails show painted pixels and masks; Ctrl-click one to select its pixels.
- Develop workspace for photographs: histogram with clipping readouts, white balance, tone, presence, tone curve, sharpening, vignette, grain and lens distortion on the selected layer, or on the whole picture through a Develop adjustment layer.
- Stabilize effect (Video effects, Transform): analyze a clip once, then smooth the camera move or hold the shot still as if on a tripod, with or without steadying rotation and zoom. It zooms in just enough to keep the frame edges out of view and shows how far. Changing the settings plays back at once; the analysis is stored in the project.
- Object tracking (Inspector, Tracking): put a tracker's box on something in the program viewer and track it forward or backward from the playhead, watching its path as it goes. A title, graphic or another clip can then follow it (position, and scale and rotation if wanted), and a Color window can follow it, for a grade that stays on a face or a product.

- Videos with more than one audio stream no longer play their sound twice. Each audio stream used to become its own linked clip while every clip played the first stream, so an iPhone video with spatial audio, or a file with a surround alternate, sounded doubled. Now only the main stream and true multitrack siblings (same codec and layout, as OBS and field recorders write) are placed, each clip plays the stream it names, and the inspector lists the streams that were left out. Existing projects play the right stream on each clip; delete an extra clip if one is left over.
- Files whose audio includes a stream FFmpeg can't decode (Apple spatial audio) now convert for playback instead of failing.
- Timeline waveforms show the stream each clip plays.
- Videos filmed upright on a phone played upside down: the rotation stored in the file was read the wrong way round. They now play upright, and projects from earlier versions are corrected when they open.
- Proxies and optimized copies of rotated videos were turned twice on playback. They now keep the file's orientation; copies made by earlier versions are made again when the project opens.
- A new proxy or optimized copy is played straight away. Before, a clip already shown kept reading the original until it left the viewer.
- Rebuild proxy makes a new proxy instead of reusing the old file, and a proxy that leaves out an audio stream FFmpeg can't decode plays the right stream for each clip.
- Subject masks of rotated videos line up with the picture.
- HDR video from phones (HLG, and PQ for Dolby Vision and HDR10) looked flat and dull, because its signal was shown as if it were SDR. It is now converted to SDR in the viewer, thumbnails and exports: reference white goes to SDR white, brighter highlights roll off smoothly, and BT.2020 colors are converted to Rec. 709. The Inspector shows when a file is HDR.

## 0.2.0

- Photo mode (early): choose Photo on the start screen, or Open an image, for a layered picture instead of a timeline. Layers panel with image, text, color fill and adjustment layers, drag to reorder, show and hide, lock, blend mode and opacity; the inspector, color grade and effects work on the selected layer. Image, Export image saves PNG (keeps transparency), JPEG or WebP at 25 to 100% size. Canvas size and background (white, black, transparent or any color) can change at any time and undo.
- Exported frames with transparency had their colors darkened (premultiplied alpha written as straight alpha). Pixels leaving the engine are now converted to straight alpha.
- A start screen when Veyra opens: create a named project, open a project or package, or pick from recent and synced projects. File, Close project returns to it. Settings, General, On launch can reopen the last project instead.
- Uninstall from Settings, General, optionally deleting settings, caches and version history. `install.sh --uninstall --purge` and `VEYRA_PURGE` do the same from a terminal.
- Build and install from source with one command on macOS (`scripts/build-install.sh`) or Windows (`scripts/build-install.ps1`), no developer tools needed.
- Releases can build the Apple Silicon version on an Intel runner when GitHub has no Apple Silicon runner free.

## 0.1.0

The first release.

- Editing: source and program viewers with handles to move, scale and rotate the selected clip or title, multi-track timeline, three-point editing, ripple, roll, slip and slide, razor, linked audio, markers, transitions, titles, mattes and adjustment layers, keyframes on every parameter, keyboard presets modelled on other editors, and a command palette.
- Colour page with serial nodes (wheels, curves, hue-versus curves, qualifier, window, 3D LUT) and waveform, parade, vectorscope and histogram scopes.
- Audio mixer with meters, loudness measurement against a target, and seven effects for tracks and the master, each editable from the mixer.
- Media pool with bins: drag media, sequences and bins between them, or use Move to.
- Exports to H.264, AV1, VP9, ProRes, DNxHR, FFV1, WAV and AAC, and HEVC where the computer has a hardware encoder for it, each checked after writing.
- Crash journal and recovery, version history for every save, and relinking of moved media by content.
- Project packages (`.veyrapack`) with per-file checksums, transfers between computers on the same network, synced-folder conflict handling, and optional sync to a private GitHub repository.
- Install scripts for macOS and Windows that verify downloads and need no administrator rights, and an updater in Settings that verifies, installs, and rolls back automatically if a new version fails to start.
