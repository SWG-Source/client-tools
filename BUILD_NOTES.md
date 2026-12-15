# SWG Client Build Notes

_Last updated: 2026-12-13_

| Item | Value |
|---|---|
| Repo path | `D:\SWG-Client` (clone of `SWG-Source/client-tools`, `master` @ `d458a524e`) |
| Solution | `D:\SWG-Client\src\build\win32\swg.sln` |
| SwgClient project | `src\game\client\application\SwgClient\build\win32\SwgClient.vcxproj` |
| Platform | Win32 only |
| Toolset | `v120` (all 401 `.vcxproj` files) — Visual Studio 2013 Community/Pro Update 5 |
| DirectX 9 headers/libs | **Bundled** in `src\external\3rd\library\directx9\{include,lib}` — the June 2010 DX SDK is *not* required to build |
| Compiled binary | `D:\SWG-Client\src\compile\win32\SwgClient\Release\SwgClient_r.exe` |
| Test client dir | `D:\Games\SWG_CustomClient_Test\` (keep `D:\Games\StarWarsGalaxies\` untouched) |

## Status

**Builds.** The first Release build on 2026-12-14 succeeded with no source or project fixes: 0 errors, 168 warnings (mostly LNK4099 missing PDBs for the prebuilt stlport/vivox libs), 11m34s clean.

- Output: `src\compile\win32\SwgClient\Release\SwgClient_r.exe`, 32-bit, 29 MB. The C runtime is linked statically, so no VC++ 2013 redistributable is needed. Also built: `gl05_r.dll`, `gl06_r.dll` and `gl07_r.dll` (Direct3d9 / _ffp / _vsps), `dpvs.dll`, and `DllExport.dll` (needed by the new `gl0x_r.dll`; the original install doesn't have it).
- Test client: `D:\Games\SWG_CustomClient_Test\` is a full copy of the live install with the six files above copied in. The replaced originals are kept as `*.stage201142` next to them.
- Source fix 1: `sharedGame/.../core/CommoditiesAdvancedSearchAttribute.cpp`. The live-era `datatables/commodity/advanced_search_attribute.iff` in the game trees uses a game object type (`beastmaster_misc`) this source doesn't define, which made the client FATAL at startup. The client now skips that type's rows with a WARNING.
- Source fix 2 (2026-12-14, verified in game): `clientSkeletalAnimation/.../animation/SpeedSkeletalAnimation.cpp`. Symptoms: every NPC ran in place, the player auto-ran when standing, stood still or T-posed when pressing W, and moved when the camera turned or zoomed.
  - Cause: in the live-era `all_m.lat` / `all_f.lat`, each humanoid speed choice (idle, walk, run) is wrapped in a `StringSelectorSkeletalAnimation` (`SSAT`, keyed on mood or gender).
  - A selector only picks its real clip on the first alter or resolve. So when the speed animation measured each choice's cycle distance at construction, every selector reported 0.
  - All three choices were therefore classed as idle. The last one (run) became the idle animation, and no locomotion choices were left.
  - Fix: `primeSelectionChain()` resolves each choice's wrapper chain before measuring. Non-humanoid creatures with plain `PXAT` speed choices were never affected.
- Test config change: `User.cfg` in the test folder had `debugStringIds=1`. This build honors it and shows raw string ids, which broke the character-select text; the old client ignored it. It's now commented out; the backup is `User.cfg.bak_before_stringfix`.
- Test config: `[SharedLog]` in the test folder's `User.cfg` writes warnings to `swgclient_warnings.log`. Delete that section to stop logging; the backup is `User.cfg.bak_before_log`.
- ReShade's `d3d9.dll` in the test folder is renamed to `d3d9.dll.reshade_disabled`. It turned out not to be involved, so rename it back if you want ReShade.
- Launch the test client with `D:\Games\SWG_CustomClient_Test\Launch_SWG_Client.bat` (it now points at the test folder). The original install's bat still starts the old client, which needs server mode `stage`.
- Before connecting with the new client, remove `m_compatPlay9Pad` / `m_compatMiso6Pad` on the server (see below).

Toolchain:

- VS Community 2013 Update 5 installed from the offline ISO (`D:\Installers\VS2013\vs2013.5_ce_enu.iso`) to `F:\Program Files (x86)\Microsoft Visual Studio 12.0`. The web installer no longer works: Microsoft retired its payload links (HTTP 404).
- `v120` toolset: `C:\Program Files (x86)\MSBuild\Microsoft.Cpp\v4.0\V120`; MSBuild 12 at `C:\Program Files (x86)\MSBuild\12.0\Bin\MSBuild.exe`.
- Multibyte MFC for VS 2013 installed from `deps\`.

Before the VS 2013 install:

Installed toolchains (checked 2026-12-13):

- VS 2019 **Build Tools** — MSVC 14.29 (`v142`), x86 `cl.exe` present.
- VS 2022 Community on `F:` — shell only, no C++ workload / no MSVC.
- `C:\Program Files (x86)\Microsoft Visual Studio\2017` — empty folder, no compiler.
- Windows Kits 8.1 and 10 (10.0.19041.0).
- Git for Windows.

## To unblock the build

1. Free space on `C:` first (only ~2.6 GB free). VS 2013 puts several GB on the system drive even when installed elsewhere.
2. Install Visual Studio 2013 Community Update 5 (gives `v120`).
   - The repo ships helpers in `deps\`: `BuildTools_Full.exe` (MSBuild 2013),
     `mu_multibyte_mfc_library_for_visual_studio_2013_x86_*.exe` (MBCS MFC — needed by the tools projects),
     `vcredist_x86.exe` and the VC++ 2013 x86 redistributable.
3. Optional: Qt VS Tools — only for the editor/tool projects, not for `SwgClient`.

## One-line incremental build (once v120 is installed)

```powershell
& "C:\Program Files (x86)\MSBuild\12.0\Bin\MSBuild.exe" D:\SWG-Client\src\build\win32\swg.sln /t:SwgClient /p:Configuration=Release /p:Platform=Win32 /m
```

## Quirks / known issues (from upstream README)

- Only `Release` builds cleanly today. To get `Optimized` features in a Release build, set the constant in `production.h` to `0`.
- Possible linker errors about libmozilla (Debug/Optimized) and Vivox (Release) — disable in project settings if they block the exe.
- Some projects run `cmd.exe` post-build copies into an old SOE bin dir; remove those steps if they fail and copy outputs by hand.
- Files prefixed `shared` must stay in sync with the server source (`D:\SWG-Server`).

## Server client-compat switch (done 2026-12-14)

The pad fields are **removed** and the server is in **`fresh`** mode, which matches `D:\Games\SWG_CustomClient_Test`. To switch between the two clients (stop the server first):

```bash
/mnt/d/SWG-Server/switch_client_compat.sh fresh    # new compiled client (pads removed) — current
/mnt/d/SWG-Server/switch_client_compat.sh stage    # old stage.201142 client in D:\Games\StarWarsGalaxies
/mnt/d/SWG-Server/switch_client_compat.sh status
```

The script swaps both `SwgGameServer` binaries (`/opt/swg/build/bin` and `D:\SWG-Server\build\bin`), the five `serverGame` source files, and the build's generated `Packager.cpp` with the `*.stage201142` or `*.fresh` copies kept next to them. A round trip (stage → fresh) was tested.

Update 2026-12-15 (step 1 of the next-client plan):
- `fresh` now also appends `AutoDeltaVariable<int> m_jediState` (always 0) as the last PLAY9 field, matching the client (`PlayerObject.cpp:572-573`). It is listed in `codegen/package_data.txt`, which the script now swaps as well.
- `server-02` (world snapshot bias, no server effect) and `server-03` (`DecorSetTransform`) are applied, all server binaries are rebuilt, and the changed ones are deployed. The backups are `*.pre_step1`.
- The `stage` binary snapshot predates these changes, so switching to `stage` also drops `DecorSetTransform`. The old client never sends it.

Gotcha: the build compiles `build/.../shared/generated/Packager.cpp`, which is generated from `Packager_cpp.template` and `codegen/package_data.txt`. The stage pads had been hand-added there, not in `package_data.txt`, so editing `src/.../generated/Packager.cpp` alone does nothing.

## Server compatibility reminder (original note)

When switching from the `stage.201142` client binary to a freshly compiled `SwgClient_r.exe`, remove the two wire-compat pad fields on the server and relink `SwgGameServer`:

- `m_compatPlay9Pad` — `serverGame\src\shared\object\PlayerObject.h/.cpp` and `Packager.cpp`
- `m_compatMiso6Pad` — `serverGame\src\shared\object\MissionObject.h/.cpp` and `Packager.cpp`

## Decoration Mode drafts

Standalone pieces live in `D:\SWG-Client\decor\` (untracked, not wired into the solution yet).
