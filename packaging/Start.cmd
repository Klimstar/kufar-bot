@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
cd /d "%~dp0.." || exit /b 1
set "mode=launch"
if /i "%~1"=="diagnose" set "mode=diagnose"
".\app\node.exe" ".\app\main.js" %mode%
if errorlevel 1 (
  pause
  exit /b 1
)
