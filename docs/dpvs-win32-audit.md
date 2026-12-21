# dPVS decision for the Win32 client

Keep the source-built dPVS DLL in the private Win32 control. For the open-source
baseline, isolate visibility behind a client-owned interface before choosing a
replacement. Do not treat the Win32 DLL or the public repository as evidence
that source or binary redistribution has been cleared.

## Evidence from Release Win32 build e6d37b537

* The solution builds `src/external/3rd/library/dpvs/implementation/msvc8/dpvs.vcxproj`.
  Its configurations target Win32. The build overrides the old default toolset
  with v145. All 70 implementation translation units appear in the compiler
  command log. The Release flags include /MT, DPVS_DLL and DPVS_BUILD_LIBRARY.
* `implementation/include/dpvsVersion.hpp` identifies 5.11.12. The resulting
  x86 DLL has linker version 14.50 and imports only KERNEL32.dll directly.
  The build, staging and backup copies have identical SHA-256 values.
* SwgClient links the local Release dpvs.lib. All 47 named C++ imports match
  exports in the DLL. Run `python tools/build-vs2026/audit.py` from a VS2026
  x86 prompt after building. It checks the import library location and
  decorated names. It cannot check object layout or callback behavior.
* `interface/dpvs.hpp` lines 8–17 identify Hybrid Graphics, reserve rights
  and refer to confidentiality and a signed agreement. No redistribution
  grant was found in the tracked dPVS directory. Check the project's agreements
  separately for source, modified binaries and public test distribution.
  The private source kit includes this code. The six-file update includes
  dpvs.dll. Renaming the update or marking it experimental changes neither.

## Integration that must survive a replacement

At this revision, 93 client and six shared engine C++ source/header files
reference the DPVS namespace. The main integration points are under
`src/engine/client/library/clientGraphics/src/shared`.

* RenderWorld.cpp installs services, hooks objects, cells and portals,
  and updates transforms and object membership. Its camera query uses
  frustum and optional occlusion culling with portal depth eight in Release.
  Disabling occlusion leaves the visibility query and DLL dependency in place.
* RenderWorldCommander.cpp processes cell reports, portal entry and exit,
  view changes, regions of influence and visible instances. Preserve callback
  ordering, object lifetime and appearance-to-camera transforms.
* RenderWorldServices.cpp supplies memory and locking. Shared Object,
  Appearance, CellProperty and Portal expose dPVS types. Include detail
  appearances, skeletal objects, trails and particles in regression tests.

## Architecture risks identified by inspection

No x64 build or source port was attempted. Paths below are relative to
`src/external/3rd/library/dpvs/implementation` unless stated otherwise.

| Finding | Consequence for a future port |
| --- | --- |
| include/dpvsPrivateDefs.hpp lines 93–95, 129–130, 315–318 select x86 and inline assembly from Windows and MSVC macros. | Separate operating system and CPU checks. Verify portable math, rasterization and CPU dispatch before enabling optimized paths. |
| The same file defines UPTR as unsigned int at line 432 and checks its width against a pointer at line 444. | The assertion would fail under Windows x64. Audit address arithmetic, alignment and pool header offsets in sources/dpvsMemoryPool.cpp together. |
| sources/dpvsImpObject.cpp lines 69–101 require a 64-byte matrix cache entry containing an owner pointer. include/dpvsScratchpad.hpp lines 59–61 reserve 64 such entries. | Revisit padding and adjoining scratch storage together. Keep the size and overlap checks. |
| Client RenderWorldServices.cpp lines 41–75 use a naked x86 allocation wrapper and capture the caller in a 32-bit owner field. Shared MemoryManager.h line 58 also declares that field as uint32. | Address caller attribution and allocator pairing on the client side even if the visibility implementation changes. |

## Proposed Win32 sequence

1. Record a baseline using the current DLL. Count visible instances, portals
   traversed and query time for the same camera route. Record worst frame
   times through a busy city and combat. Keep the control available.
2. Introduce a small visibility adapter around the current implementation,
   starting with camera queries and callbacks. Compare the event sequence
   and visible object IDs against the control before moving ownership.
3. If redistribution remains unresolved, develop an independent implementation
   against client requirements. Start with conservative frustum tests and
   portal traversal. Add occlusion only after checking correctness. An
   occlusion-only library cannot supply the other responsibilities above.
4. Test exterior-to-interior transitions, closing doors, nested rooms,
   fast travel, vehicles, combat effects, logout and reconnect. Check for
   missing objects, geometry showing through walls, stale cells and leaks.
   Compare frame times before selecting a default. Keep x64 work separate.

## Camera boundary (v33)

SceneVisibility.h defines the engine view and synchronous camera interface.
RenderWorld snapshots the viewport, asymmetric frustum, culling switches,
coverage policy and portal depth once. The independent scan uses the same
projection and dimensions. DpvsVisibilityCamera.cpp owns the dPVS camera,
applies the transform and flags, caches viewport parameters, and invokes
the existing commander synchronously. Configuration still precedes
environment rendering. Resolution still runs after exclusions and before
cleanup. The camera is released before commander and library shutdown.

