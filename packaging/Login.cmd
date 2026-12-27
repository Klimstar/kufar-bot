@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
cd /d "%~dp0.." || exit /b 1
".\app\node.exe" ".\app\main.js" login
if errorlevel 1 pause
