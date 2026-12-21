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
The native camera lacks depth-buffer occlusion and the old minimum pixel
coverage filter. Large scenes may submit more geometry.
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
