# Native Win64 development build

The branch starts at Win32 candidate ba8a0ed3b. It uses selected architecture changes from client-tools 65d0e9336 with the VS2026 native renderer, miniaudio and FFmpeg. Keep the Win32 candidate and the regular game installation separate.

## Build and test

Use a VS2026 x64 developer prompt with v145, CMake, Git for Windows and Python 3.14 or later. Run from the repository root.

```bat
python tools\build-vs2026\build.py --x64 --native-scene
python tools\test-archive-decoders\run.py
python tools\build-vs2026\movietest.py "PATH_TO_TEST_GAME"
python tools\build-vs2026\audiotest.py "PATH_TO_TEST_GAME"
python -m unittest discover -s tools/build-vs2026
```

For incremental changes after building dependencies use `--client-only` with both build flags. The build audits the PE machine types, tracked link inputs and DLL imports. Run `python tools/build-vs2026/audit.py --x64 --native-scene` to repeat the audit. Use the x86 prompt without `--x64` for Win32.

The generated solution is already included. Verify it with the commands below. Omitting `--check` from generate.py rewrites projects from the specified base and can discard subsequent project edits.

```bat
python tools\configure-client-x64\generate.py --base ba8a0ed3b --check
python tools\configure-client-x64\check.py --base ba8a0ed3b
```

## Build with the Web Client

The native source, WebAssembly source and local Node gateway live in this checkout. The default native command above still builds just Win64. For both clients, install Windows Node.js 24 or newer with npm and prepare the [Web Client tools in WSL2](../web-client/native/README.md#local-build-from-a-windows-checkout). Run one command from the repository root in the VS2026 x64 prompt.

```bat
python tools\build-vs2026\build.py --x64 --native-scene --with-web
```

Add `--web-multi` to compile both browser modes. The driver checks web prerequisites first, then builds and audits Win64 before compiling the browser client in WSL2. A failed web compile returns a nonzero status. Retry the web portion alone with `python web-client\tools\build_web.py` or add `--multi` to build both modes. The browser helper uses the committed source and the local SDK.

Use the [native launch steps](#local-launch) for the game executable. To play in the browser, run **Start Win64 Web Client.cmd** or **Start Win64 Web Multi.cmd** inside `web-client`. Select your patched game folder if prompted. The modes use the same local gateway port, 8787 by default. Run **Stop Web Client.cmd** to switch modes or end a session. Closing the native game has no effect on the gateway.

The gateway serves game files from the selected folder and forwards browser traffic to the normal UDP service. Test experimental native login or datagram drivers separately. Keep generated executables, symbols, loaders, Wasm, dependencies, local configuration and all game data out of commits.

## Optional login driver development build

SWG_DATAGRAM_DRIVER enables an experimental injection point in the real game UDP manager. Define it consistently in a separate clean x64 build across the game, sharedNetwork and udplibrary targets. This changes internal native layouts. Never mix objects from builds with different settings. The ordinary Win32 and Win64 builds leave the define off.

GameNetwork::connectAuthenticatedLoginServer accepts a caller-owned, pre-authorized driver. Keep it alive until the last deferred UDP manager is released. LoginConnection preserves the version handshake and sends no password, account name or machine GUID on this path. No production adapter or browser UI calls this entry point yet. The separate server repository's tests/transport runner exercises the shared transport contract against these UDP sources.

## Local launch

Copy the matching Release files from src/compile/x64 into an isolated game directory. Preserve the PDBs from the same build for debugging.

| Project | File |
| --- | --- |
| SwgClient | SwgClient_r.exe |
| DllExport | DllExport.dll |
| Direct3d9 | gl05_r.dll |
| Direct3d9_ffp | gl06_r.dll |
| Direct3d9_vsps | gl07_r.dll |

Launch with that directory as the working directory. Confirm the intended server in login.cfg. The Win32 installer and packaging scripts remain Win32-only. Check login, existing character load, movement, rendering, audio, logout and reconnect before wider testing.

## December 27, 2026 flight test

The tester confirmed atmospheric guns, abilities and movement in a Jedi Starfighter on Rori with Win64 diagnostic build E7041E98 (executable SHA-256 prefix). The first 4,000 trace events include 90 ground projectile sends from the two guns in group 0. Group 0 was selected at mount. No retry-selection event occurred before the trace reached its cap. The earlier silent firing failure remains unexplained. Retest a fresh mount and a return from space with diagnostics disabled before closing the issue.

## Packaging local Win64 QA builds

Run the commands below from the VS2026 x64 prompt. ARCHIVE is a private folder containing all five binaries listed above and their matching PDB files. DEST is a new release directory. Keep symbols and configuration files private.

```bat
python tools\build-vs2026\package_native.py --x64 ARCHIVE DEST
python tools\build-vs2026\check_native_setup.py --x64 DEST\SWG-Native-Win64-BUILDID-Setup.exe ARCHIVE
```

Replace BUILDID with the nine-character prefix printed in the setup filename. Win64 uses SHA-256 of the five-file checksum manifest as its build ID. Win32 continues to use the existing Git revision. The setup program is unsigned and copies the selected source installation into a separate directory.

Candidate 290d3b69a passed the AMD64 audit, 89 tool tests, 39 archive checks and the installer fixture. The candidate replaces the pathfinding integer-to-pointer round trip with a typed pointer and folds both halves of each graphics pointer into a sort hint. Check repeated path searches, interiors, atmospheric weapons before and after space travel, and logout/reconnect on this exact build. The earlier flight test used E7041E98. Leave shipFireDiagnostics off during normal testing.
