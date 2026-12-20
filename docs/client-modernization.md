# SWG client modernization

See the [clean build and playtest guide](vs2026-win32-test.md) for current instructions.

## Phase 1 baseline

On 2026-12-19 local master matched upstream master at ea41440e357b7f17531f77ddbf3d87c43703de73. The clean original checkout and installed VS2013 environment remain the fallback. Use the separate feature/vs2026-win32 worktree. Keep all generated files and staged binaries separate from the playable installation. The reference SwgClient_r.exe SHA-256 is DE840BB7A2967DC4687B17E9352CFA0924497055C5A439270399F5876A619762. Its source revision is unverified.

The README identifies Release Win32 as the working configuration. Start with the SwgClient target in src/build/win32/swg.sln. Building the vcxproj alone loses solution dependency ordering.

| Finding | Consequence |
| --- | --- |
| Of 129 solution entries, SwgClient has 65 direct dependencies and one additional transitive dependency. The four project references found within the graph point inside it. | Scope the migration to these 67 projects. Leave unrelated editors and exporters alone. |
| All 67 declare v120 in Release Win32. There are 59 static libraries, five DLLs, two utilities and one application. | Rebuild the source dependencies together. Check helper tools and prebuilt archives separately. |
| 65 projects explicitly select MultiThreaded. The client defines _ITERATOR_DEBUG_LEVEL=0 and _USE_32BIT_TIME_T=1 and ignores libc and MSVCRT. | Preserve /MT, time width and iterator settings initially. Check runtime conflicts and allocation ownership at DLL boundaries. |
| SwgClient lists 223 explicit library entries, 209 distinct ignoring case. They include MFC 8 debug libraries, Qt, Maya, STLport, legacy DirectX, Mozilla, Vivox, Miles and video capture. | Link inputs are candidates, not proof of feature use. Even unused explicit libraries can block linking if missing. |
| Direct3d9, Direct3d9_ffp and Direct3d9_vsps have DLL copy commands under dev/win32. The client linker names SwgClient_r.exe while evaluated TargetPath ends in SwgClient.exe. | Verify actual linker outputs and stage matching gl05_r, gl06_r and gl07_r DLLs. Check copy destinations before building. |

DUMPBIN /DEPENDENTS on the installed EXE showed dpvs.dll, mss32.dll and Windows imports. No direct MSVCR120 or MSVCP120 import appeared on the EXE or the sampled renderer, dpvs, Miles and Vivox DLLs. This cannot rule out static linkage, indirect dependencies or dynamic loading.

## Evaluation performed

Recursively follow ProjectDependencies from SwgClient and cross-check ProjectReference entries. Run this read-only query on each resulting project from a VS2026 developer shell.

```powershell
MSBuild.exe $project -nologo -p:Configuration=Release -p:Platform=Win32 -p:PlatformToolset=v145 -getProperty:PlatformToolset,VCToolsVersion,OutDir,IntDir
```

All 67 selected v145 and 14.50.35717 with output and intermediate directories inside the worktree. SwgClient resolved Windows SDK 10.0.26100.0 and x86 library paths. The override is temporary. Evaluation does not compile code or validate custom commands, library availability or ABI compatibility.

## Phase 1 implementation and acceptance

1. Inspect custom commands, user property sheets and tracked binaries. Create isolated staging directories. Capture a clean solution-target build log with the v145 override, Release and Win32. Record the first independent errors by project.
2. Make the toolset selection reproducible for the client graph. Fix compiler errors from foundational libraries upward. Keep structure packing, protocol layouts and rendering behavior stable.
3. Trace library selection with /VERBOSE:LIB and inspect archive directives with DUMPBIN /DIRECTIVES. Record each external input's path, architecture, provenance and runtime dependencies. Remove stale explicit inputs in tested groups. Rebuild required C++ archives or obtain compatible replacements. Check import libraries against their DLL exports.
4. Rebuild from clean outputs on a VS2026-only environment with no VS2013 tools, headers or libraries. Verify x86 machine type, actual compiler and linker paths, runtime imports and dynamically loaded modules. Keep the fallback installation intact.
5. In a separate playable copy, launch the release EXE, connect to Kuat, enter the world, check rendering, input and audio, then disconnect and reconnect. Record build revision, loaded renderer, logs and results. Stop here until Win32 passes and is merged.

## Phase 2 deferred

Branch from clean master containing the accepted Phase 1 changes. Inventory pointer truncation, pointer-sized handles, time and allocation assumptions, assembly, structure layouts and availability of x64 dependencies. Preserve fixed-width disk and network formats. Compare x64 gameplay, rendering, networking and extended stability against the validated Win32 build.

## First VS2026 compilation

From the isolated worktree root in VS2026 Developer PowerShell, use the solution target so MSBuild can resolve the dependencies.

