# Native Win32 release candidate

The opt-in Release Win32 build uses a client-owned camera, bounds, cells,
region callbacks and portal walk. It has no dPVS DLL or import library.
Some opaque forward declarations retain the DPVS namespace to avoid changing
the engine's shared handle interfaces. The default build remains the V69 control.

## Build and verify

Use the VS2026 x86 developer prompt and prerequisites in
[the Win32 build guide](vs2026-win32-test.md). From the repository root run

```bat
python tools\build-vs2026\build.py --native-scene
python tools\build-vs2026\audit.py --native-scene
python -B -m unittest discover -s tools\build-vs2026
python -B tools\build-vs2026\test_scene_layouts.py --game E:\SWG-Win32-Staging
```

The optional --game path selects an existing test client for read-only
portal graph checks. The native test compares the on-demand walk from every
starting cell with an independent eight-step search using full-screen
openings. In-game testing is still required for clipping and rendering.

The driver generates a temporary solution without the legacy provider and
builds SwgClient using SwgNativeScene=true. Native and comparison modes are
mutually exclusive. The default, comparison and native builds share output
directories. Archive each build before switching. For an incremental link
after the vendor dependencies have been built, run the following from
tools\build-vs2026 in the same prompt.

```bat
python -B -c "import build; build.build_client(True)"
```

## Release dependency checks

Use a fresh checkout for verification. The first build fetches seven
SHA-256 pinned inputs. On a machine with slow downloads, the files below
can be copied individually from a trusted source cache into
`src/compile/win32/vendor145`. The build checks each digest again.
Leave extracted trees, object files, libraries and prior CMake caches behind.

| Input | Use |
| --- | --- |
| pcre2-10.50.tar.gz | Command and animation search |
| libjpeg-turbo-3.2.2.tar.gz | JPEG screenshots |
| zlib-1.4.tar.gz and libxml2-2.15.4.tar.xz | Compression and XML |
| miniaudio.h (0.11.23) | Audio decoding and playback |
| ffmpeg-8.1.4.tar.xz | Bink movie and audio decoding |
| make-4.4.1-3-x86_64.pkg.tar.zst | Build tool for FFmpeg |

Release rebuilds the repository's STLport 4.5.3 with the x86 toolchain.
Its iostream.cpp deliberately uses a private initialization segment for
placement construction of stream objects. MSVC reports C4075 there.
Require the stream regression test to pass and review other warnings.
The FFmpeg configure step retries a busy test.exe output for up to three
additional attempts. Persistent LNK1104 errors invalidate the configuration.

The five-file native build uses Direct3D 9 and loads the system
`d3dcompiler_47.dll` for shaders. TrackIR support checks the user's registry
for an optional NPClient.dll. The direct import audit cannot identify every
runtime load. Optional renderer comparisons link legacy D3DX9 as a reference.
The Release renderer uses the Windows SDK. Release omits the old video
capture SDK headers. Keep game data, test executables and SDK files out
of the client overlay.

Use the source checkout and a separate game folder for read-only media checks.

```bat
python -B tools\build-vs2026\audiotest.py E:\SWG-Win32-Staging
python -B tools\build-vs2026\movietest.py E:\SWG-Win32-Staging
```

## Test scope

Install in a fresh copy of a working client, preserving your existing data
and local server settings. The five native build outputs are SwgClient_r.exe,
gl05_r.dll, gl06_r.dll, gl07_r.dll and DllExport.dll. Leave dpvs.dll,
unicows.dll and comparison markers out of the copy. Launch SwgClient_r.exe
directly. Return to the original folder for rollback.

The native camera uses conservative bounds and an eight-level cell traversal.
Only the first reachable entrance to each room triggers its doorway callback.
With scissoring enabled, each neighboring room draws once within a rectangle
enclosing all its visible openings. Object tests still use individual windows.
Native Win32 Release enables camera-cell occlusion by default. Minimum
coverage and visibility logging remain off unless explicitly enabled.
The renderer still honors the per-view occlusion and frustum switches.
Region activation uses bounding sphere intersections. Doorway edges, light
selection, detail transitions, shadows and performance need in-game validation.
The native path does not depend on comparison logging. V69's proposed
near-plane and edge handling still needs gameplay confirmation.

