# Win32 baseline and release review

The original Win32 control at 95eb6fec9 used Bink headers and binkw32.dll.
On feature/win32-directx-sdk, follow the [audio and movie test guide](vs2026-win32-test.md#experimental-win32-game-audio).
Review the FFmpeg source, build configuration and static linking requirements
before redistribution. The historical control remains available separately.

This is a private compile test. The filtered archive still contains copyrighted
source, vendor headers and two prebuilt libraries. Keep both source and binary
kits private pending review. Filtering does not clear rights.

## Reproduce the build

From a clean Git checkout use `python tools/build-vs2026/package_source.py E:/kits`.
The exporter uses HEAD and ignores local edits. Record the SHA-256 sidecar
separately and compare it to `Get-FileHash <zip>` before extraction.
Extract into a new short directory. Use START-HERE.txt and the
[Win32 guide](vs2026-win32-test.md). Retain build.log and the revision.
Only Release Win32 is in scope. Leave the working game and original checkout
intact. Test the six outputs in a separate game copy after the build passes.
Keep PDBs private and paired with the exact executable for crash analysis.

## Before publishing

* Establish who can authorize publication of the client, engine, UI, network
  and bundled vendor sources, including dpvs. No root license was identified
  in this baseline. Preserve notices and document grants for each component.
* Check headers separately from runtime files. The control uses Bink headers.
  The control game copy supplies binkw32.dll for movies, mss32.dll and Miles plugins
  for audio. No game data or runtime DLLs belong in this source kit.
* Review the two bundled libraries in package_source.py, Unicows and D3DX9.
  The Release Win32 client and renderers use the Windows SDK x86 libraries for
  DirectInput 8, DXGUID, Direct3D 9 and DirectDraw. They still use bundled
  DirectX headers. DXErr9 is no longer required by this build.
* Inventory bundled headers and source including STLport, Boost and TrackIR.
  Retain license texts and attribution for downloaded PCRE2, libjpeg-turbo, miniaudio, FFmpeg, zlib and libxml2 in any
  approved distribution. The driver pins and verifies archives by SHA-256.
* Review repository history and artifacts separately before making anything
  public. A filtered export leaves the original Git history unchanged.
  Keep local paths, private configs, logs, symbols and credentials out of releases.
* Repeat on a clean VS2026 machine, then test direct startup, Kuat login,
  gameplay, rendering, movie audio and shutdown before promoting a build.
  Keep x64 work on a later branch.