The dPVS adapter remains the only rendering provider. Object registration,
portal models, cell lifetimes and traversal still depend on dPVS.

## Win32 v34 scene callbacks

RenderWorld owns SceneVisibility::Callbacks for the lifetime of the commander.
The commander translates dPVS events synchronously. Each query clears the
rendered ID set and pushes the camera cell. Portal entry and exit balance the
cell stack. Clip coordinates are relative to the viewport. Query end pops
the camera cell and disables supported scissoring.

Immediate events run preRender even for ownerless portals. Ordinary visibility
requires an active owner. Both paths mark the appearance after its render
hook. The experimental scan remains observational apart from the separately
guarded static submission trial. A second provider still needs a source of
cell, portal and object data independent of dPVS.

## Win32 v35 scene registration

The v34 playtest recorded 352 samples, including 42 room samples. No observed
visible candidate was rejected. The room samples covered building shells
with no local or neighboring room candidates, so those remain unverified.

DpvsSceneRegistration now handles object attachment, cell creation and
transforms, portal targets, door callbacks and closed state. Normal objects
use their parent cell and scaled local transform. Cell contents keep their
existing local transform and bind to the cell itself. Both object removal
paths clear the comparison record before detaching.

The shared engine still stores dPVS handles. RenderWorld owns the door appearance.

## Win32 v36 object placement

The v35 playtest recorded 233 samples, including 78 room samples. No observed
visible candidate was rejected. The room samples included shells but no local
or neighboring room candidates.

ScenePlacement captures the engine transform, scale and optional parent cell
for a single synchronous update. Registration binds the cell and uses the
owner scale. Movement retains the current binding. Cell changes rebind before
writing the matrix. Both notifications use unit scale for skeletal owners.
The adapter converts once per update, then writes each handle and reports
the original comparison path. Cell-owned contents still use their own path.

## Win32 v37 visibility models

The v36 playtest recorded 280 samples, including 97 room samples. No observed
visible candidate was rejected. Interior furnishings remain unverified.

SceneBounds normalizes sphere radii and box extents in engine code. A positive
radius is preserved even below 0.1. Inverted boxes use a small box centered
on the origin. For flat axes only the lower bound moves.

DpvsSceneModels owns the shared default sphere from install to shutdown.
The existing RenderWorld fetch and creation methods retain their reference
rules. Object and region creation release temporary model references.
Meshes retain the input winding and use the existing vertex and triangle
arrays. The Win32 build checks both strides. Legacy callers still receive
dPVS pointers, including appearance templates that cache models.

## Win32 v38 static mesh model cache

V37 recorded 141 samples, including 86 room samples. No visible candidate
was rejected. Room checks covered shells only.

MeshAppearanceTemplate now owns one noncopyable SceneVisibility::Model.
It loads a box when available and falls back to the mesh sphere. Last-instance
unload and template destruction both reset the cache. Reset clears the pointer
so subsequent cleanup is harmless. A new mesh starts with the shared default
model until its template loads. Binding the cached model borrows the reference.

The adapter still uses dPVS internally. Mesh instances still have dPVS object
handles. Component and detail templates have separate reference rules and
continue to manage their own models.

## Win32 v39 component and detail caches

V38 recorded 722 samples and 9,329 scenery candidates with no visible
candidate rejected. The report contained no room samples.

Component and detail templates now own their cached visibility models.
A component whose children are still loading starts with the default model
and retries extent calculation on update. If another instance supplies the
extent, the waiting instance still binds its own box.

Detail templates keep separate models for visibility testing and occlusion.
Legacy assets can derive bounds from level zero. The instance clears its
occluder while fading and restores it only when a write mesh exists.
The comparison build checks the active write model against the cached one
before using its geometry. Object handles and traversal still use dPVS.

## Win32 v40 appearance instance ownership

V39 recorded 151 samples and 1,837 scenery candidates. No observed visible
candidate was rejected. The report contained no room samples.

Mesh, component and detail appearances each own a noncopyable Instance.
Creation stays deferred to the original point in each constructor. The
control path permits a null parent when creating the first detail level.
The comparison switch can still create the parent first.

Explicit reset preserves cleanup order. Meshes release before their shader
set, components before their children, and detail roots after their children.
The destructor can safely run after reset. SharedObject, child state updates
and comparison code still borrow dPVS handles. Traversal is unchanged.

## Win32 v41 animated and effect bounds

V40 recorded 632 samples including 97 room samples. No observed visible
candidate was rejected. The log recorded 347 skeletal observations but
no worn-item checks. Room coverage was limited to building shells.

SkeletalAppearance2 keeps one instance. It starts with the default model
and updates the box at initialization, while loading, and after computing
bounds with or without attachments. The existing min/max correction still
runs before the update. Beams, ribbons and both trail types create their
instance with the first box. Later changes replace only the model so that
the cell and visibility parent remain attached to the same instance.

## Win32 v42 remaining clientObject appearance bounds

V41 recorded 696 samples, including 23 room samples, with no observed
visible candidate rejected. The log counted 25 skeletal observations and
no worn-item checks.