```powershell
MSBuild.exe src/build/win32/swg.sln -nologo -m:4 -t:SwgClient -p:Configuration=Release -p:Platform=Win32 -p:PlatformToolset=v145 -p:MultiProcessorCompilation=false -v:minimal
```

The project defaults still select v120. The command overrides them for this build only. For a shorter renderer check replace the target argument with `-t:Direct3d9,Direct3d9_ffp,Direct3d9_vsps,dpvs`.

The original Win32 renderer builds instantiate STLport containers from headers without the legacy stream library. Those builds used MSVC legacy_stdio_definitions import support for references from old DirectX and JPEG inputs. The delay-load hook still routes DllExport requests to the main executable. The later Talus playtest exercised this path with the game client.

DUMPBIN verified x86 machine type and linker 14.50 on gl05_r.dll, gl06_r.dll, gl07_r.dll, DllExport.dll and dpvs.dll under src/compile/win32. The v145 Release Win32 projects now set TargetName to match each renderer and client output. No deployment to the original client was performed.

## UCRT stream support

Use the following commands from the repository root in a VS2026 x86 developer prompt. The bare MSBuild command above records the earlier diagnostic build and does not set the new library search path.

```powershell
python tools/build-vs2026/build.py --streams-only
python tools/build-vs2026/build.py
```

Both commands rebuild STLport from the bundled sources with /MT and /Zc:wchar_t-, create src/compile/win32/stlport145/stlport_ucrt.lib, and run the stream tests. The second command also builds the Release Win32 client with the private library directory on the linker search path. The temporary test directory is under the build output. The standalone test supplies the allocation overload normally provided by the game.

The UCRT hides FILE internals. Modern MSVC uses STLport's generic stream buffer with independent get and put pointers. Standard C streams use the existing stdio adapter through public C APIs. Rebuild all consumers together because the old narrow stream buffer and the new one have different layouts. Never substitute the prebuilt VC7.1 library. VS2013 retains its original buffer specialization.

The regression test checks string formatting and extraction, a 32 KiB buffer, binary file overwrite, seeking, lookahead, end of file, redirected standard input and console output. It does not exercise gameplay, sound, rendering or server login.

## Kuat playtest on 2026-12-19

**Passed initial live gameplay check.** The tester entered Dearic on Talus during an invasion with the VS2026 Release Win32 playtest client. The screenshot shows the world, NPCs, HUD, chat, combat feedback and faction updates. The overlay showed 50 FPS, 12 ms ping and 0% packet loss in that frame. These are snapshot readings.

The first executable hung while constructing CuiVoiceChatManager. Removing the recursive singleton lookup allowed startup to proceed. The corrected executable was linked in the separate VoiceFix output directory after a PDB write failure. Its SHA-256 is 5A3BDE8D72338085E64840865DD53F140473E4D3B36BA979A02DF582ADBF8D4B.

The Talus build corresponds to source commit 43f882a73. Its linker read log included both the new archive and stlport_vc71_static.lib. A follow-up change excludes both legacy VC7.1 STLport default libraries for v145. The new link passed with only stlport_ucrt.lib in the STLport read list. The updated executable still needs a gameplay test.

Before merging, reproduce the build without VS2013 installed, then verify audio, normal shutdown, reconnect and longer-session stability. Keep x64 work separate.

## Win32 shutdown regression check

Two dumps from the initial Win32 playtest showed an access violation in MemoryManager::free during FileManifest::remove on the exit chain. Successful manifest insertions had left dangling pointers. Commit 8a4963ca4 applies the existing shared-file ownership fix from 0f79dcc06. It changes no platform configuration.

The clean-check worktree was rebuilt with VS2013 paths removed from the build environment. The STLport regression test and Release Win32 build passed. The build read logs showed stlport_ucrt.lib and no VC7.1 STLport or VS2013 paths. The six outputs, Miles and Bink showed no direct VS2013 CRT imports. VS2013 remains installed on this machine.

Two launches in a separate copy of the client exited with code 0 and left no minidumps. On the second run, the login screen rendered, the process was responsive and the Back button exited normally. The loaded modules included gl07_r.dll, dpvs.dll, mss32.dll and binkw32.dll. These checks did not sign in. Repeat the in-world test, shutdown and reconnect with this build before merging.

## 2026-12-20 laptop checkpoint

Source kit revision `95eb6fec9` is the Win32 comparison build. The desktop
rebuild from the extracted kit completed all 59 projects with 533 warnings.
Its stream and vendor checks passed, and 120 input logs and six x86 images
passed the dependency audit.

