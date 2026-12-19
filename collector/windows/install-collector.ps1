# Mag3Lab Collector installer for a Windows VPS.
# Run from the extracted mag3lab-collector folder:
#   powershell -ExecutionPolicy Bypass -File .\install-collector.ps1
#
# What it does:
#   1. Copies the collector to %LOCALAPPDATA%\Mag3Lab\app
#   2. Creates an isolated Python virtual environment in %LOCALAPPDATA%\Mag3Lab\.venv
#   3. Installs the MetaTrader5 Python package into that environment
#   4. Runs the interactive pairing wizard (one-time code from Mag3Lab Settings)
#   5. Optionally registers a Windows Scheduled Task to start at logon
#
# The collector is read-only. It never asks for a broker login or password and
# never receives a Supabase service-role key.

[CmdletBinding()]
param(
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "Mag3Lab"),
  [string]$Python = "python",
  [int]$BackfillDays = 90,
  [switch]$SkipPair,
  [switch]$RegisterTask,
  [string]$TaskName = "Mag3LabCollector"
)

$ErrorActionPreference = "Stop"

if (-not [System.Runtime.InteropServices.RuntimeInformation]::IsOSPlatform([System.Runtime.InteropServices.OSPlatform]::Windows)) {
  throw "This installer runs on Windows only. The collector needs the Windows MetaTrader 5 terminal."
}

$SourceRoot = $PSScriptRoot
if (-not (Test-Path (Join-Path $SourceRoot "mag3lab_collector"))) {
  $SourceRoot = Split-Path -Parent $PSScriptRoot
}
if (-not (Test-Path (Join-Path $SourceRoot "mag3lab_collector"))) {
  throw "Could not find the mag3lab_collector package next to this script. Extract the whole ZIP before running it."
}

Write-Host "== Mag3Lab Collector installer ==" -ForegroundColor Cyan

# Check Python 3.10+ is available.
try {
  $pyVersion = & $Python -c "import sys; print('%d.%d' % sys.version_info[:2]); raise SystemExit(0 if sys.version_info >= (3, 10) else 1)"
  if ($LASTEXITCODE -ne 0) { throw "Python 3.10 or newer is required." }
} catch {
  throw "Python 3.10+ was not found as '$Python'. Install Python from https://www.python.org/downloads/ (tick 'Add python.exe to PATH'), then run this installer again."
}
Write-Host "Using Python $pyVersion"

$InstallDir = [System.IO.Path]::GetFullPath($InstallDir)
$AppDir = Join-Path $InstallDir "app"
$VenvDir = Join-Path $InstallDir ".venv"
$ConfigPath = Join-Path $InstallDir "collector.json"

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
if (Test-Path $AppDir) { Remove-Item -Recurse -Force $AppDir }
New-Item -ItemType Directory -Force -Path $AppDir | Out-Null

Copy-Item -Recurse -Force (Join-Path $SourceRoot "mag3lab_collector") (Join-Path $AppDir "mag3lab_collector")
foreach ($file in @("requirements.txt", "pyproject.toml")) {
  $src = Join-Path $SourceRoot $file
  if (Test-Path $src) { Copy-Item -Force $src (Join-Path $AppDir $file) }
}
if (Test-Path (Join-Path $SourceRoot "README.md")) {
  Copy-Item -Force (Join-Path $SourceRoot "README.md") (Join-Path $AppDir "README.md")
}

# Create the virtual environment if needed.
$VenvPython = Join-Path $VenvDir "Scripts\python.exe"
if (-not (Test-Path $VenvPython)) {
  Write-Host "Creating virtual environment in $VenvDir ..."
  & $Python -m venv $VenvDir
  if ($LASTEXITCODE -ne 0) { throw "Could not create the virtual environment." }
}

Write-Host "Installing collector dependencies (MetaTrader5) ..."
& $VenvPython -m pip install --disable-pip-version-check --quiet --upgrade pip
& $VenvPython -m pip install --disable-pip-version-check --quiet -r (Join-Path $AppDir "requirements.txt")
if ($LASTEXITCODE -ne 0) {
  throw "pip install failed. Check internet access on the VPS and confirm that Python 3.10+ 64-bit is installed."
}