Test a new character and profession movies with sound, then log in to Kuat.
Try the Theed to Mos Eisley trip, the Despot interior, a fast speeder ride,
NPC combat, a furnished house, Dathomir shadows and fog, and space flight.
Check exit and reconnect. Record the build ID, location and any issue.
Keep dumps and logs private. Keep game data and personal configuration
out of public packages. Check third-party terms before public distribution.

## Win32 occlusion checklist

- [x] Review the x64 reference at `origin/unify/client-x64` (65d0e9336).
  Its RenderWorld uses dPVS. The wall scene in `tools/test-dpvs/occlusion.cpp`
  informed our independent native test. No x64 library is required.
- [x] Retain indexed geometry when occlusion is enabled and use only explicitly assigned
  write meshes from the camera cell, including terrain and building proxies.
  Rebuild an 80 by 45 grid per view. Require full tile coverage and a depth
  gap over the padded object bounds. Skip writers, children of writers,
  immediate callbacks, regions, unbounded objects and neighboring rooms.
- [x] Exercise the shared triangle edge, partial coverage, near plane,
  moving wall, depth tolerance, invalid indices and disabled mode on Win32.
- [x] Initial gameplay check on f70f69bb4. The tester reported that objects
  disappeared as expected. This was a visual check without draw counters.
- [ ] Investigate reported shadow artifacts. The tester recalls similar
  behavior on Live. Compare the same camera position and lighting with
  occlusion off and on, especially when a hidden caster projects a visible
  shadow. Check simple shadows and stencil volumes separately.
- [ ] Compare the same route with and without the option. Check doorways,
  terrain crests, transparent effects, shadows, rapid turns and moving NPCs.
- [x] Instrument draw selection and add a separate minimum coverage trial.
- [x] Measure skipped objects, selection time and memory. In the completed
  5648f02c7 playtest, depth skipped 598,866 of 10,389,590 candidates. The
  size filter skipped another 5,062, all direct meshes. The tester reported
  no visual problems. These counts do not establish an FPS improvement.
- [ ] Check authored proxies against visible geometry in other cities and
  revisit the triangle budget if needed.

To disable native occlusion for one session, run

```bat
SwgClient_r.exe -- -s ClientGraphics nativeOcclusion=0
```

Launch normally to restore the default. Occlusion leaves Direct3D depth testing
and transparent draw ordering unchanged. Missing geometry, unfilled tiles
or objects near the screen edge leave the draw in place for the depth test.

## Measuring visibility

Run the same route with each command, restarting the client between runs.

```bat
SwgClient_r.exe -- -s ClientGraphics nativeVisibilityStats=1 nativeOcclusion=0 nativeMinimumCoverage=0
SwgClient_r.exe -- -s ClientGraphics nativeVisibilityStats=1
SwgClient_r.exe -- -s ClientGraphics nativeVisibilityStats=1 nativeOcclusion=1 nativeMinimumCoverage=1
```

The final option checks loaded static scenery meshes in the camera cell.
It accepts a direct mesh or the active child of a matching stable detail
level. Snapshot objects can have a default ClientController. Custom controllers,
attachments, moving objects, portals, fades and pending detail changes
remain excluded from the size filter. Bounds must be smaller than both configured thresholds
(dpvsMinimumObjectWidth and dpvsMinimumObjectHeight, each defaulting to eight
pixels). Depth takes priority when both tests could skip an object.
Watch distant props when approaching and backing away.

The opt-in counters append to native-visibility-v2.csv in the working directory
about once per second per active camera. Rows contain the process ID, system
tick, effective flags and totals for completed views. Candidates include
neighboring rooms. Submitted counts visible callbacks, which can generate
multiple GPU draws. Invalidated objects can drop out before submission.
Build and selection are separate elapsed milliseconds per view. Weight
these averages by view count. They exclude drawing and log writes.
Working set is a process-wide snapshot in KiB. Keep this file local.

