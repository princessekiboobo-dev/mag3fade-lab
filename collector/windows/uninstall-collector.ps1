# Mag3Lab Collector uninstaller.
# Removes the scheduled task, installed app/venv and launcher scripts.
# By default the local pairing config and queue are kept; use -RemoveData to
# delete collector.json, the local queue database and logs as well.

[CmdletBinding()]
param(
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "Mag3Lab"),
  [string]$TaskName = "Mag3LabCollector",
  [switch]$RemoveData
)

$ErrorActionPreference = "Stop"
$InstallDir = [System.IO.Path]::GetFullPath($InstallDir)

try {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction Stop
  Write-Host "Removed scheduled task '$TaskName'."
} catch {
  Write-Host "No scheduled task '$TaskName' found (or it could not be removed)."
}

# Stop only python processes that belong to this install directory.
try {
  Get-CimInstance Win32_Process -Filter "Name = 'python.exe' OR Name = 'pythonw.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine -like "*$InstallDir*" } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
} catch {
  Write-Warning "Could not check for running collector processes: $($_.Exception.Message)"
}

foreach ($item in @("app", ".venv")) {
  $path = Join-Path $InstallDir $item
  if (Test-Path $path) {
    Remove-Item -Recurse -Force $path
    Write-Host "Removed $path"
  }
}
foreach ($file in @("run-collector.bat", "pair-collector.bat", "doctor-collector.bat", "status-collector.bat")) {
  $path = Join-Path $InstallDir $file
  if (Test-Path $path) { Remove-Item -Force $path }
}

if ($RemoveData) {
  foreach ($pattern in @("collector.json", "outbox.sqlite3", "outbox.sqlite3-wal", "outbox.sqlite3-shm", "collector.log", "collector.log.1", "collector.log.2", "collector.log.3")) {
    $path = Join-Path $InstallDir $pattern
    if (Test-Path $path) { Remove-Item -Force $path }
  }
  Write-Host "Removed local pairing config, queue and logs."
} else {
  Write-Host "Kept collector.json, the local queue and logs. Revoke the collector token in Mag3Lab Settings if this VPS will no longer be used."
}

Write-Host ""
Write-Host "Server-side note: revoke the collector in Mag3Lab > Connections & Settings so its token stops working immediately." -ForegroundColor Yellow