function Write-Launcher {
  param([string]$FileName, [string]$Arguments)
  $content = "@echo off`r`nsetlocal`r`nset `"PYTHONPATH=%~dp0app`"`r`n`"%~dp0.venv\Scripts\python.exe`" -m mag3lab_collector $Arguments`r`n"
  Set-Content -Path (Join-Path $InstallDir $FileName) -Value $content -Encoding ASCII
}

Write-Launcher -FileName "run-collector.bat" -Arguments 'run --config "%~dp0collector.json" %*'
Write-Launcher -FileName "pair-collector.bat" -Arguments 'pair --config "%~dp0collector.json" --backfill-days ' + $BackfillDays + ' %*'
Write-Launcher -FileName "doctor-collector.bat" -Arguments 'doctor --config "%~dp0collector.json" %*'
Write-Launcher -FileName "status-collector.bat" -Arguments 'status --config "%~dp0collector.json" %*'
$RunBat = Join-Path $InstallDir "run-collector.bat"

if (-not $SkipPair) {
  if (Test-Path $ConfigPath) {
    Write-Host "Existing config found at $ConfigPath - keeping the current pairing." -ForegroundColor Yellow
    Write-Host "To pair again, run: $(Join-Path $InstallDir 'pair-collector.bat')"
  } else {
    Write-Host ""
    Write-Host "Pairing wizard" -ForegroundColor Cyan
    Write-Host "Have ready: Supabase URL, public anon key, and a one-time pairing code from Mag3Lab > Connections & Settings."
    Write-Host "The pairing code expires after 10 minutes. Your broker password is NOT needed." -ForegroundColor Yellow
    & $VenvPython -m mag3lab_collector pair --config $ConfigPath --backfill-days $BackfillDays
    if ($LASTEXITCODE -ne 0) {
      throw "Pairing was not completed. Generate a fresh pairing code in Mag3Lab Settings and run pair-collector.bat."
    }
  }
}

$paired = Test-Path $ConfigPath
if ($RegisterTask) {
  if (-not $paired) {
    Write-Warning "Skipping scheduled task registration because the collector is not paired yet."
  } else {
    try {
      $action = New-ScheduledTaskAction -Execute $RunBat -WorkingDirectory $InstallDir
      $trigger = New-ScheduledTaskTrigger -AtLogOn
      $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
      Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Description "Mag3Lab read-only MetaTrader 5 collector" -Force | Out-Null
      Write-Host "Scheduled task '$TaskName' registered (starts at logon)." -ForegroundColor Green
      Start-ScheduledTask -TaskName $TaskName
      Write-Host "Scheduled task started."
    } catch {
      Write-Warning "Could not register the scheduled task: $($_.Exception.Message)"
      Write-Warning "You can start the collector manually with: `"$RunBat`""
      Write-Warning "Or register it from an elevated PowerShell using Register-ScheduledTask / schtasks."
    }
  }
}

Write-Host ""
Write-Host "Installation folder : $InstallDir"
Write-Host "Config file         : $ConfigPath"
Write-Host "Log file            : $(Join-Path $InstallDir 'collector.log')"
Write-Host "Local queue DB      : $(Join-Path $InstallDir 'outbox.sqlite3')"
Write-Host ""
Write-Host "Next steps:" -ForegroundColor Cyan
Write-Host "  1. Start the standard MetaTrader 5 terminal and log in to your Exness account. Keep the terminal running."
Write-Host "  2. Test the pairing and terminal with: `"$(Join-Path $InstallDir 'doctor-collector.bat')`""
Write-Host "  3. Start collection with:              `"$RunBat`""
if (-not $RegisterTask) {
  Write-Host "     (or re-run this installer with -RegisterTask to start automatically at logon)"
}
Write-Host "  4. Open Mag3Lab > Live Monitor and Connections & Settings. The account appears after the first snapshot."
Write-Host ""
Write-Host "The collector is read-only: it never places, modifies or closes trades." -ForegroundColor Green
