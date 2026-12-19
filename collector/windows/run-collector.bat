@echo off
setlocal
set "PYTHONPATH=%~dp0app"
if not exist "%~dp0.venv\Scripts\python.exe" (
  echo Mag3Lab Collector is not installed in this folder. Run install-collector.ps1 first.
  exit /b 1
)
if not exist "%~dp0collector.json" (
  echo Mag3Lab Collector is not paired. Run pair-collector.bat first.
  exit /b 1
)
"%~dp0.venv\Scripts\python.exe" -m mag3lab_collector run --config "%~dp0collector.json" %*
