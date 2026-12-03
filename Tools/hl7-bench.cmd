@echo off
rem hl7-bench.cmd -- double-click launcher. Copy this file once into the
rem workspace root, next to bun.exe and .env, then double-click it.
rem
rem It does nothing clever on purpose. It finds bun, hands over to
rem hl7-bench\launch.ts (which checks for a new version, starts the page and
rem opens the browser), and keeps the window open if anything went wrong so the
rem message can be read instead of vanishing.
setlocal
cd /d "%~dp0"

rem bun.exe beside this file wins: that is the copy the workspace was set up
rem with, and it needs no PATH change and no admin rights.
set "BUN=%~dp0bun.exe"
if exist "%BUN%" goto havebun
where bun >nul 2>nul
if errorlevel 1 goto nobun
set "BUN=bun"
:havebun

if exist "hl7-bench\launch.ts" goto run
echo hl7-bench\launch.ts was not found next to this file.
echo Unzip the hl7-bench zip into this folder so that hl7-bench\launch.ts exists,
echo then double-click again.
pause
exit /b 1

:nobun
echo bun was not found.
echo Download bun.exe and put it next to this file, or install bun so that
echo "bun" works in a terminal, then double-click again.
pause
exit /b 1

:run
"%BUN%" hl7-bench\launch.ts %*
set "CODE=%errorlevel%"
if not "%CODE%"=="0" (
  echo.
  echo hl7-bench stopped with exit code %CODE%. Read the message above.
  pause
)
exit /b %CODE%
