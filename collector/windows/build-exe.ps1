# OPTIONAL, UNTESTED helper: build a standalone Windows executable with PyInstaller.
#
# The supported installation path is install-collector.ps1, which runs the
# collector with Python 3.10+ and the MetaTrader5 package. This script is
# provided only as a starting point for an offline EXE build on Windows and has
# NOT been built or tested by the Mag3Lab project.
#
# Requirements on the Windows build machine: Python 3.10+ 64-bit, internet
# access to install PyInstaller/MetaTrader5, and the MetaTrader 5 terminal
# installed on the VPS that will run the EXE.

[CmdletBinding()]
param(
  [string]$OutputDir = (Join-Path $PSScriptRoot "dist")
)

$ErrorActionPreference = "Stop"
$SourceRoot = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path (Join-Path $SourceRoot "mag3lab_collector"))) {
  $SourceRoot = $PSScriptRoot
}
if (-not (Test-Path (Join-Path $SourceRoot "mag3lab_collector"))) {
  throw "Could not find mag3lab_collector next to this script."
}

Write-Host "Installing build dependencies (PyInstaller, MetaTrader5) ..."
& python -m pip install --disable-pip-version-check --quiet pyinstaller "MetaTrader5>=5.0.45"
if ($LASTEXITCODE -ne 0) { throw "pip install failed." }

$entry = Join-Path $env:TEMP "mag3lab_collector_entry.py"
Set-Content -Path $entry -Value "from mag3lab_collector.cli import main`r`nif __name__ == '__main__':`r`n    raise SystemExit(main())`r`n" -Encoding ASCII

Push-Location $SourceRoot
try {
  & python -m PyInstaller --noconfirm --clean --onefile --name mag3lab-collector `
    --paths $SourceRoot --collect-all MetaTrader5 --distpath $OutputDir --workpath (Join-Path $env:TEMP "mag3lab-pyi-build") --specpath (Join-Path $env:TEMP "mag3lab-pyi-spec") `
    $entry
  if ($LASTEXITCODE -ne 0) { throw "PyInstaller build failed." }
} finally {
  Pop-Location
}
Write-Host "Built $(Join-Path $OutputDir 'mag3lab-collector.exe') (optional, untested build)."
Write-Host "Usage: mag3lab-collector.exe pair   /   mag3lab-collector.exe run --config <path>"
