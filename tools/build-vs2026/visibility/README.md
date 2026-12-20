# Win32 visibility experiment

## Decision

Keep the current client as the control. Test a project-owned cell and portal
traversal layer with an optional CPU occlusion backend. This experiment builds
separately and does not change a client project, installer or deployment.

Hybrid Graphics' dPVS was [acquired by Umbra in 2006](https://www.mmorpg.com/news/dpvs-middleware-acquired-by-umbra-2000061001).
[Amazon reportedly acquired Umbra in 2021](https://nordic9.com/news/umbra-was-acquired-by-amazon-news0788254989/).
Neither report establishes the terms that apply to the 5.11.12 code in this
checkout. We found no verified public release under an open-source license
and did not establish who can grant rights to this specific version today.
See [the local audit](../../../docs/dpvs-win32-audit.md) and the
[US Copyright Office guidance on checking ownership](https://www.copyright.gov/help/faq/faq-fairuse.html).
Keep source and binary distribution under review.

| Candidate | Useful capability | Limitation |
| --- | --- | --- |
| [Intel Masked Occlusion Culling](https://github.com/GameTechDev/MaskedOcclusionCulling) | CPU triangle rasterization and conservative depth queries. Compiled on VS2026 x86. | Archived upstream. We would own maintenance and integration. It supplies no SWG scene graph. |
| [Godot 3 portals](https://docs.godotengine.org/en/3.5/classes/class_portal.html) and [occluders](https://docs.godotengine.org/en/3.6/classes/class_occluder.html) | Room visibility and moving occluders in an [MIT-licensed engine](https://github.com/godotengine/godot). | Tied to Godot scene and room types. Reviewed as a design reference only. |
| [Panda3D portals](https://github.com/panda3d/panda3d-docs/blob/1.10/programming/render-attributes/occlusion-culling/portal-culling.rst) | Traversal between connected rooms. | Another engine's scene graph. No direct match for SWG object lifetime or rendering callbacks. |

## Run

From the repository root in the VS2026 x86 tools prompt, use Python 3 and Git.
The first run clones Intel's [Apache-2.0 source](https://github.com/GameTechDev/MaskedOcclusionCulling/blob/1fd7974456cffa481a1a534328a1d02523d19ce8/license.txt)
into the ignored build folder. The script checks the revision and worktree.
Keep the upstream license and applicable notices with any future distribution.
No dependency is added to the regular build.

```cmd
python tools\build-vs2026\visibility\run.py
python tools\build-vs2026\visibility\run.py --game "E:\SWG-Win32-Staging"
```

The second command reads trusted baseline SKU archives in place. It passes
only cell counts and directed connections to the test through stdin.
It does not account for patch priority, runtime changes to doors or placement
of buildings in the world. No game assets belong in this directory.

## Observations

* The Win32 executable imports only KERNEL32.dll. SSE2 and automatic dispatch
  (AVX2 here) each rejected 2,700 of 18,605 synthetic rectangles. None of the
  rejected rectangles was outside the wall silhouette or nearer than the wall.
  This is a correctness sample, not a performance measurement.
* The synthetic portal checks include closed and reopened paths, independent
  windows into one room, nested doors, cycles, camera changes, near-plane
  uncertainty and invalid targets. A failed query discards all candidates.
* The staging archives provided 270 portal layouts with 7,528 enabled directed
  connections. From 3,417 possible starting cells, full-screen portal traversal
  matched independent eight-step reachability on the same graphs. The limit
  mirrors the Release query parameter in RenderWorld.cpp. The check does not
  prove identical results to dPVS or validate 3D projection.
* Candidate sets are unordered. They cannot yet replace ordered enter, exit,
  region-of-influence or immediate-report callbacks. A door behind an opening
  can require suppression of a duplicate neighboring door.

## Next integration check

1. Create a read-only snapshot at the RenderWorld camera query. Map cells and
   object identities to frame-local indices. Capture the active camera, cell
   transforms, portal triangles, winding, closed flags and conservative bounds.
   Avoid retaining engine pointers between frames.
2. Replay recorded frames offline. Clip openings at the near plane before
   projection. Include only verified opaque occluder triangles. Keep candidates
   on invalid bounds or absent depth data. Compare frustum and portal results
   separately from occlusion to localize differences.
3. Keep dPVS in charge of drawing and callback order during side-by-side
   measurements. Investigate every object it draws that the alternative drops.
   Test city streets, doors, overlapping buildings, particles, lights, moving
   vehicles, zone changes and reconnect. Compare frame times on the same routes.
4. Only consider an opt-in experimental renderer after visibility, callback
   and lifetime checks pass. Removing the DLL also requires replacing the
   remaining exposed types in client and shared engine code. Keep x64 separate.
