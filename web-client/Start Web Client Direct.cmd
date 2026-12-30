@echo off
setlocal DisableDelayedExpansion
set "NoDefaultCurrentDirectoryInExePath=1"
if not defined SystemRoot exit /b 1
if not exist "%~dp0server.js" (
    echo Run this shortcut from the complete web-client folder.
    echo Restore missing files from your source checkout and try again.
    pause
    exit /b 1
)
pushd "%~dp0" || exit /b 1
set "NODE_EXE="
set "NODE_ATTR="
if exist "runtime\node.exe" if not exist "runtime\node.exe\" (
    for %%I in ("runtime\node.exe") do set "NODE_ATTR=%%~aI"
)
if defined NODE_ATTR (
    if /i not "%NODE_ATTR%"=="%NODE_ATTR:l=%" (
        echo Refusing reparse-point runtime\node.exe.
        popd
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
    popd
    pause
    exit /b 1
)
set "NATIVE_DIR_ATTR="
set "NATIVE_FILE_ATTR="
set "NATIVE_WASM_ATTR="
if exist "native-app\" if exist "native-app\SwgClient.mjs" if not exist "native-app\SwgClient.mjs\" if exist "native-app\SwgClient.wasm" if not exist "native-app\SwgClient.wasm\" (
    for %%I in ("native-app") do set "NATIVE_DIR_ATTR=%%~aI"
    for %%I in ("native-app\SwgClient.mjs") do set "NATIVE_FILE_ATTR=%%~aI"
    for %%I in ("native-app\SwgClient.wasm") do set "NATIVE_WASM_ATTR=%%~aI"
)
set "USE_NATIVE="
if defined NATIVE_DIR_ATTR if defined NATIVE_FILE_ATTR if defined NATIVE_WASM_ATTR if /i "%NATIVE_DIR_ATTR%"=="%NATIVE_DIR_ATTR:l=%" if /i "%NATIVE_FILE_ATTR%"=="%NATIVE_FILE_ATTR:l=%" if /i "%NATIVE_WASM_ATTR%"=="%NATIVE_WASM_ATTR:l=%" set "USE_NATIVE=1"
echo Open the local link below in your browser. Press Ctrl+C here to stop.
if defined USE_NATIVE (
    "%NODE_EXE%" "server.js" --native-app "native-app"
) else (
    "%NODE_EXE%" "server.js"
)
set "RESULT=%ERRORLEVEL%"
popd
if not "%RESULT%"=="0" pause
exit /b %RESULT%
