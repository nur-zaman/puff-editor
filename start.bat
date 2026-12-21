@echo off
rem Starts Puff Editor. Usage: start.bat [workspace folder]   (or set PUFF_WORKSPACE)
cd /d "%~dp0"
if not "%~1"=="" set "PUFF_WORKSPACE=%~f1"
if not exist node_modules call npm ci || exit /b 1
node tools\fetch-rhubarb.mjs || echo Rhubarb could not be fetched; lip sync generation will fail until it is.
node tools\setup-workspace.mjs || exit /b 1
call npm run dev
