@echo off
setlocal DisableDelayedExpansion
set "NoDefaultCurrentDirectoryInExePath=1"
if not defined SystemRoot exit /b 1
if not exist "%~dp0tools\launcher.mjs" (
    echo Run this shortcut from the complete web-client folder.
    echo Restore missing files from your source checkout and try again.
    pause
    exit /b 1
)
rem Runs tools\launcher.mjs with node.exe, so it works under the default Windows script policy.
set "NODE_EXE="
set "NODE_ATTR="
if exist "%~dp0runtime\node.exe" if not exist "%~dp0runtime\node.exe\" (
    for %%I in ("%~dp0runtime\node.exe") do set "NODE_ATTR=%%~aI"
)
if defined NODE_ATTR (
    if /i not "%NODE_ATTR%"=="%NODE_ATTR:l=%" (
        echo Refusing reparse-point runtime\node.exe.
        pause
        exit /b 1
    )
    set "NODE_EXE=%~dp0runtime\node.exe"
) else (
    for /f "delims=" %%I in ('^""%SystemRoot%\System32\where.exe" "$PATH:node.exe"^" 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%I"
    if not defined NODE_EXE for %%I in (node.exe) do set "NODE_EXE=%%~$PATH:I"
)
if not defined NODE_EXE (
    echo Could not find node.exe in runtime\ or on PATH.
    echo Install Node.js 24 or newer for Windows from https://nodejs.org/ and add it to PATH.
    pause
    exit /b 1
)
"%NODE_EXE%" "%~dp0tools\launcher.mjs" folder
set "RESULT=%ERRORLEVEL%"
if not "%RESULT%"=="0" pause
exit /b %RESULT%