Sprites, markers and dynamic meshes pass their entire sphere to Instance.
Shader and viewer light appearances keep the original origin-centered
radius path. Grids, force fields and portal barriers use box bounds.
Resizing a grid preserves its handle. Diagnostic extent appearances never
created a visibility object and now return null directly.

The clientObject appearance directory no longer stores raw owning dPVS
object pointers. SharedObject and other client libraries still use dPVS.

## Win32 v43 texture lifetime investigation

V42 faulted while allocating a Texture for a Tatooine cantina wall shader.
MemoryBlockManager::Allocator::allocate read an invalid free-list head
before construction or DDS decoding. The shared pool can serve other types.
The captured dumps lack the allocator's heap contents, so the original
write remains unidentified.

The DDS worker can acquire an existing texture by name. Previously the game
thread could decide to delete the texture before locking the cache to erase
it. A worker could acquire a reference in that interval. V43 locks reference
changes and cache membership together, then destroys graphics resources
outside the lock. This fixes a race but does not establish crash causality.
Visibility behavior is unchanged. Retest by approaching and leaving the
cantina repeatedly, including on a speeder. Preserve any new crash dump.

V43 follow-up on Kuat (09d72bdb4). The outbound and return speeder run
through Mos Eisley ended with no new crash dump. The log contained 1,100
samples including 30 room samples, zero visible candidates rejected and
zero room cell mismatches. Room candidates covered building shells only.
This run did not reproduce the fault. Repeat the route during the Phase 1.5
closeout in vs2026-win32-test.md.

## Win32 v44 combat effects

Particle effects, lightning, swooshes and lightsabers now own client
visibility instances. Swooshes start disabled in all four constructors.
Lightning and swooshes still transform their sphere into local coordinates.
Particle effects keep the existing unbounded fallback above a radius of
500. The hilt and each blade still use the lightsaber as visibility parent.
The v43 texture lifetime change remains in both builds.

During normal play, check blade ignition, movement trails, particles and
lightning where available. Check that effects stop when the action ends
and that weapons remain visible when turning the camera. These are visual
checks. The comparison log alone cannot confirm them.

## Win32 v45 sky and terrain roots

V44 closed after the dragon combat playtest with 1,447 samples, no observed
visible candidates rejected and no new client dump. The player reported no
visual issues. The log does not establish coverage of every combat effect.

The client wrapper now owns the unbounded instances for stars, skyboxes,
gradient sky, celestial objects, clouds and the three terrain roots. Planets
retain their origin-centered visibility sphere. Individual terrain chunks
still manage their own box, optional occluder mesh and world membership.
No texture assets, shaders or terrain geometry changed.

Check the horizon and sky while moving and rotating the camera. Verify
space skyboxes and planetary transitions separately when space is available.

## Win32 v46 terrain chunk membership

V45 closed after the city and Mos Eisley ride with 344 samples, no observed
visible candidate rejected and no new crash dump. Space remains untested.

Terrain chunks now use SceneVisibility::Instance for explicit attachment,
detachment and membership checks. On first selection a chunk creates its
box and binds the optional write mesh. Deselection detaches it without
discarding the models. Destruction detaches before releasing the instance.
Terrain geometry generation, level selection and comparison sampling are
unchanged. The underlying adapter still registers with dPVS.

The developer-prompt test compiles the actual selection methods with a
recording stand-in. It checks repeated selection and deselection over three
cycles with and without a write mesh. In game, cross a ridge, ride away
and return. Check for missing ground, gaps and scenery visible through hills.

## Win32 v47 dependency inventory

The final v46 Eisley to Shifting Sands capture contains 368 samples.
Of 4,594 static scenery candidates, 3,882 matched and 712 did not.
No observed visible candidate was rejected. The unmatched candidates
still need review before this scan can drive rendering.

Run python tools/build-vs2026/visibility/audit_imports.py in the VS
developer prompt immediately after each build. It matches the executable's
named dPVS imports against undefined symbols in Release object files.
Old objects or discarded functions can appear in this inventory. It cannot
measure executed calls, inline code or engine types holding borrowed handles.

| Build | Named imports | Matching object files |
| --- | ---: | ---: |
| v46 comparison | 53 | 17 |
| v47 comparison | 53 | 11 |
| v47 control | 47 | 10 |

Dust, glow, fading text, nebulae, indexed triangle appearances and the
water test now use Instance. The six comparison-only imports read visibility
parents, models, model bounds and transforms. Both clients require the DLL.

* Both builds use DpvsSceneModels, DpvsSceneRegistration, DpvsVisibilityCamera,
  RenderWorld, RenderWorldCommander and RenderWorldServices.
* Light, ReticleObject and ShadowBlobObject still use regions of influence.
  Move these together and verify changes to range, activation and removal.
* DetailAppearance still sets enabled state on children. MeshAppearance
  reads parent state in the comparison build only.
* SharedObject still holds object, cell and portal handles. Its hooks are
  outside the DLL import count.

Independent tests already cover outdoor static candidate discovery. Next,
compare a client-owned set of registered objects against the existing scan
before resolving each view. Keep dPVS responsible for drawing until the
comparison covers portals, dynamic objects, regions and occluders. Interior
props and space remain outstanding playtest coverage.
