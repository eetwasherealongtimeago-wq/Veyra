# Changelog

## 0.2.0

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
