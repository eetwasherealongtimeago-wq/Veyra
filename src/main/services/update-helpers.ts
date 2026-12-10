/**
 * Scripts the updater runs detached, after Veyra quits. Kept free of Electron
 * imports so the swap-and-restore logic is unit-tested with fake app bundles.
 */

/**
 * macOS: args pid bundle incoming keep marker failed timeoutSeconds.
 * Moves the running bundle to `keep`, puts `incoming` in its place, opens it, and
 * restores `keep` if the new version does not create `marker` within the timeout.
 */
export const MAC_HELPER = `#!/bin/sh
# Veyra update helper: swap app bundles once Veyra has quit, keep the replaced
# one, and restore it if the incoming version does not start.
pid="$1"; bundle="$2"; incoming="$3"; keep="$4"; marker="$5"; failed="$6"; timeout="$7"
echo "$(date) swap $incoming -> $bundle (keeping old at $keep)"
i=0
while kill -0 "$pid" 2>/dev/null; do sleep 0.2; i=$((i+1)); [ "$i" -gt 600 ] && { echo "Veyra did not quit"; exit 1; }; done
rm -rf "$bundle.incoming" "$keep.tmp"
mkdir -p "$(dirname "$keep")"
mv "$incoming" "$bundle.incoming" || { echo "cannot stage incoming app"; open "$bundle"; exit 1; }
if ! mv "$bundle" "$keep.tmp"; then echo "cannot move the current app"; mv "$bundle.incoming" "$incoming"; open "$bundle"; exit 1; fi
if ! mv "$bundle.incoming" "$bundle"; then echo "cannot place the new app; restoring"; mv "$keep.tmp" "$bundle"; open "$bundle"; exit 1; fi
rm -rf "$keep"; mv "$keep.tmp" "$keep"
rm -f "$marker" "$failed"
open "$bundle"
i=0
while [ ! -f "$marker" ]; do
  sleep 1; i=$((i+1))
  if [ "$i" -ge "$timeout" ]; then
    echo "the new version did not report healthy; restoring the previous one"
    pkill -f "$bundle/Contents/MacOS/" 2>/dev/null; sleep 2
    rm -rf "$bundle.failed"; mv "$bundle" "$bundle.failed" && mv "$keep" "$bundle" && rm -rf "$bundle.failed"
    echo "restored" > "$failed"
    open "$bundle"; exit 1
  fi
done
echo "ok"
`;

export const WIN_HELPER = `param([int]$AppPid, [string]$Installer, [string]$Previous, [string]$Exe, [string]$Marker, [string]$Failed, [int]$Timeout)
$ErrorActionPreference = 'Continue'
"$(Get-Date) install $Installer (previous: $Previous)"
Wait-Process -Id $AppPid -Timeout 120 -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $Marker, $Failed -ErrorAction SilentlyContinue
$p = Start-Process -FilePath $Installer -ArgumentList '/S', '--updated' -Wait -PassThru
"installer exit code $($p.ExitCode)"
if ($p.ExitCode -eq 0) {
  Start-Process -FilePath $Exe
  $t = 0
  while (-not (Test-Path -LiteralPath $Marker) -and $t -lt $Timeout) { Start-Sleep -Seconds 1; $t++ }
  if (Test-Path -LiteralPath $Marker) { 'ok'; exit 0 }
  'the new version did not report healthy'
  Get-Process | Where-Object { $_.Path -eq $Exe } | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2
}
if ($Previous -and (Test-Path -LiteralPath $Previous)) {
  'restoring the previous version'
  Start-Process -FilePath $Previous -ArgumentList '/S', '--updated' -Wait | Out-Null
  Set-Content -LiteralPath $Failed -Value 'restored'
}
Start-Process -FilePath $Exe
exit 1
`;
