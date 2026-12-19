# Win32 baseline and release review

This is a private compile test. The filtered archive still contains copyrighted
source, vendor headers and ten prebuilt libraries. Keep both source and binary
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
* Check headers separately from runtime files. Bink headers are used to build.
  The game copy supplies binkw32.dll for movies, mss32.dll and Miles plugins
  for audio. No game data or runtime DLLs belong in this source kit.
* Review the ten prebuilt inputs in package_source.py. The executable reads
  DirectInput, DXGUID, Miles, Unicows and PCRE. The renderers also read DXGUID,
  D3D9, D3DX9, DirectDraw, DXErr9 and JPEG. Identify versions, provenance and
  redistribution terms. Replace or rebuild from reviewed sources where needed.
* Inventory bundled headers and source including STLport, Boost and TrackIR.
  Retain license texts and attribution for downloaded zlib and libxml2 in any
  approved distribution. The driver pins and verifies archives by SHA-256.
* Review repository history and artifacts separately before making anything
  public. A filtered export leaves the original Git history unchanged.
  Keep local paths, private configs, logs, symbols and credentials out of releases.
* Repeat on a clean VS2026 machine, then test direct startup, Kuat login,
  gameplay, rendering, movie audio and shutdown before promoting a build.
  Keep x64 work on a later branch.
