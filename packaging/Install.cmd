@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
cd /d "%~dp0" || exit /b 1
".\app\node.exe" ".\install.mjs" %1
if errorlevel 1 (
  echo Installation or launch failed. Extract the entire ZIP first.
  pause
  exit /b 1
)
