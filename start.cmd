@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist node_modules\playwright-core\package.json (
  call npm ci --ignore-scripts --no-fund --no-audit
  if errorlevel 1 goto done
)
node --env-file-if-exists=.env main.js launch
:done
pause
