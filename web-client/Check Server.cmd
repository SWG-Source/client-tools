@echo off
setlocal DisableDelayedExpansion
set "NoDefaultCurrentDirectoryInExePath=1"
if not defined SystemRoot exit /b 1
if not exist "%~dp0check.js" (
    echo Please unpack the ZIP first: right-click it and choose Extract All.
    echo Then run this file again from the new folder.
    pause
    exit /b 1
)
set "NODE_EXE="
if exist "%~dp0runtime\node.exe" (
    set "NODE_EXE=%~dp0runtime\node.exe"
) else (
    for /f "delims=" %%I in ('^""%SystemRoot%\System32\where.exe" "$PATH:node.exe"^" 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%I"
)
if not defined NODE_EXE (
    echo Could not find node.exe on PATH.
    echo Install Node.js 24 or newer from https://nodejs.org/ or use the Windows package, which includes it.
    pause
    exit /b 1
)
"%NODE_EXE%" "%~dp0check.js"
set "RESULT=%ERRORLEVEL%"
pause
exit /b %RESULT%
