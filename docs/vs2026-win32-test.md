# Test the VS2026 Win32 client

For the opt-in five-file build without dPVS, use [the native Win32 guide](win32-native.md).

This branch builds the Release game client and its dependencies. The solution still defaults to v120 for legacy builds. Use the Python driver below for VS2026. Editors, Debug, Optimized and x64 are outside this test.

## Build on a clean Windows machine

Use a machine without VS2013, its build tools, or copied VS2013 SDK directories. Install Git for Windows including Git Bash, Python 3.14 or later and Visual Studio 2026 with Desktop development with C++, the v145 x86/x64 MSVC tools, C++ CMake tools for Windows and a Windows SDK. The initial build used MSVC 14.50.35717 and Windows SDK 10.0.26100.0. Keep the checkout path short and free of spaces.

Leave the laptop clean. Skip every installer in `deps`. Do not copy any build outputs,
SDKs, DLLs, old Visual C++ redistributables or game installation into the checkout.
Do the compile and audit before copying a separate game folder for playtesting.
If the build fails, keep the log and check the first error before installing anything.

The first build needs Internet access to download [zlib 1.4](https://zlib.net/)
and [libxml2 2.15.4](https://download.gnome.org/sources/libxml2/2.15/).
The driver verifies SHA-256, then builds x86 static libraries with the VS-bundled
CMake and Ninja under `src/compile/win32/vendor145`. The install prefix is local
to that checkout. Subsequent builds reuse the cache. The build still uses
repository-supplied third-party code and libraries.

Open **x86 Native Tools Command Prompt for VS 2026**. These commands use cmd.exe syntax. Use a fresh local checkout of feature/win32-shaders or extract the private source kit into a new directory. For the kit, read START-HERE.txt instead of running git rev-parse.

```bat
cd /d C:\swg-v145
git rev-parse HEAD
where cl
where msbuild
echo %VSCMD_ARG_TGT_ARCH%
echo %WindowsSDKVersion%
python --version
python tools\build-vs2026\build.py > "%TEMP%\swg-v145-build.log" 2>&1
echo Build exit code %ERRORLEVEL%
findstr /C:"Compression and XML tests passed" /C:"No VS2013 markers" /C:"Stream tests passed" /C:"error " "%TEMP%\swg-v145-build.log"
dumpbin /headers src\compile\win32\SwgClient\Release\SwgClient_r.exe | findstr /i "machine linker"
dumpbin /dependents src\compile\win32\SwgClient\Release\SwgClient_r.exe
```

Expect x86, a successful stream test, build exit code 0, and a PE32 x86 executable. Review the build log if the exit code is nonzero. The driver rebuilds STLport, runs its regression test and builds the SwgClient solution target. Use `python tools\build-vs2026\build.py --streams-only` to isolate the library test.

## Check the build before packaging

A full build runs the dependency audit automatically. To repeat it from the same VS2026 prompt, run `python tools\build-vs2026\audit.py`. It checks for x86 binaries, compiler and linker tracking logs for all six deliverables, VS2013 path markers in Release input logs, and legacy runtime names in direct DLL imports. Use a fresh checkout to avoid stale tracking logs. This check cannot cover dynamically loaded components, statically linked vendor internals or every library search path. Keep the separate build test on a machine without VS2013.

For the optional crash formatter check, run `python tools\build-vs2026\build.py --streams-only --check-crash-summary`. Expect both stream and crash summary tests to pass. If Windows blocks the test executable, record the error and any protection alert. Leave protection enabled and report the test as blocked.

## Vertex assembly check

From a VS2026 x86 prompt in the repository root, run this optional comparison
on a machine with the system D3DCompiler 47 assembler.

```cmd
cd tools\build-vs2026
python -c "import vendor; vendor.test_vertex_assembly()"
```

The test compares both profiles with three texture registers, an include
and a missing-file error. Assembly shaders require the Windows system
d3dcompiler_47.dll with D3DAssemble. Both HLSL profiles use D3DCompile
from that same DLL. For vs_1_1 the renderer batches the four point light
weights in memory to fit the 128-slot limit. Check point lights, water and
terrain when testing that profile. The fixed-function renderer does not
need the compiler. Do not copy a
compiler DLL into the game folder. In a shader-enabled renderer check the
sky, terrain, reflective equipment, moving characters and weapon effects.
Compare the same scene against the previous build. For failures record the
shader name, renderer DLL and any error code. Keep the asset archives unchanged.

## Skeletal mesh check

The Release renderer no longer builds an unused D3DX mesh optimizer. The
audit checks all three renderer objects for legacy mesh creation calls.
Rotate the camera around a moving character, change equipment and ride a
vehicle. Compare silhouettes, clothing and attachments with the fallback.

## Developer texture export

The Win32 Release client already skips Graphics::writeImage. The renderer
now excludes its developer-only texture export code too. The audit checks
all three renderers for D3DX9 object references and the Release logs for legacy library inputs. Run the audit before cleaning the build intermediates.
Normal screenshot capture and DDS loading are independent of these UI dumps.

## BMP screenshots

On a Windows machine with a working Direct3D 9 display, run
"python tools/build-vs2026/bmptest.py" from the VS2026 x86 prompt in the
repository root. This optional check compares cropped XRGB and ARGB captures
against D3DX9, verifies the saved pixels independently and checks non-lockable
render targets. The 2x multisample case runs when the adapter supports it.

For a gameplay check, select BMP under Options > Graphics. Move the game
window away from the desktop origin and press Print Screen. Open the new
BMP in the test client's screenshots folder. Check that the image contains
only the game area, with upright text, expected colors and all four corners.
Restore the previous screenshot format afterward.

## Renderer matrix checks

The two shader-capable renderers now use DirectXMath from the Windows SDK.
The fixed-function path still uses D3DMATRIX and SetTransform. The standard
build uses a scalar reference for matrix calculations and checks DXT1 through
DXT5 blocks without a GPU. It requires no D3DX9 library.

The optional vertex, BMP, surface and matrix comparisons require a full
checkout with the original D3DX9 reference library. They are unavailable in
the filtered source kit. The game does not link that library.

To compare matrix results separately from a VS2026 x86 native tools prompt in the repo root, run

```cmd
cd tools\build-vs2026
python -c "import vendor; vendor.test_matrix()"
```

The test compares both shader layouts across 16,384 cases. It checks the
world-to-projection product and all eight shader registers without a tolerance.
For playtesting, orbit the camera around a stationary character, zoom in and
out, then ride past buildings and turn sharply. Watch for jitter, missing
geometry, displaced equipment and objects moving with the camera. Compare
the same location with the previous native Unicode client.

## Native Windows Unicode APIs

The v145 Release Win32 executable now links directly to Windows Unicode APIs.
The legacy projects retain their own build inputs. This change does not
alter the game's text encoding, fonts or network protocol.

Keep the previous client intact. Omit unicows.dll when making the new test
copy, or move that file out of the copy before launch. The audit checks the
linker inputs and both narrow and UTF-16 DLL names in the six game outputs.
Launch directly, log in and paste a short string such as "Café" into the chat
box. Compare it to the previous client and clear the box without sending.
Take a screenshot, exit normally and reconnect. Check that preferences persist.

## Windows SDK and DirectX 9

Keep the PCRE2 playtest folder intact and use a separate copy. After building,
check that the audit passes for all six x86 outputs. Each renderer links the
SDK's D3D9, DXGUID and DirectDraw libraries. SwgClient links the SDK's
DirectInput 8 and DXGUID libraries. The runtime graphics API remains Direct3D 9.

In game, test keyboard movement, mouse look and camera zoom. Ride a vehicle
past terrain and buildings, then inspect clothing, foliage edges, water and
reflections at a few distances. Switch away and back in fullscreen to exercise
device reset when available. Compare a JPEG screenshot with the previous
client under similar lighting. Report any missing textures, flicker, lost
input or reset failures along with the renderer DLL in use.

## Command filters

The Release Win32 build downloads PCRE2 10.50, checks its SHA-256 and builds
the 8-bit static library without JIT. No Perl installation or PCRE DLL is needed.
The mount and scene parsers use narrow, case-sensitive patterns by default.
Test the actual command matcher from the VS2026 x86 prompt after building dependencies:

```cmd
cd tools\build-vs2026
python -c "import vendor; vendor.test_regex()"
```

The test covers reuse, case handling, animation paths, invalid syntax, empty
and omitted filters, and more than ten capture groups. Normal login and movement
alone do not exercise these filters. Legacy tools keep their original PCRE path.

## JPEG screenshots

The Release Win32 driver downloads [libjpeg-turbo 3.2.2](https://github.com/libjpeg-turbo/libjpeg-turbo/releases/tag/3.2.2)
and verifies SHA-256 before building the static x86 library. SIMD is disabled
to avoid a separate assembler requirement on clean machines. All three
Direct3D 9 renderers use the same encoder. The non-v145 fallback remains
available through the original project configuration.

The vendor test encodes a cropped BGRX buffer with row padding, decodes the
JPEG and verifies dimensions, color order, orientation and quality settings.
It also tests an invalid output directory and an invalid stride. The audit
checks each renderer for local JPEG headers and the static library.

In the separate client copy, select JPEG screenshots and capture a scene with
distinct red and blue details. Check the newest file in `screenshots` at the
game resolution. Try a moved window and a second quality setting. Check that
the crop follows the game window and no row slants or red/blue swaps appear.
Confirm rendering resumes. DDS texture loading remains a separate test.

## Experimental Win32 game audio

The v145 client builds miniaudio 0.11.23 from its SHA-256 pinned upstream
header. The driver builds swgaudio.lib outside STLport. No Miles installer,
SDK or plugin directory is required. The earlier movie build 241e882e5 is
the Miles comparison client. Keep its folder and the original game intact.

Use a separate test copy without Mss32.dll, the miles folder or binkw32.dll.
After building, run `python -B tools/build-vs2026/audiotest.py C:\SWG-Test`
from the VS2026 x86 developer prompt.

This test reads WAV and MP3 entries from the local sample, music and sound
folders indexed by the SKU archives. It opens each decoder and checks the
first 128 ms or less. Silent introductions are possible. It checks synthetic
stereo positioning, gain, seek, pitch, finite and infinite loops, callback
release and muted device playback. A working output device is required.

In the game, compare the same area against the previous client. Start with
moderate volume. Test menu clicks, music transitions, footsteps, turning
beside a fixed sound source, combat, travel, sliders, muting, a profession
movie and the return to game audio. Check for clipping, stalls, repeating
short effects and music loop gaps. Exit and reconnect.

The first backend targets 48 kHz stereo on the default output device. It
pans using the listener's right axis. Existing game code supplies distance
attenuation. Discrete surround and environmental reverb are unsupported.
Encoded streams are held in memory and decoded in small blocks. Monitor
Win32 memory use and loading stalls. Byte-based loop points use proportional
frame offsets, which can be approximate for variable-bit-rate MP3s.

## Cutscenes

In the test copy only, set `disableCutScenes=0` under `[ClientGame]` in
`user.cfg`. Check several profession videos in character creation with the
volume up. The startup intro setting is separate.

On feature/win32-shaders the v145 client decodes .bik files with a static
FFmpeg 8.1.4 build. The driver downloads SHA-256 pinned FFmpeg source and
a GNU Make host tool from MSYS2. Git Bash runs the configure and make steps.
The generated decoder and game remain x86. Allow several minutes on first
build. If a configure probe is blocked, keep the logs, leave security settings
unchanged and stop. The Win32 control at 95eb6fec9 still uses the old DLL.

The new player streams from TreeFile, uses the existing graphics renderer
and sends PCM to the default Windows waveOut device. Game sound uses
miniaudio. FFmpeg networking and command-line utilities are disabled. Keep this
build private pending review of source and static linking obligations.

After building, run `python -B tools/build-vs2026/movietest.py C:\SWG-Test`
against a local game copy. This checks all 13 original uncompressed movies
in sku0_client.toc for frame decoding, non-silent PCM, duration, reopening,
muted Windows audio submission, pause/resume and early teardown. It cannot confirm audible output,
lip sync or the in-game renderer. For the live test, use a separate game
copy without binkw32.dll. Watch
a profession movie through the end, skip another, replay and return to play.
Confirm that effects and music resume and check clean exit and reconnect.

## Voice and reporting checks

Vivox voice chat and Blat email reporting have been removed from the game.
The shared command table still recognizes the old voice invite and kick hooks
as no-ops. Existing voice preferences should have no effect. Test an old profile,
text chat, group invitations and the player radial menu. Check that no voice bar
or speaker indicator appears. No Discord software is required.
Local crash reports and the server ticket path remain separate. Check the ticket
form without submitting a live test ticket.

## Retired Trading Card Game integration

The last revision with the old launcher is `b695767e65419668bb6d7c1c9934256dca773c8f`.
For a future rebuild, inspect the old manager, control and window under
`src/game/client/library/swgClientUserInterface/src/shared` and the wrapper under
`src/external/3rd/library/libEverQuestTCG`. For example, from the repository root run

```bat
git show b695767e6:src/game/client/library/swgClientUserInterface/src/shared/core/SwgCuiTcgManager.cpp
```

The wrapper remains in the solution for older tools. The game no longer registers the
window, reads the launch settings or runs the launcher update loop. The Release game
target also drops the Qt and Mozilla libraries. The debug browser source remains.
The audit checks the game link log and launcher markers in the executable.
Keep any existing installation files in place. Testers only need the six-file update.

On Kuat, open the HUD menu and inventory, inspect an existing TCG card if available,
and check that the original item and radial menu still work. Confirm that opening the
menu and exiting the game produce no TCG login, missing DLL or window errors.
The shared card type and account feature bit are still used for compatibility.

## Logitech G15 LCD removal

The Win32 game no longer starts the keyboard display or sends HUD and chat data to it.
The audit rejects `lcdui.lib` and `lgLcd.lib` in the game link log. Existing
`disableG15Lcd` settings are ignored. No changes to user configuration or drivers
are needed. After direct startup, switch between chat tabs and check that the HUD
and chat still work after travel. An existing tab named `lcd` is an ordinary chat tab.

## Try the game

Use a separate, complete copy of your working SWG 3.0 installation with your own server settings. Close the test client before copying files. Keep the original installation unchanged. Copy these six outputs from `src\compile\win32\` into the root of the **test copy**. Keep the filenames.

| Build subdirectory | File |
| --- | --- |
| SwgClient\Release | SwgClient_r.exe |
| Direct3d9\Release | gl05_r.dll |
| Direct3d9_ffp\Release | gl06_r.dll |
| Direct3d9_vsps\Release | gl07_r.dll |
| dpvs\Release | dpvs.dll |
| DllExport\Release | DllExport.dll |

Start `SwgClient_r.exe` directly from the test directory. The original SOE LaunchPad is outside the Kuat workflow. Keep updaters pointed at the original installation. The game still needs the original game assets. Use an authorized account and a connection with access to Kuat.

1. Confirm startup reaches login and remains responsive.
2. Enter the world, move, open the inventory and chat, and check effects, music and sound.
3. Try a busy scene and a zone transition. Record how long the session lasts and any problems.
4. Exit normally, restart, reconnect and check that the character loads.

## Phase 1.5 closeout on Kuat (Win32)

After the visibility changes settle, plan one uninterrupted 30 to 60 minute
session with a new character on the candidate build. Use an available slot
and keep existing characters intact. Record the build and session duration.

1. Customize the character, watch a profession movie with sound, and enter
   the world. Check the starting equipment, HUD, inventory and chat.
2. Follow an early quest through NPC dialogue, combat, loot and a turn-in.
   Use starter gear so fights last long enough to see attacks, impacts,
   trails and damage feedback. Listen for missing or overlapping sounds.
3. Equip and remove loot. Check the character and weapon while moving,
   fighting and changing camera distance. Enter a furnished building and
   look through doorways for missing props or objects visible through walls.
4. Exit normally, restart and log into the same character. Confirm equipment,
   inventory and quest progress persisted. Check for new crash reports.

Separately, use the established character and Sith speeder for the v42
regression route. Travel about 2 km out of Mos Eisley, then return at speed
past the Lucky Despot. Repeat to exercise scenery unloading and reloading.
Record the route and any crash time. The exact trigger remains unknown.

## Report results

Include the Git commit, Windows version, MSVC and Windows SDK versions, whether VS2013 was absent, build exit code, and which steps passed. For a failure, include the first error and a short excerpt of the surrounding log. Remove personal paths, credentials and private server details. Keep crash dumps private. Do not commit binaries, account profiles or game assets.

## Crash reports

After an unexpected exit, paste the clipboard into a private text file before copying anything else. If clipboard access failed, use the matching timestamped .txt file from the client working directory. The short report gives the Windows exception code, operation and target address when applicable, module-relative fault address, executable image stamp and size, UTC time, thread ID, and dump status. Callers and source lines are best effort. An engine breakpoint also keeps the original fatal message.

Review the report before sharing. Engine fatal messages and the extra entries in the disk report may contain private data. Keep minidumps and PDBs private. Save the original executable, DLLs and matching PDBs together before rebuilding.

For an EXE frame, use the VS developer prompt with LLVM tools installed. The resolver checks the reported PE stamp and image size before passing offsets to llvm-symbolizer. The stamp is a build hint, not a cryptographic identity. Use the exact build archive.

```bat
python tools\build-vs2026\resolve_crash.py report.txt C:\builds\matching-build\SwgClient_r.exe
```

Pass `--symbolizer` with the full path to llvm-symbolizer.exe if necessary. For DLL-only faults, inspect the minidump with matching module symbols. A standalone formatter regression test is available in `tools/build-vs2026/crashsummarytest.cpp`. It uses synthetic exception records and does not write to the system clipboard.

## Package an experimental build for testers

Keep the stable client available separately. Archive the six tested binaries and their matching PDBs together privately before rebuilding. Save the full source revision as plain ASCII in COMMIT.txt inside that archive. With Python 3.11 or later, run this from the checkout that produced those files, substituting your own paths.

```bat
python tools\build-vs2026\package_test.py C:\SWG-Playtest C:\PrivateBuilds\my-build C:\Experimental
```

The packager checks the build outputs against the playtest copy and private archive. It refuses to overwrite an existing ZIP. Share only the experimental ZIP as a separate prerelease download. Include the copy-first warning in the release notes. Keep stable updates separate and retest shared fixes on both builds.

## Native surface copies

Use a copy of the working game. Check heat distortion around weapons,
transparent foliage, distant objects as mip levels change, and clothing
after a customization change. The renderer preserves the existing DDS files.
It copies same-format blocks directly and converts other formats in memory.
DXT2 and DXT4 color channels can differ by one unit after unpremultiplication
in the comparison test. Compression is lossy.

For the optional GPU comparison, run the following from the repository root
in an x86 VS2026 developer prompt with a Direct3D 9 display.

```cmd
cd tools\build-vs2026
python -c "import vendor; vendor.test_surfaces()"
```

## Open playtest issues

### Waypoint light column disappeared temporarily

**Open.** Reported once with the v22 Win32 visibility trial (aee23ee60).
One light column disappeared, returned after the player moved away and
came back, and stayed visible. The location, exact time, and state of the
radar icon were not recorded. Reproduction on the baseline is unconfirmed.

The complete run contained 709 valid samples, zero skipped static draws,
and no cell or portal disagreements. The log does not track individual
waypoints or particle lifetimes. The cause remains unknown.

To investigate, repeat the approach and retreat with the same waypoint,
camera angle and graphics settings on the staging client and the preserved
baseline. Record distance, time, any doorway crossing, and whether the
radar icon and light column disappear together. If reproducible, trace
world object creation, parent-cell changes and appearance updates in
`ClientWaypointObject.cpp`.

**v24 follow-up (b910065b6).** The waypoint report came from v22, which
logged no particle screen disagreements. In a separate v24 run, one
outdoor sample at 2026-12-21T04:08:24.448Z had a particle effect reported
visible by dPVS whose projected bounds fell beyond the comparison margin.
That sample had seven particle transform reports. The log contains no
owner identity and cannot tie the discrepancy to a specific effect.
The screen comparison cannot suppress a particle draw. Keep the waypoint
issue open pending a repeatable observation.

### Quick camera turn briefly leaves a newly visible object missing

**Open.** In the combined v29 trial (a0767704d), a player turned the
camera away just as an object appeared, then immediately turned back.
The object was briefly absent before appearing again. The delay was
visible, but the capture cannot establish whether the asset reloaded.

Across 540 valid samples, the client recorded 3,264 initial links, no
missing parents at creation or draw time, and no portal disagreements.
One static submission was skipped at 2026-12-21T05:04:18.329Z. Neither
the affected object nor the time of the observation is known, so the
skip cannot be correlated with the symptom.

If it recurs, compare the same turn during initial loading and after the
view settles. Repeat with the combined marker removed and on the preserved
baseline. Check detail selection and fade timing alongside asset loading.

### Ruined tower near Mos Eisley

**Low priority, deferred.** During v30 testing, the ruined tower at the
Tusken village appeared, faded out, then appeared again. The player recalls
this may predate modernization. The capture cannot identify individual
assets or establish the cause. No dedicated retest planned.
