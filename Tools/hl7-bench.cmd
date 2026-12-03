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

set "ADOPT="
if exist "hl7-bench\launch.ts" goto run

rem First run in this folder: there is no bench yet, so nothing to hand over to.
rem Unpack the newest hl7-bench-*.zip from the incoming folder (beside the
rem workspaces, or HL7_BENCH_INCOMING) with Windows own tar.exe, then let
rem launch.ts record it as installed (--adopt) so it is not offered again.
set "INCOMING=%HL7_BENCH_INCOMING%"
if "%INCOMING%"=="" set "INCOMING=%~dp0..\incoming"
set "ZIP="
for /f "delims=" %%f in ('dir /b /a-d /o-d "%INCOMING%\hl7-bench-*.zip" 2^>nul') do if not defined ZIP set "ZIP=%%f"
if not defined ZIP goto nozip
echo First run in this folder: unpacking %ZIP% ...
"%SystemRoot%\System32\tar.exe" -xf "%INCOMING%\%ZIP%" -C "%~dp0."
if errorlevel 1 goto badzip
if not exist "hl7-bench\launch.ts" goto badzip
powershell -NoProfile -NonInteractive -Command "Get-ChildItem -LiteralPath 'hl7-bench' -Recurse | Unblock-File" >nul 2>nul
set "ADOPT=--adopt"
goto run

:nozip
echo hl7-bench is not in this folder yet, and there is no hl7-bench-*.zip in
echo %INCOMING%
echo Put the zip there, then double-click again.
pause
exit /b 1

:badzip
echo Could not unpack %ZIP% into this folder. Read the message above.
pause
exit /b 1

:nobun
echo bun was not found.
echo Download bun.exe and put it next to this file, or install bun so that
echo "bun" works in a terminal, then double-click again.
pause
exit /b 1

:run
"%BUN%" hl7-bench\launch.ts %ADOPT% %*
set "CODE=%errorlevel%"
if not "%CODE%"=="0" (
  echo.
  echo hl7-bench stopped with exit code %CODE%. Read the message above.
  pause
)
exit /b %CODE%
