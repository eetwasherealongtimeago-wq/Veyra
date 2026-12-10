#!/bin/sh
# Builds Veyra from its source code on this Mac and installs it, without waiting for a release.
#
#   curl -fsSL https://raw.githubusercontent.com/eetwasherealongtimeago-wq/Veyra/HEAD/scripts/build-install.sh | sh
#
# No Xcode, administrator password or Apple account needed. Into ~/Library/Caches/Veyra/build it
# downloads the source (the default branch unless --ref is given), Node.js 24 from nodejs.org if
# Node 22 or later isn't installed (checked against nodejs.org's SHASUMS256.txt), then the npm
# packages, Electron and FFmpeg. It builds the app for this Mac and installs it with install.sh,
# which signs it ad hoc, puts it in ~/Applications and runs its start-up check. Allow 5 to 15
# minutes and about 3 GB of free space; the build folder is deleted afterwards (Node.js is kept
# for next time).
#
# Options (after `sh -s --` when piping):
#   --ref <branch, tag or commit>   build that instead of the default branch
#   --keep                          keep the build folder
# Run it from a checkout (sh scripts/build-install.sh) to build that checkout instead.
set -eu

main() {
  REPO="${VEYRA_REPO:-eetwasherealongtimeago-wq/Veyra}"
  REF="${VEYRA_REF:-HEAD}"
  WORK="${VEYRA_BUILD_DIR:-$HOME/Library/Caches/Veyra/build}"
  KEEP=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --ref) REF="$2"; shift 2 ;;
      --keep) KEEP=1; shift ;;
      -h|--help) sed -n '2,20p' "$0" 2>/dev/null || true; exit 0 ;;
      *) fail "unknown option $1" ;;
    esac
  done

  [ "$(uname -s)" = "Darwin" ] || fail "this script is for macOS. On Windows, use build-install.ps1."
  case "$(uname -m)" in
    arm64) ARCH=arm64 ;;
    x86_64) if [ "$(sysctl -in hw.optional.arm64 2>/dev/null || echo 0)" = "1" ]; then ARCH=arm64; else ARCH=x64; fi ;;
    *) fail "unsupported processor $(uname -m)" ;;
  esac
  [ "$(sw_vers -productVersion | cut -d. -f1)" -ge 12 ] || fail "Veyra needs macOS 12 or later."
  mkdir -p "$WORK"

  # Source: this checkout when run from one, otherwise a fresh download.
  SRC=""
  DOWNLOADED=""
  if [ -n "${VEYRA_SOURCE:-}" ]; then
    SRC="$VEYRA_SOURCE"
  else
    case "$0" in
      build-install.sh | */build-install.sh)
        d="$(cd "$(dirname "$0")/.." && pwd)"
        if grep -q '"name": "veyra"' "$d/package.json" 2>/dev/null; then SRC="$d"; fi ;;
    esac
  fi
  if [ -z "$SRC" ]; then
    SRC="$WORK/src"
    DOWNLOADED=1
    say "Downloading the Veyra source ($REF)…"
    rm -rf "$SRC" && mkdir -p "$SRC"
    curl -fL --progress-bar "https://github.com/$REPO/archive/$REF.tar.gz" -o "$WORK/source.tar.gz" || fail "couldn't download the source for $REF from github.com/$REPO"
    tar -xzf "$WORK/source.tar.gz" -C "$SRC" --strip-components 1 || fail "couldn't unpack the source"
    rm -f "$WORK/source.tar.gz"
  fi
  say "Building from $SRC"

  # Node.js 22 or later, only for building.
  if [ -n "${VEYRA_DOWNLOAD_NODE:-}" ] || ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
    NODE_DIR="$WORK/node"
    if [ ! -x "$NODE_DIR/bin/node" ]; then
      say "Downloading Node.js 24, used only to build Veyra…"
      base="https://nodejs.org/dist/latest-v24.x"
      curl -fsSL "$base/SHASUMS256.txt" -o "$WORK/node-sums.txt" || fail "couldn't reach nodejs.org"
      name="$(awk -v s="-darwin-$ARCH.tar.gz" 'substr($2, length($2) - length(s) + 1) == s { print $2; exit }' "$WORK/node-sums.txt")"
      sum="$(awk -v n="$name" '$2 == n { print $1 }' "$WORK/node-sums.txt")"
      [ -n "$name" ] && [ -n "$sum" ] || fail "nodejs.org lists no Node.js 24 build for darwin-$ARCH"
      curl -fL --progress-bar "$base/$name" -o "$WORK/$name" || fail "couldn't download $name"
      [ "$(shasum -a 256 "$WORK/$name" | awk '{ print $1 }')" = "$sum" ] || { rm -f "$WORK/$name"; fail "Node.js checksum mismatch. Nothing was installed; run this again."; }
      rm -rf "$NODE_DIR" && mkdir -p "$NODE_DIR"
      tar -xzf "$WORK/$name" -C "$NODE_DIR" --strip-components 1 || fail "couldn't unpack Node.js"
      rm -f "$WORK/$name" "$WORK/node-sums.txt"
    fi
    PATH="$NODE_DIR/bin:$PATH"
    export PATH
  fi
  say "Using Node.js $(node --version)"

  cd "$SRC"
  say "Installing build tools (npm packages and Electron)…"
  npm ci --no-audit --no-fund </dev/null || fail "npm ci failed (see above)"
  say "Downloading FFmpeg…"
  node scripts/fetch-ffmpeg.mjs "mac-$ARCH" </dev/null || fail "couldn't get FFmpeg (see above)"
  say "Building…"
  npx electron-vite build </dev/null || fail "the build failed (see above)"
  CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac "--$ARCH" --publish never </dev/null || fail "packaging failed (see above)"
  zip="$(ls dist/Veyra-*-mac-"$ARCH".zip 2>/dev/null | head -n 1)"
  [ -n "$zip" ] || fail "packaging made no zip in $SRC/dist"

  say "Installing…"
  VEYRA_ZIP="$SRC/$zip" sh install.sh </dev/null || fail "install.sh failed (see above)"

  if [ -n "$DOWNLOADED" ] && [ -z "$KEEP" ]; then
    cd "$WORK" && rm -rf "$SRC"
  fi
}

say() { printf '%s\n' "$*"; }
fail() { printf 'Veyra build failed: %s\n' "$*" >&2; exit 1; }

# Everything runs inside main so that, when piped into sh, the whole script is read before any of it runs.
main "$@"
