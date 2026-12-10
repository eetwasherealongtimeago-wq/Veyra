# Veyra installer for Windows.
#
#   irm https://github.com/eetwasherealongtimeago-wq/Veyra/releases/latest/download/install.ps1 | iex
#
# What it does:
#   1. Downloads the Veyra installer from the project's GitHub releases, plus the
#      release's SHA256SUMS.txt, and stops if the checksum differs.
#   2. Runs the installer silently for your user account only: it goes to
#      %LOCALAPPDATA%\Programs\Veyra, needs no administrator rights, and changes
#      no system security settings.
#   3. Starts Veyra once in a hidden self-check before reporting success.
# Your projects, settings and caches live in %APPDATA%\Veyra and are never touched.
#
# Options, set before running:  $env:VEYRA_VERSION = '1.2.3'   $env:VEYRA_CHANNEL = 'beta'   $env:VEYRA_UNINSTALL = '1' (add $env:VEYRA_PURGE = '1' to also delete settings, caches and version history)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # Windows PowerShell's progress bar makes downloads far slower
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

function Fail($msg) { Write-Host "Veyra install failed: $msg" -ForegroundColor Red; throw $msg }

$repo = if ($env:VEYRA_REPO) { $env:VEYRA_REPO } else { 'eetwasherealongtimeago-wq/Veyra' }
$installDir = Join-Path $env:LOCALAPPDATA 'Programs\Veyra'
$exe = Join-Path $installDir 'Veyra.exe'

if ($env:VEYRA_UNINSTALL) {
  $un = Get-ChildItem -LiteralPath $installDir -Filter 'Uninstall*.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
  if (Get-Process -Name 'Veyra' -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$installDir*" }) { Fail 'Veyra is running. Quit it, then run this again.' }
  if ($un) { Start-Process -FilePath $un.FullName -ArgumentList '/S' -Wait; Write-Host 'Veyra was removed.' }
  else { Write-Host 'Veyra is not installed for this user.' }
  $data = Join-Path $env:APPDATA 'Veyra'
  if ($env:VEYRA_PURGE) { Remove-Item -LiteralPath $data -Recurse -Force -ErrorAction SilentlyContinue; Write-Host "Deleted Veyra's settings, caches and version history." }
  else { Write-Host "Settings and version history in $data were kept. Set `$env:VEYRA_PURGE = '1' to delete them too." }
  Write-Host 'Your projects and media were not touched.'
  return
}

if (-not [Environment]::Is64BitOperatingSystem) { Fail 'Veyra needs 64-bit Windows.' }
if ([Environment]::OSVersion.Version.Major -lt 10) { Fail 'Veyra needs Windows 10 or later.' }

# Smart App Control blocks every app without a paid code-signing certificate, and has no
# per-app exception. Veyra does not turn it off; say so plainly instead of failing obscurely.
try {
  $sac = (Get-ItemProperty -Path 'HKLM:\SYSTEM\CurrentControlSet\Control\CI\Policy' -Name VerifiedAndReputablePolicyState -ErrorAction Stop).VerifiedAndReputablePolicyState
  if ($sac -eq 1) { Write-Host 'Note: Smart App Control is on. It blocks apps that are not commercially signed, including Veyra, and Windows offers no exception for single apps.' -ForegroundColor Yellow }
} catch { }

$tmp = Join-Path ([IO.Path]::GetTempPath()) ("veyra-install-" + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $tmp | Out-Null
try {
  if ($env:VEYRA_INSTALLER) {
    # Local build (used by CI)
    $setup = $env:VEYRA_INSTALLER
    $expected = $env:VEYRA_INSTALLER_SHA256
    $version = 'local'
  } else {
    $headers = @{ 'User-Agent' = 'veyra-install'; 'Accept' = 'application/vnd.github+json' }
    $api = "https://api.github.com/repos/$repo/releases"
    Write-Host 'Finding the Veyra release...'
    if ($env:VEYRA_VERSION) { $rel = Invoke-RestMethod -Headers $headers -Uri "$api/tags/v$($env:VEYRA_VERSION.TrimStart('v'))" }
    elseif ($env:VEYRA_CHANNEL -eq 'beta') { $rel = (Invoke-RestMethod -Headers $headers -Uri "$api`?per_page=1")[0] }
    else { $rel = Invoke-RestMethod -Headers $headers -Uri "$api/latest" }
    $version = $rel.tag_name.TrimStart('v')
    $name = "Veyra-$version-win-x64-setup.exe"
    $asset = $rel.assets | Where-Object { $_.name -eq $name } | Select-Object -First 1
    $sums = $rel.assets | Where-Object { $_.name -eq 'SHA256SUMS.txt' } | Select-Object -First 1
    if (-not $asset) { Fail "release $($rel.tag_name) has no $name" }
    if (-not $sums) { Fail "release $($rel.tag_name) has no SHA256SUMS.txt, so it can't be verified" }
    Write-Host "Downloading Veyra $version..."
    $setup = Join-Path $tmp $name
    Invoke-WebRequest -UseBasicParsing -Uri $asset.browser_download_url -OutFile $setup
    $sumFile = Join-Path $tmp 'SHA256SUMS.txt'
    Invoke-WebRequest -UseBasicParsing -Uri $sums.browser_download_url -OutFile $sumFile
    $line = Get-Content -LiteralPath $sumFile | Where-Object { $_ -match "^[0-9a-fA-F]{64}\s+\*?$([regex]::Escape($name))$" } | Select-Object -First 1
    if (-not $line) { Fail "SHA256SUMS.txt has no entry for $name" }
    $expected = $line.Substring(0, 64)
  }

  if ($expected) {
    $actual = (Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash
    if ($actual -ne $expected.ToUpperInvariant()) { Fail "checksum mismatch (expected $expected, got $actual). Nothing was installed." }
    Write-Host 'Checksum verified.'
  }

  Get-Process -Name 'Veyra' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe } | ForEach-Object {
    Write-Host 'Closing the running copy of Veyra...'
    $_.CloseMainWindow() | Out-Null
    if (-not $_.WaitForExit(20000)) { $_ | Stop-Process -Force }
  }

  Write-Host 'Installing...'
  $p = Start-Process -FilePath $setup -ArgumentList '/S' -Wait -PassThru
  if ($p.ExitCode -ne 0) { Fail "the installer exited with code $($p.ExitCode)" }
  if (-not (Test-Path -LiteralPath $exe)) { Fail "Veyra.exe was not found in $installDir after installing" }
  # A local installer has no release tag; take the version from the program itself.
  if ($version -eq 'local') { $v = (Get-Item -LiteralPath $exe).VersionInfo.ProductVersion; if ($v) { $version = $v } }

  # Start once, hidden, and check the editor and its media tools work.
  $report = Join-Path $tmp 'selftest.json'
  $env:VEYRA_SELF_TEST_OUT = $report
  $t = Start-Process -FilePath $exe -ArgumentList '--self-test' -Wait -PassThru
  Remove-Item Env:\VEYRA_SELF_TEST_OUT
  if ($t.ExitCode -ne 0) {
    Write-Host 'Warning: Veyra installed, but its start-up check reported a problem:' -ForegroundColor Yellow
    if (Test-Path -LiteralPath $report) { Get-Content -LiteralPath $report | Write-Host }
  }

  Write-Host ''
  Write-Host "Veyra $version is installed in $installDir" -ForegroundColor Green
  Write-Host 'Open it from the Start menu. To update later, use Settings, Updates inside Veyra, or run this command again.'
  if (-not $env:VEYRA_NO_OPEN) { Start-Process -FilePath $exe }
} finally {
  Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
