# Builds Veyra from its source code on this PC and installs it, without waiting for a release.
#
#   irm https://raw.githubusercontent.com/eetwasherealongtimeago-wq/Veyra/HEAD/scripts/build-install.ps1 | iex
#
# No Visual Studio or administrator rights needed. Into %LOCALAPPDATA%\Veyra\build it downloads the
# source (the default branch unless $env:VEYRA_REF is set), Node.js 24 from nodejs.org if Node 22
# or later isn't installed (checked against nodejs.org's SHASUMS256.txt), then the npm packages,
# Electron and FFmpeg. It builds the installer and runs it with install.ps1, which installs for
# your user account only and runs Veyra's start-up check. Allow 5 to 15 minutes and about 3 GB of
# free space; the build folder is deleted afterwards (Node.js is kept for next time).
#
# Options, set before running:  $env:VEYRA_REF = '<branch, tag or commit>'   $env:VEYRA_KEEP_BUILD = '1'
# Run it from a checkout (.\scripts\build-install.ps1) to build that checkout instead.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # Windows PowerShell's progress bar makes downloads far slower
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

& {
  function Fail($msg) { Write-Host "Veyra build failed: $msg" -ForegroundColor Red; throw $msg }
  # npm.cmd and npx.cmd rather than npm.ps1, which PowerShell's default execution policy blocks.
  function Run($what, $exe, [string[]]$arguments) {
    & $exe @arguments
    if ($LASTEXITCODE -ne 0) { Fail "$what failed (see above)" }
  }

  if (-not [Environment]::Is64BitOperatingSystem) { Fail 'Veyra needs 64-bit Windows.' }
  $repo = if ($env:VEYRA_REPO) { $env:VEYRA_REPO } else { 'eetwasherealongtimeago-wq/Veyra' }
  $ref = if ($env:VEYRA_REF) { $env:VEYRA_REF } else { 'HEAD' }
  $work = if ($env:VEYRA_BUILD_DIR) { $env:VEYRA_BUILD_DIR } else { Join-Path $env:LOCALAPPDATA 'Veyra\build' }
  New-Item -ItemType Directory -Force -Path $work | Out-Null

  # Source: this checkout when run from one, otherwise a fresh download.
  $src = $null
  $downloaded = $false
  if ($env:VEYRA_SOURCE) { $src = $env:VEYRA_SOURCE }
  elseif ($PSCommandPath -and (Test-Path (Join-Path $PSScriptRoot '..\package.json'))) {
    $d = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
    if ((Get-Content (Join-Path $d 'package.json') -Raw) -match '"name": "veyra"') { $src = $d }
  }
  if (-not $src) {
    $src = Join-Path $work 'src'
    $downloaded = $true
    Write-Host "Downloading the Veyra source ($ref)..."
    if (Test-Path $src) { Remove-Item -LiteralPath $src -Recurse -Force }
    $zip = Join-Path $work 'source.zip'
    try { Invoke-WebRequest -UseBasicParsing -Uri "https://github.com/$repo/archive/$ref.zip" -OutFile $zip } catch { Fail "couldn't download the source for $ref from github.com/$repo" }
    $unpacked = Join-Path $work 'source-unpacked'
    if (Test-Path $unpacked) { Remove-Item -LiteralPath $unpacked -Recurse -Force }
    Expand-Archive -LiteralPath $zip -DestinationPath $unpacked
    $top = Get-ChildItem -LiteralPath $unpacked -Directory | Select-Object -First 1
    if (-not $top) { Fail 'the source download was empty' }
    Move-Item -LiteralPath $top.FullName -Destination $src
    Remove-Item -LiteralPath $unpacked, $zip -Recurse -Force
  }
  Write-Host "Building from $src"

  # Node.js 22 or later, only for building.
  $haveNode = $false
  if (-not $env:VEYRA_DOWNLOAD_NODE -and (Get-Command node -ErrorAction SilentlyContinue)) {
    $major = [int]((& node -p "process.versions.node.split('.')[0]") | Out-String).Trim()
    $haveNode = $major -ge 22
  }
  if (-not $haveNode) {
    $nodeDir = Join-Path $work 'node'
    if (-not (Test-Path (Join-Path $nodeDir 'node.exe'))) {
      Write-Host 'Downloading Node.js 24, used only to build Veyra...'
      $base = 'https://nodejs.org/dist/latest-v24.x'
      $sums = (Invoke-WebRequest -UseBasicParsing -Uri "$base/SHASUMS256.txt").Content -split "`n"
      $line = $sums | Where-Object { $_ -match '\s(node-v[\d.]+-win-x64\.zip)\s*$' } | Select-Object -First 1
      if (-not $line) { Fail 'nodejs.org lists no Node.js 24 build for win-x64' }
      $expected, $name = ($line.Trim() -split '\s+')
      $nodeZip = Join-Path $work $name
      Invoke-WebRequest -UseBasicParsing -Uri "$base/$name" -OutFile $nodeZip
      $actual = (Get-FileHash -LiteralPath $nodeZip -Algorithm SHA256).Hash
      if ($actual -ne $expected.ToUpperInvariant()) { Remove-Item -LiteralPath $nodeZip -Force; Fail 'Node.js checksum mismatch. Nothing was installed; run this again.' }
      $nodeUnpacked = Join-Path $work 'node-unpacked'
      if (Test-Path $nodeUnpacked) { Remove-Item -LiteralPath $nodeUnpacked -Recurse -Force }
      Expand-Archive -LiteralPath $nodeZip -DestinationPath $nodeUnpacked
      if (Test-Path $nodeDir) { Remove-Item -LiteralPath $nodeDir -Recurse -Force }
      Move-Item -LiteralPath (Get-ChildItem -LiteralPath $nodeUnpacked -Directory | Select-Object -First 1).FullName -Destination $nodeDir
      Remove-Item -LiteralPath $nodeUnpacked, $nodeZip -Recurse -Force
    }
    $env:Path = "$nodeDir;$env:Path"
  }
  Write-Host "Using Node.js $(& node --version)"

  Push-Location $src
  try {
    Write-Host 'Installing build tools (npm packages and Electron)...'
    Run 'npm ci' 'npm.cmd' @('ci', '--no-audit', '--no-fund')
    Write-Host 'Downloading FFmpeg...'
    Run 'Getting FFmpeg' 'node' @('scripts/fetch-ffmpeg.mjs', 'win-x64')
    Write-Host 'Building...'
    Run 'The build' 'npx.cmd' @('electron-vite', 'build')
    $env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'
    Run 'Packaging' 'npx.cmd' @('electron-builder', '--win', '--x64', '--publish', 'never')
    $setup = Get-ChildItem -Path (Join-Path $src 'dist') -Filter 'Veyra-*-win-x64-setup.exe' | Select-Object -First 1
    if (-not $setup) { Fail "packaging made no installer in $src\dist" }

    Write-Host 'Installing...'
    $env:VEYRA_INSTALLER = $setup.FullName
    $env:VEYRA_INSTALLER_SHA256 = (Get-FileHash -LiteralPath $setup.FullName -Algorithm SHA256).Hash
    try { & (Join-Path $src 'install.ps1') } finally { Remove-Item Env:VEYRA_INSTALLER, Env:VEYRA_INSTALLER_SHA256 -ErrorAction SilentlyContinue }
  } finally {
    Pop-Location
  }
  if ($downloaded -and -not $env:VEYRA_KEEP_BUILD) { Remove-Item -LiteralPath $src -Recurse -Force -ErrorAction SilentlyContinue }
}