The laptop tester reported a successful build, Kuat login, movement in world
and entry into character creation to view profession movies. Playback and audio
had been confirmed separately on the earlier desktop build. The laptop report
does not distinguish the packaged control from the locally built files.
Bitdefender previously blocked vendortest.exe on the laptop. Its final result
and the laptop dependency audit remain unconfirmed.

Keep this experimental baseline for comparison. Before promotion, identify
the running binaries, confirm movie sound, clean exit and reconnect, and
retain the laptop build and test results. Publication review remains open.

## Phase 1.5 texture and text checks (Win32)

* JPEG is used by Direct3d9.cpp for screenshot encoding. Check output colors,
  dimensions and quality settings after replacing the prebuilt library.
* PCRE supplies regular expression matching, including mount name lookup in
  SwgCuiCommandParserMount.cpp. Test valid, invalid and unmatched patterns.
* Preserve DDS decoding independently of JPEG. Texture.cpp parses DDS headers,
  mip levels and cubemaps. Keep direct compressed texture uploads where supported.
  Before removing D3DX9, verify conversion and fallback decoding for DXT1 through
  DXT5, including transparency and premultiplied alpha. Compare mip levels,
  cubemap faces and uncompressed textures against the working Win32 client.
  Check the surface conversion paths in Direct3d9_TextureData.cpp.

## Win32 DirectX dependency audit

Release Win32 uses Windows SDK import libraries for D3D9, DirectDraw and
DirectInput 8, plus the SDK DXGUID definitions. The renderer reports named
DirectX errors with hexadecimal HRESULTs without DXErr9. Keep the historical
SDK tree for older projects. The modern build still reads its headers.

RendererMatrix.h now handles matrix multiplication and transposition with
Windows SDK DirectXMath. The Win32 reference sums products in pairs on rows
0 and 3 and sequentially on rows 1 and 2. Keep that evaluation order to
avoid rounding changes when large translations nearly cancel. The reference
test in tools/build-vs2026/matrixtest.cpp still requires D3DX9.

ScreenshotBmp.h writes 32-bit BMP screenshots from cropped Direct3D surfaces.
The optional bmptest.cpp comparison still uses D3DX9 as a reference.
JPEG and TGA screenshot encoders are independent.

Graphics::writeImage only forwards UI texture dumps in development builds.
Direct3d9.cpp now uses the same PRODUCTION guard for the D3DX9 exporter.
The Release renderer keeps the Gl_api slot for binary compatibility and
leaves it null. BMP, JPEG and TGA game screenshots use separate writers.
Before retiring D3DX9 from developer tools, preserve subrectangles, alpha
extraction, power-of-two padding and the supported image formats.

The only skeletal call to optimizeIndexBuffer was already commented out.
Release now leaves the optimizer callback null and Graphics preserves the
input order when it is absent. The renderer ABI is unchanged. The developer
implementation remains behind the PRODUCTION guard. The buffer can contain
separate triangle lists and strips with their own draw ranges. Any future
optimizer must respect those boundaries, winding and order-dependent draws.

| Remaining production D3DX9 use | Location | Compatibility check before replacement |
| --- | --- | --- |
| HLSL compilation and assembly fallback | Direct3d9_VertexShaderData.cpp | Preserve explicit input registers, constant bindings and instruction limits for both shader profiles. |
| Surface conversion and copy | Direct3d9_TextureData.cpp and Direct3d9_RenderTarget.cpp | Compare format conversion, subrectangles and render-target readback. |

Texture.cpp selects the source format, reads DDS faces and mip levels and
computes block pitch. Native DXT uploads can bypass conversion. A successful
playtest on a GPU with DXT support therefore leaves the CPU fallback untested.
Before removing D3DX9, compare golden DXT1–5 blocks with the current converter,
including DXT1 transparent pixels, DXT2/4 premultiplied alpha, DXT3 explicit
alpha and both DXT5 alpha interpolation modes. Test small mips and padded rows.

## Win32 vertex assembly checks

The shader-capable renderers try D3DAssemble from the system copy of
d3dcompiler_47.dll. This entry point is absent from the SDK import library.
The renderer resolves it dynamically and retains D3DXAssembleShader if it
is missing or rejects the source. The fixed-function renderer is unchanged.
HLSL continues through D3DXCompileShader. The newer compiler rejects the
legacy point identifier and register annotations on structure members.
Removing annotations in a diagnostic experiment still produced overlapping
register errors and instruction-limit failures. Preserve the originals until
the register assignments and legacy profile limits can be verified.

A local comparison used 94 assembly files, two profiles and four texture
coordinate mappings (sequential, reversed, shared and high slots). The
744 successful results matched the original bytecode exactly and passed
Direct3D 9 shader creation. All eight remaining cases used procedural_clouds.vsh.
Both assemblers reported an invalid cUserConstant register. No asset was
patched. The sample covers representative mappings, not every permutation.