The size_tested column counts bounds tested after depth rejection.
The next five columns partition the objects below both thresholds.
Non-static objects, protected scenery and unstable or unsupported meshes
stay visible. The sum of direct_small and detail_small equals small_skipped.
A single run with both options is sufficient to check these counters.

## Public QA handoff

The QA installer creates a separate game directory from a working SWG 3.0
installation. It copies game archives, local configuration and profiles on
the tester's machine. The download contains five Win32 binaries, a build
identifier, checksums, instructions and third-party notices. Keep the
installed game folder, build logs, PDBs and any credentials private.

From the VS2026 x86 developer prompt, run the installer tools against the
checkout that produced the client. Use a new output directory. The private
archive must contain COMMIT.txt and the matching binaries and PDB files.

```bat
python -B tools\build-vs2026\package_native.py D:\private\archive E:\qa-output
python -B tools\build-vs2026\check_native_setup.py E:\qa-output\SWG-Native-Win32-BUILD-Setup.exe D:\private\archive
```

Use the actual nine-character build ID in the installer filename.
Before posting publicly, confirm distribution permissions, notices and
the source and relinking materials for this static FFmpeg build. Check
the installer on a separate machine with normal security settings.
Publish the SHA-256 file alongside the unsigned installer. Never replace
the stable client or feed this build through its patcher.

### Galaxy selection UI

For a build containing 59e13d766, the client keeps the stock Change Galaxy
row at 24 pixels. No extra UI file is required. Setup copies existing loose
UI files from the source. Before release, test from a source without
ui/ui_cluster_selection.inc so an older override cannot hide a regression.
Check the button at the laptop resolution and again after resizing. Repeat
with a customized source and verify that setup preserves the original UI.

Optional Change Galaxy repair for build 5c3c4a4b8

Skip this if the button is fully visible and clickable.

1. Close the game. Open the NEW test folder. The default is
   %LOCALAPPDATA%\SWG Native Win32 5c3c4a4b8
   Check that BUILD.txt starts with 5c3c4a4b8. Leave the original alone.
2. Open ui inside the test folder. If ui_cluster_selection.inc exists,
   back it up outside the game folder before replacing it.
3. Extract Galaxy-button-local-fix.zip to a temporary folder. Copy just
   ui_cluster_selection.inc from the extracted ui folder into the test
   folder's ui directory. Create ui if needed. The result should look
   like this

       SwgClient_r.exe
       BUILD.txt
       ui\ui_cluster_selection.inc

4. Run SwgClient_r.exe from the test folder. Open character creation
   and confirm Change Galaxy is fully visible and clickable at your
   usual resolution. If it still clips, report resolution, Windows
   display scaling and a screenshot.

To undo the repair, close the game and restore the backed-up file.
If there was no previous file, remove only the file you added.

## Stable release requirement for Kuat

The December 7 startup log reported a missing tutorial entry in the preload
table. Config commit 8e3a55a disabled the tutorial. The later 6f5e851 change
selected the atmospheric table in the active configuration. The client
still forwards the character creation selection.

- [x] Verify Kuat's Restuss image efd714d has the tutorial disabled and
  uses preload_list_atmospheric_corellia2.iff. Its compiled table assigns
  all four tutorial regions to server 1. Corellia uses servers 1 and 2.
- [x] Prepare config 339ee18 on the Restuss baseline. Only two active
  settings change, newbieTutorialEnabled=1 and startPlanet=tutorial.
- [x] Kuat reached ready on swg-swg:tutorial-339ee18 with 38 PlanetServers
  and 39 GameServers, including tutorial and both Corellia GameServers.
- [x] Verified the running processes against all 38 configured worlds after restart.
- [x] Laptop playtest of 5c3c4a4b8 reached Tansarii Point Station through
  the prelude. Movies, audio, movement, combat and ship turrets worked.
- [ ] Finish the tutorial, verify the Tatooine handoff and reconnect.
- [ ] Create another character with the tutorial unchecked on an account
  allowed to skip it. Verify the normal ground start and reconnect.
- [ ] Record QA sign-off and confirm the public package contains the updated
  tutorial instructions before publishing.
