@echo off
rem Starts Puff Editor. Usage: start.bat [workspace folder]   (or set PUFF_WORKSPACE)
rem The argument is resolved against the folder start.bat is run from, before changing directory.
if not "%~1"=="" set "PUFF_WORKSPACE=%~f1"
cd /d "%~dp0"
if not exist node_modules call npm ci || exit /b 1
node tools\fetch-rhubarb.mjs || echo Rhubarb could not be fetched; lip sync and renders will fail until it is. Run start.bat again, or npm run setup.
node tools\setup-workspace.mjs || exit /b 1
call npm run dev
