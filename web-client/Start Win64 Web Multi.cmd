@echo off
setlocal DisableDelayedExpansion
rem Use the stock launcher and its runtime checks, port ownership and stop command.
if not exist "%~dp0Start Web Client.cmd" (
    echo Run this shortcut from the complete web-client folder.
    echo Restore missing files from your source checkout and try again.
    pause
    exit /b 1
)
set "SWG_NATIVE_SHARED_GPU=1"
set "SWG_WIN64_GATEWAY=1"
"%~dp0Start Web Client.cmd"
