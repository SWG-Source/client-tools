# Win32 visibility experiment

## Decision

Keep the current client as the control. Test a project-owned cell and portal
traversal layer with an optional CPU occlusion backend. The default client build omits
the experiment. dPVS supplies visibility callbacks. Only the separate static trial can skip a mesh draw.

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

## Region ownership (v48)

Lights, ground reticles and blob shadows hold one SceneVisibility::Region
each. The adapter in DpvsSceneModels.cpp still uses dPVS for the region
and its callbacks. Register before Object::addToWorld and unregister
before Object::removeFromWorld. Reticle resizing replaces a detached
region. Light range changes update the model of the existing region.

For a short smoke test, walk through a lit doorway and back, move a
ground-targeted ability preview and cancel it, and check blob shadows
if enabled. The static scenery comparison does not test these effects.

## Win32 client comparison

Either command above also builds and tests VisibilityProbe.lib. Add
`-p:SwgVisibility=true` to the regular v145 Win32 Release SwgClient MSBuild
command on the same checkout. Use the resulting executable in a separate test
copy with the upstream license. Keep the existing dPVS DLL. Omit the property
to rebuild the ordinary client before packaging.

Create an empty file named `visibility-compare.enabled` beside the test EXE
before launch. Delete the marker and restart to disable sampling. The probe
appends class counts and UTC timestamps to `visibility-compare-v69.csv` in that
directory. With the static trial enabled v22 samples at most twice per
second. Otherwise it samples at most once per second. UTC includes
milliseconds. Move the CSV between runs for separate logs.

Spend five seconds at each stop. Look across a city street, approach a house,
pause on both sides of its doorway, visit furnished rooms and turn back toward
the street. Walk out, circle the building and ride past on a speeder. Exit the
game. Check for both interior and exterior samples.

* Exclude rows with valid=0. Check cell_misses, portal_or_frustum_misses and
  depth_misses separately. Each indicates a potential disagreement with an
  actual dPVS report. Investigate before changing rendering behavior.
* Check unmapped and uncertain counts alongside visible_reports. Near-plane
  crossings get conservative treatment. The unbounded column counts mapped objects whose
  test model dPVS ignores. unbounded_outside counts how many of those bounds
  would fail the screen check. Neither contributes to depth or portal misses.
* write_models counts mapped instances with dPVS write models. The probe uses
  explicit detail meshes and up to 128 visible terrain chunks per sample,
  all in the camera cell. terrain_attempts and terrain_meshes distinguish
  requests from accepted terrain. Terrain uses the current level of detail and
  respects excluded tiles. The game can have terrain occlusion disabled, so
  a depth disagreement can represent additional terrain culling. Inspect it
  before drawing conclusions. Zero depth_tests means no occlusion evidence.
* The probe only sees objects dPVS reports. It cannot measure extra draws or
  establish parity. The two timing fields exclude callback work, including
  occluder rasterization. Use independent frame timing for performance tests.

Future checks include callback order, object lifetimes, zone changes and
reconnects. Removing dPVS also requires replacing exposed engine types.
Keep architecture changes separate.

## Depth disagreements by appearance class

The v15 CSV retains the v6 by_class field. Each pipe-separated entry has the form
`Class=tests:misses:contributors:cleared:unchecked:margin_kept:skeletal_kept:remaining:transforms:different:different_miss:rays:blocked:adjusted_different:scale_resolved:corners_blocked:all_blocked`. Class names come from C++
RTTI. No player names, asset paths or pointer values are logged. These are
report counts, so one object can appear in multiple samples.

* Contributors are misses where the same dPVS instance supplied triangles.
* Up to four per sample are tested again without that instance's triangles.
  Cleared counts misses that disappear on replay. Unchecked counts misses
  over the replay budget. Subtract both from contributors to count those
  still hidden after replay.
* A miss that persists can involve a different occluder or a projection
  discrepancy. This probe cannot determine whether a pixel would be visible
  in the final rendered image.

The v2 log has no class or contributor information. Use a fresh run for
attribution. Compare only valid rows and check that the class totals match
depth_tests and depth_misses.

## Conservative comparison

The original depth test and replay counters are unchanged. On the same frame
and buffer, retry each original miss with two extra pixels per side at 512 by
256 and bring the nearest depth forward by the greater of 0.5 world units or
2 percent. These are experimental tolerances. Retain bounds crossing a screen
edge or near plane after expansion. Count these and other margin recoveries
in margin_kept.

Retain any remaining skeletal appearances using the engine's skeletal query.
Count those in skeletal_kept. This deliberate exemption cannot demonstrate
geometric accuracy. Compare per-class misses before and after the margin to
assess that separately. The rule covers skeletal appearances including
non-character models and applies only to the depth comparison.

For every valid row, depth_misses equals margin_kept plus skeletal_kept plus
conservative_misses. The per-class remaining counts sum to conservative_misses.
dPVS still supplies all visibility reports.

## Transform and terrain checks

For bounded camera-cell reports, transforms counts comparisons between dPVS
and an independently assembled camera-relative world pose with owner scale.
Different counts reports exceeding 0.02 world units on a translation component
or 0.001 on a scaled basis component. These are diagnostic thresholds.
Different_miss counts such differences among the remaining depth disagreements.
An animated or deliberately offset appearance can have a different pose.

Rays counts up to four remaining disagreements per class, subject to a shared
327680 ray-triangle budget per sample. Blocked counts rays from the camera through
the projected rectangle center that intersect another instance's terrain
before the nearest bound. This checks triangle coverage independently of the
depth rasterizer, using the same projected geometry. A hit does not prove
the entire object is hidden. A clear ray can also indicate a non-terrain
occluder. Interpret with write_models and terrain_meshes. No decision from
these checks feeds back into drawing.

The original owner-scale comparison remains available. adjusted_different
repeats the comparison using GetObjectScale from RenderWorld's occlusion
notification code, which uses unit scale for skeletal owners. scale_resolved
counts original differences that disappear with that rule. An initial object
registration can use owner scale. The probe never changes the object's scale.

Each sampled rectangle also gets four corner rays at the original nearest
depth. corners_blocked ranges from zero to four times rays. all_blocked counts
rectangles with all five sightlines blocked. Subtract it from blocked to
find center hits with a clear corner. Five samples cannot prove continuous
coverage. Different triangles can block different rays.

## Skeletal pose diagnostics

The v15 pose fields cover bounded skeletal reports in the camera cell where
the dPVS camera transform differs from the engine pose at notification scale.
Position, normalized axis direction (rotation), and axis length (scale) are
overlapping counts. Invalid includes nonfinite or degenerate axes. Small
direction and length errors can combine to exceed the raw matrix threshold.

For each mismatch the probe checks cell identity before comparing the stored
dPVS object-to-cell matrix with the current engine transform at notification
scale. A local match directs investigation toward the camera or cell transform.
A local mismatch alone cannot establish update timing.

pose_tested and pose_hidden record baseline raw depth decisions for these
reports. pose_retested counts alternate bounds eligible for the same depth
buffer. pose_cleared and pose_newly_hidden count changes in either direction.
Near-plane crossings and off-screen alternate bounds are excluded from the
retest. The skeletal safeguard and all rendering decisions remain unchanged.

## Tracking the last object-to-cell write

Only pose_local_mismatch reports enter the write counters. The sum of
write_missing, write_registration, write_cell and write_transform must match
pose_local_mismatch. Cell includes add-to-world notifications. Transform
includes position, rotation, parent and extent changes. Attached and secondary
describe the current owner relationship. They do not identify the cause.

For known writes, compare the last matrix sent with the stored dPVS matrix
and the engine's expected notification pose. A stored match alone points to
an engine pose change since the write. An expected match alone means the
matrix read back differs from what was sent. Check write_other_owner before
assuming both poses describe the same owner. write_during_sample counts
writes since snapshot start up to the visible callback.

The opt-in build keeps a fixed 8192-slot history of matrices and numeric
identity tokens. Removal clears matching entries. Collisions can lose
history and are counted as missing. No identifiers are written to disk.

## Wearable attribution

ClientDataFile_Wearable.cpp creates a child for lifetime management and
passes it to the wearer's skeletal appearance. Object::addToWorld also adds
child objects to the world. Appearance::addToWorld can register a dPVS object
even when its owner lacks RenderWorld's occlusion notification. Registration
alone cannot establish that this path explains a mismatch.

The worn counter covers bounded skeletal reports in the camera cell whose
direct parent lists the object in SkeletalAppearance2::isWearing. The probe
checks membership without pruning the list. worn_no_updates counts worn
reports lacking the occlusion notification, independent of movement.
worn_mismatch counts worn reports among pose_local_mismatch.
worn_mismatch_no_updates and other_mismatch_no_updates split the subset
lacking that notification by membership. worn_tested and worn_hidden count
raw depth tests before margins and safeguards. A worn report is an appearance
callback and does not establish that the client drew duplicate geometry.
With only the comparison marker present, registration and drawing are unchanged.

## Experimental ownership of client-baked clothing

In the Win32 comparison build, create a second empty file named
`visibility-wearables.enabled` next to the executable before launch.
Both markers are required. Delete the second marker and restart for
the original behavior. The ordinary build omits the change.

Only ClientDataFile::Wearable::apply with a mesh appearance template, a
ClientObject wearer and a baked item takes this path. Like SaddleManager,
it uses ClientObject::addAuxilliaryObject for lifetime and alteration.
SkeletalAppearance2::wear still registers the mesh with the wearer.
Inventory objects, separate hardpoint attachments and non-client owners
keep their original paths. dPVS still drives the scene.

Check aux_enabled and read the final cumulative aux_created, aux_unworn
and aux_in_world values once per process. These last two counters flag
failures at setup time. Zero creations means the route is untested. Check
clothing on moving NPCs, near and far detail levels, despawn and return,
and exit. Compare against a run without the second marker on the same route.
Zero mismatches alone cannot verify appearance or lifecycle correctness.

## Camera-frustum comparison

The v15 probe preserves the original portal_or_frustum_misses count. It
rechecks only camera-cell rejections against the screen expanded by two
viewport pixels per side. This tolerance is experimental. The normalized
expansion is 4 / viewport_w horizontally and 4 / viewport_h vertically.
The screen margin does not widen doorways, change the depth buffer or alter drawing.

For valid rows the raw count equals the sum of these four columns.

* other_cell_misses covers rejected objects in other cells. Their portal
  windows can also restrict visibility. Since v16, neighbor_classes groups
  these reports as `Class=unreachable:near:edge:outside:window:parent`.
  The first five counts sum across classes to other_cell_misses. In order,
  they mean no route to the cell, wholly behind the near plane, outside
  but within two pixels of the viewport, farther outside, or on screen
  but missing every traversed portal window. The last count overlaps
  those reasons and flags reports with a visibility parent. These counts
  describe the comparison only and cannot identify individual instances.
* behind_near means every corner was closer than the near plane. Bounds
  crossing that plane already stay visible in the original test.
* edge_kept counts bounds touching or overlapping the expanded screen.
* beyond_edge counts remaining camera-cell side rejections.

guarded_misses equals the raw count minus edge_kept. screen_classes lists
camera-cell misses as Class=raw:kept separated by pipes. screen_parent counts
objects with a dPVS visibility parent. screen_engine_inside counts cases where
the engine's notification-scale pose produces finite onscreen bounds instead.
These two diagnostic counts can overlap and do not change the decision.

Use the existing test markers and pan past NPCs and building corners at the
edges of the view. Cross a doorway, turn back and ride past the same group.
Check the log even when nothing disappeared. The real renderer still uses
dPVS. A run with no raw misses cannot validate the margin in gameplay.

## Limited static scenery trial

On the comparison build only, place an empty `visibility-static.enabled`
file beside the executable along with `visibility-compare.enabled`. Restart
to apply changes. Remove the static marker and restart to keep comparisons
without skipping draws. The wearable marker is independent.

At most once per second, on an outdoor sample, this can omit one
MeshAppearance shader primitive set submission. It preserves the dPVS
callback, shadow and reticle code, and rendered bookkeeping. Eligibility
requires a StaticObject in the static template directory. Exclusions include
doors, gates and portals by template name, attachments, specialized controllers, dynamics,
child objects, fade passes, mismatched matrices, write models, unverified
visibility parents, and bounds closer than 64 world units or crossing the screen margin.

The depth buffer must contain only terrain submitted earlier in this query.
In v20 the expanded rectangle must be occluded and all 25 rays in a 5x5
grid must hit terrain before the biased nearest depth. Only after the center
and corners pass are the remaining 20 positions tested. grid_tests counts
these extra checks and grid_kept counts meshes retained because at least
one extra position was clear. No decision survives to the next frame.
Discrete rays cannot prove continuous coverage. The independent five-ray
terrain_timing diagnostic below remains unchanged.

* static_enabled records the switch. static_candidates counts qualifying
  mesh submissions before depth availability and screen/distance checks.
* static_tested counts rectangle queries. static_rechecks counts rejected
  rectangles tested with rays (up to two). static_skipped counts actual
  omitted submissions (zero or one). A clean run with zero skips does not
  validate the draw change.
* Ride toward distant rocks or other scenery over rolling hills. Pan along
  ridgelines, stop and reverse. Watch for intermittent missing objects or
  flashes. Compare against the same route with the static marker removed.
  Do not use this low-frequency experiment for frame rate comparisons.

## Identifying eligible meshes

A detail selector owns each active level's mesh and sets itself as its dPVS
visibility parent. The v15 trial accepts the current level only if the parent
points back to the owner's selector in the same cell and has no parent, write
model or unbounded flag. The active level must resolve to this exact mesh.
Direct meshes still require no visibility parent. Alpha fades are excluded.

The first twenty mesh columns count submissions at MeshAppearance::render with
a shader primitive set. A fade is classified first, then the owner and its
template, then the direct or detail relationship. This is a different count
from dPVS visibility reports. For each complete valid row check both sums.

* mesh_direct + mesh_detail equals mesh_context + mesh_guard + static_candidates.
  Context covers indoor and unmatched callbacks. Guard covers unsuitable
  bounds, pose, write model or parent status.
* static_candidates equals mesh_budget + mesh_terrain + mesh_bounds +
  static_tested. Terrain includes insufficient or mixed depth data when
  the callback arrived. Bounds includes the distance and viewport margins.

## Static scenery and controller history

WorldSnapshot sets the cache flag when it creates objects. GroundScene
can also instantiate a static template from a network message without that
flag. Both paths create default controllers. The v15 trial requires an
initialized StaticObject, with either no controller or exactly ClientController.
Dynamics, attached objects, children, portals and specialized controllers
remain excluded. Generic objects such as radial flora stay excluded.

Controlled or uncached meshes require a transform write for this dPVS
instance and owner at least 1000 ms old. Its matrix must match the owner's
current cell pose within the existing tolerances. For uncached meshes,
also require two matching observations of the same registration 1000 to
3000 ms apart. An update, a mismatched pose, removal or an evicted history
entry clears confirmation. This is a stability check only. Depth tests
still use the current frame.

mesh_nonclient separates generic owners from mesh_nonstatic client objects.
mesh_moving counts dynamics, mesh_controller counts specialized controllers,
and mesh_uninitialized counts unfinished objects. uncached_seen counts the
uncached subset reaching the history check. cached_stable and uncached_stable
count history passes before detail selection. These overlap other columns.
mesh_awaiting_repeat records insufficient observation history.
mesh_detail_parent, mesh_detail_write and mesh_detail_level identify
parent linkage, occluder or unbounded parent, and active level exclusions.
Check static_skipped before drawing conclusions from a visual test.

## Portal clipping (v18)

The comparison uses a two-pixel margin on each side of every finite,
reliable portal opening in the captured graph. The viewport and object
bounds stay fixed. Both strict and padded queries must succeed for a valid
sample. pad2_cells_kept and pad2_objects_kept count reports recovered
relative to the strict query. Add them to cell_misses and other_cell_misses
respectively to reconstruct the strict counts. All miss classifications
describe the remaining disagreements after padding.

On a remaining mapped cell or neighboring object miss, pad8_cells and
pad8_objects count additional recoveries at eight pixels total when
pad8_valid is 1. A zero flag means skipped or unavailable. cell_not_captured
counts reported cells absent from the snapshot, including routes discarded
before traversal. Widening captured openings cannot recover those cells.
Neither query changes dPVS rendering or the static draw safeguards.

## Terrain submission order (v19)

For conservative depth disagreements, terrain_timing groups target appearance
classes as `Class=tested:earlier:later:unchecked`. The probe casts five
rays through the expanded rectangle at the biased depth, excluding the
target instance. Earlier means previously submitted terrain blocked all
five. Later means all five were blocked only after adding terrain submitted
after the report. Subtract both counts from tested for incomplete coverage.
Unchecked includes missing instance identity and the independent limits
of eight tests per class and 327680 ray-triangle checks per sample.
Five hits cannot prove full coverage. This comparison never skips a draw.

## Diagnostic grid (v21)

When all five terrain_timing rays hit, check the other 20 positions on
the same expanded bounds at the same biased depth. diagnostic_grid groups
results as `Class=earlier:later:gap:unchecked`. Earlier means all 25 rays
hit terrain available at report time. Later requires terrain submitted
after the report. Gap means at least one extra ray stayed clear even at
the end of the sample. Unchecked counts five-hit cases beyond the limit
of four grids per class or 655360 additional ray-triangle checks per sample.
The four counts sum to earlier plus later in terrain_timing for that class.
This runs after traversal and cannot affect draw decisions. Only grid_tests,
grid_kept and static_skipped describe the live static trial.

## Live trial cadence (v22)

sample_interval_ms is the minimum interval between sample starts. The
500 ms static trial keeps the existing one-second history requirements
and 25-ray gate. A separate 1000 ms cooldown runs from the last successful
omission across all samples and meshes. cooldown_kept counts otherwise
eligible submissions retained during that cooldown. Timestamps record
the end of a comparison, so their spacing can vary. Compare counters per
elapsed second across builds. Removing the static marker and restarting
disables live omissions and restores the 1000 ms diagnostic interval.

## Static scenery diagnostics (v23)

For valid samples, mesh_bounds is the sum of four mutually exclusive counts
in evaluation order. bounds_uncertain covers unreliable projections.
bounds_margin covers expanded rectangles crossing the viewport or biased
depth crossing the near plane. bounds_under32 and bounds_32_to_64 cover
the remaining nearby meshes by nearest depth in [0,32) and [32,64).
hidden_under32 and hidden_32_to_64 count expanded rectangle occlusions
in those bands. These meshes always draw and receive no live ray checks.

For distant static tests that stayed visible, static_raw_hidden counts
those hidden without the screen and depth margins at submission time.
static_late_terrain counts those hidden with margins at the end of a
terrain-only sample. static_late_mixed counts the same change when other
occluders were also present. These two counts can overlap the raw count.
Later results never feed a live decision. All counts describe reports,
which can include the same object across multiple samples.

## Screen-edge diagnostics (v24)

For valid samples, bounds_margin splits into five exclusive outcomes.
edge_near_plane covers behind-camera sentinels and biased near-plane
failures. edge_offscreen means the original rectangle has no visible area.
edge_close covers remaining targets nearer than 64 units. For distant
targets, edge_partial means the original bounds cross the viewport and
edge_padding means only the two-pixel depth margin crosses it.

For the last two categories the probe clips the expanded rectangle to the
viewport and tests it against terrain already submitted. edge_hidden counts
occluded rectangles. Only the first such rectangle per sample gets a grid
check (edge_grids). edge_covered requires all 25 rays to hit before the
biased depth. This is a diagnostic only. Every edge case still draws.

## Visibility parent diagnostics (v25)

Each rejected detail mesh records the first failing check. parent_missing
means the mesh has no dPVS visibility parent. parent_no_root means the
parent has no appearance pointer. parent_other_root means a different
appearance. parent_cell means the mesh and parent cells differ.
parent_nested means the parent itself has a parent. These five counts sum
to mesh_detail_parent. parent_writer and parent_unbounded sum to
mesh_detail_write. The write-model check takes precedence if both apply.

Each current_parent_* count is the subset where the mesh already occupies
the root's current detail slot. Reading the slot never loads a new level.
All seven reasons retain the draw. No asset names or object IDs are stored.

## Missing detail parents (v26)

DetailAppearance creates level zero and optionally preloads other levels
before creating its dPVS object. The child creation path sets its visibility
parent at that point. missing_level_zero counts active level-zero reports
among parent_missing. It overlaps the following independent sequence.

Starting with all missing-parent reports, each count requires all earlier
checks in this list. missing_stable means current child with no pending
level change. missing_owned checks both dPVS appearance links and the
shared owner. missing_same_cell requires the same non-null cell.
missing_safe_root requires an enabled, bounded root with no parent or
write model. missing_context checks the outdoor camera sample, child
identity and pose guards. missing_terrain requires terrain-only depth.
missing_tested counts distant targets within the expanded viewport
margin. missing_hidden counts occluded rectangles before any ray tests.
No parent is assigned. These reports cannot suppress a submission.

## Parent-first construction trial (v28)

With comparison enabled, place `visibility-parent-first.enabled` beside
the executable before launch to create the default dPVS root before level
zero and any preloaded children. The final shape is still resolved after
level zero loads. This affects all DetailAppearance instances in the trial,
including non-static scenery. By default this disables experimental mesh
omissions even with the static marker present. Sampling returns to 1 Hz.

lod_parent_first records the switch. lod_zero_linked and lod_zero_missing
are cumulative counts of level-zero children with dPVS objects whose
initial parent matched or failed to match the root. Compare parent_missing
separately at draw time. Watch for disappearing buildings, props and
characters while changing distance or crossing doorways. Remove the
parent-first marker and restart to restore the previous construction order
and static marker settings. No game assets are changed.

## Combined trial (v29)

Keep the comparison, parent-first and static markers in place and add
`visibility-combined.enabled` before launch. The first valid sample should
show lod_parent_first=1, static_enabled=1 and sample_interval_ms=500.
The existing 64-unit minimum, terrain-only depth, 25 sightlines and
one-second cooldown still apply. Check static_skipped separately from the
post-query diagnostic grids. Monitor lod_zero_missing and parent_missing
during outdoor travel and doorway transitions. To restore the v28 trial,
remove only the combined marker and restart. The combined marker alone
cannot enable draw suppression.

## Independent camera-cell scenery scan (v30)

Before dPVS runs, scan up to 8192 entries in the client's non-targetable
tangible list. world_total and world_scanned expose truncation. Use rows
with valid=1 and world_valid=1. world_owners counts unique, in-world
static scenery owners in the camera cell passing classifyScenery with
an appearance. The scan uses engine bounds, the largest absolute scale
component, near and far planes, and a two-pixel side margin. It does not
test occlusion or select levels of detail.

world_inside counts potential candidates. world_matched counts those
reported by dPVS through the comparison callback at least once on the
same owner and cell. Extra candidates can be obscured or absent from the
callback stream. Investigate world_rejected_seen (reported owners outside
the independent view). world_uncertain counts unusable bounds separately,
and world_uncertain_seen counts those reported. No identity survives the
sample. snapshot_ms includes collection. These results never filter draws.

## Unmatched candidate depth (v31 onward)

Run the following from the repository root on a completed capture.

```cmd
python tools/build-vs2026/visibility/check_world.py visibility-compare-v69.csv
```

For each valid world sample, world_inside minus world_matched equals the
sum of the seven extra_* columns. v30 lacks per-owner bounds and depth
history, so the checker leaves those older results unclassified.

* guarded covers near-plane crossings, unreliable projections and the
  viewport margin. no_depth means no usable depth input was submitted.
* clear means the completed CPU depth buffer did not fully cover the
  expanded camera-space bounding box at the biased nearest depth.
* terrain and geometry mean that only that layer sufficed on replay.
  Geometry is limited to submitted write meshes, not all buildings.
* either means both layers independently covered the target. combined
  means the complete buffer covered it but neither separate replay did.

Depth comes from the sampled camera cell and depends on the callbacks
received. These categories measure coverage and cannot establish why dPVS
omitted a report. At most two additional buffer rebuilds run per sample
after draw decisions. No additional draw can be skipped by this pass.

## Interior discovery (v32)

When the camera is indoors, the client snapshots room shells and eligible
props in the camera cell and connected interior cells before the dPVS query.
It scans up to 8192 entries each in the tangible and non-targetable tangible
lists. Initialized tangible or static objects with appearances qualify.
Starting with v53, the scan accepts non-child objects attached directly to
the room owner. Object::setParentCell uses this attachment for ordinary
indoor residents. Older scans skipped these props even in furnished rooms.
Creatures, portal owners, child objects, other attachments and objects with
dynamics stay excluded. These lists can include objects outside the v30
static subset. Check room_local_owners and room_neighbor_owners separately.
A zero count gives no visibility evidence for that group.

The scan uses a separate copy of the portal graph with the same two-pixel
opening margin. Shells follow cell reachability. Prop bounds are projected
in camera space with a two-pixel margin. Unknown bounds and near-plane
crossings stay candidates in reachable rooms. No terrain depth is applied
to rooms. The scan cannot veto a draw.

Read rows with valid=1 and room_valid=1. room_truncated flags a list cap.
room_uncertain counts props with unreliable bounds. room_cell_mismatch
counts callbacks with a different cell before a matching report. Shell,
local and neighbor counts use distinct owners within each sample.
Candidates passed traversal. Matched candidates also received a dPVS
callback. Investigate rejected_seen for reports outside the predicted
set. Unmatched candidates can reflect occlusion, missing callbacks, or
a child reported under a different owner. The old indoor_owners metric
still covers only the v30 camera-cell static subset.

## Indoor prop decisions (v54)

Before dPVS runs, each sampled prop receives one prediction. No indoor draw
is suppressed. The counters exclude building shells and count owners once
per sample, even when several detail levels report the same owner.

* room_prop_fallback retains uncertain bounds and all props in a truncated scan.
* room_prop_keep retains the remaining props reached through the portal graph.
* room_prop_portal_only retains portal rejections whose bounding sphere still
  intersects the camera frustum with a one-pixel margin.
* room_prop_outside counts only props rejected by both tests.

The corresponding _seen values count same-cell dPVS reports. Investigate
any room_prop_outside_seen before considering live rejection. Zero reports
with zero outside predictions provide no evidence. A missing callback alone
does not prove invisibility. Older captures have no decision columns.

## Opt-in indoor mesh trial (v55)

The comparison build requires both visibility-compare.enabled and
visibility-room.enabled next to the executable. Remove visibility-room.enabled
and restart to return to measurement only. The standard build has no trial.

Only sampled frames can omit a shader submission. dPVS still traverses cells
and reports appearances. Shadow, reticle and other callbacks still run.
The trial examines the first matching non-fading mesh per local prop, keyed
by its owner, cell and current callback instance. It requires a standalone
mesh without child objects, visibility parents, write models, pose disagreement
or uncertain bounds. Truncated scans and detected cell mismatches keep draws.
Neighboring rooms and building shells stay on the original path.

room_trial_checked counts local props examined. room_trial_eligible counts
those passing the context checks. room_trial_outside requires both v54
rejections. room_trial_confirmed additionally requires the snapshot and live
boxes to clear the same screen edge by more than eight pixels.
room_trial_skipped counts actual omissions, limited to one per sample and
one per second. A zero skip count does not validate the omission path.
The trial does not save any work on props already culled by dPVS.

## Local prop eligibility (v56)

Compare room_local_outside (pre-query predictions) with the _reported and
_checked columns (matching dPVS callbacks and live mesh checks). If dPVS
already culled a prop, the draw hook cannot skip it a second time. Zero
reported outside props means this run cannot exercise a live omission.

Each checked but ineligible owner contributes to one room_block_* counter
for the first failed condition. Secondary means the mesh is not the owner's
primary appearance. Children counts owners with child objects. Scan includes
truncation or a cell mismatch. Bounds covers fallback and depth limits.
Context covers stale or missing mesh reports. Parent indicates a visibility
parent. Unbounded, write, skeletal, behind and pose describe the source
callback. The totals must equal checked minus eligible. These diagnostics
do not change the v55 draw decision.

## Secondary mesh observations (v57)

Secondary draws always continue. The six room_detail categories partition
room_block_secondary. Other means the owner has no detail root. Changing
covers a pending transition or a child outside the current slot. Unlinked
means the expected root is missing or differs from the actual parent. Writer
identifies an occlusion writer. Unsafe includes invalid ownership, cell,
nesting, enablement or bounds flags. Current requires the active slot and
a verified parent. This inspection never requests another detail level.

room_detail_eligible counts Current observations that also pass the other
room checks, with the verified parent allowed. room_detail_outside counts
the eligible subset predicted outside before traversal. Neither counter
authorizes a skip. Compare them with room_local_outside_reported to see
whether any predicted rejection even reached the callback.

## Before-query indoor trial (v69)

In a separate comparison client, add visibility-room-prequery.enabled
beside visibility-compare.enabled and visibility-room.enabled. Remove the
new marker and restart to return to the previous trial. All three markers
are required. The standard client has no trial.

Each sampled interior query inspects at most 16 local offscreen prop
candidates. The root and loaded mesh must clear the same screen edge by
more than eight pixels. Only a stable, enabled child with a verified parent,
matching cell and transform, unit scale and no write model can qualify.
The root stays active. No lazy loads or new detail levels are requested.

By default, eligible samples start with a control. Live samples temporarily disable
one child during traversal, at most once per second. Add the optional
visibility-room-batch.enabled marker to raise room_pre_limit to three.
Each query uses one decision for all selected children. The sample holds
references and restores children in reverse order. A callback for any
selected owner (including controls) or a failed restoration sets
room_pre_halted and stops future pre-query exclusions for this process. The older room draw trial does
not skip any draw in a selected control or live sample.

room_pre_control, room_pre_excluded and room_pre_restored count owners.
The checker counts queries with multiple selected owners in
room_pre_multi_control and room_pre_multi_live. Each
exclusion requires a restoration. Investigate any room_pre_control_seen
or room_pre_excluded_seen. Only controls provide unmodified visibility
evidence. An excluded object's missing callback cannot validate the
prediction. Without the visit marker, controls and exclusions may sample different objects.

With the batch marker active, visibility-room-visit.enabled opts into
two consecutive live samples after each control, at the sampling cadence
instead of the one-second exclusion cooldown. A camera cell change, even
between samples, or a sample without a selection resets the sequence.
room_pre_visit is a process-local visit number. No cell addresses are logged.
room_pre_step is zero without a selection, one for a control and two or
three for live samples. The checker counts complete pairs in room_pre_live_pairs
and pairs with multiple exclusions in both samples in room_pre_multi_pairs.
By default the samples can span multiple rendered frames.

Starting in v62, visit trials assign each control owner and mesh handle
a slot. Live selections must still pass all current checks and match a
slot from the preceding sample. An unmatched mesh stays enabled. If no
slot survives, the next eligible sample starts a new control. The numeric
tokens are compared only within a sequence and cannot detect reuse of
both addresses. room_pre_mask records the selected slots as bits 0 to 2.
room_pre_unmatched counts otherwise eligible candidates left enabled
because they did not match. The checker sums third-step selections in
room_pre_matched_twice, counting occurrences across completed sequences.

With the visit trial enabled, visibility-room-frames.enabled groups indoor
samples into bursts of up to three consecutive graphics updates. The first
query is a control. Each of the next two updates can temporarily exclude
matching meshes. Restoration still happens before returning from each query.
A duplicate view cannot advance the sequence. A frame gap, cell change,
empty selection or delay of a full sample interval ends it. After the last
sample, wait three sample intervals before a new indoor control. Outdoor
queries retain their ordinary cadence. Remove the frames marker and restart
to restore v62 timing.

room_pre_burst marks indoor burst samples. room_pre_frame is the unsigned
graphics update counter. The checker verifies frame adjacency including
wraparound and reports room_pre_burst_controls and room_pre_burst_pairs.
Frame numbers indicate graphics updates and do not prove screen presentation.

For a longer test, add visibility-room-extended.enabled alongside the frames
marker and restart. Indoor bursts then use one control and up to eight live
updates. The next control waits nine sample intervals after the last sample.
Every mesh must still match its previous slot on every update and is restored
after each query. Removing just the extended marker restores v63 timing.

room_pre_length includes the control. For length nine, the checker reports
room_pre_extended_controls, room_pre_extended_complete and room_pre_extended_multi
(the subset completing with multiple meshes). room_pre_matched_eight sums
surviving mesh selections across completed bursts. Pair counters still describe
the first two live updates only.

Add visibility-room-continuous.enabled alongside the extended marker to
remove the pause between indoor sequences. Each eligible graphics update
gets at most one sample. Controls still precede up to eight live checks.
A frame gap, stall, room change or empty selection requires a fresh control.
The existing safety stop disables continuous sampling and further exclusions.
Outdoor scheduling is unchanged. Remove just the continuous marker and
restart to return to the extended trial with pauses.

room_pre_continuous identifies this mode. room_pre_interval_us measures
time between sample starts on adjacent updates in one cell, including game
work and diagnostic overhead. Zero means no timing is available. The checker
reports median, 95th percentile and maximum intervals in microseconds.
room_pre_longest_streak counts consecutive sampled updates in a single visit,
including controls and updates without eligible meshes. Full per-frame CSV
logging increases disk use. Use this mode for short staging runs.

## Indoor portal windows

Add visibility-room-paths.enabled to a comparison client to traverse the
padded graph before collecting props. Reuse each room's separate clipped
openings for object tests. Skip the prop lookup after cell identification
if no path reaches that cell. Shells remain available for comparison.
dPVS still traverses the scene and emits callbacks. This filter only reduces
work in the experimental scan. Remove the marker and restart to revert.

room_path_cells counts captured cells including the camera cell.
room_path_clipped counts cells without a reachable opening. room_path_bypassed
counts skipped object-list entries before eligibility checks, not saved draws.
room_path_conflicts counts cell or object reports in excluded rooms, unknown
cell reports and differences with the padded post-query traversal.
A conflict, failed traversal or invalid comparison sets room_path_halted
and returns later samples to the unfiltered scan for the process.

## On-demand portal traversal

With the paths and visit markers active, add visibility-room-walk.enabled
to test indoor exit collection. The first sample in each camera cell and
every ninth sample thereafter collect the full graph and replay the new
walk (room_walk_mode 1). Other indoor samples request exits only when a
clipped portal window reaches the room (mode 2). Another path can open
a new view through a previously visited cell. Its exits are reused.
Depth eight is visible but is never expanded. Mode zero keeps the old scan.
This changes comparison work only. dPVS still supplies render callbacks.

room_walk_expanded counts unique cells whose exits the walk requested.
The checker totals live expansions and clipped cells separately from controls.
The captured graph may be smaller on live updates. A clipped cell count
does not measure avoided draws. Unmapped object callbacks, disagreements
with the padded traversal or invalid scans disable the walk and the path
filter until restart. Removing the walk marker restores the v66 path filter.

## Reusing portal windows

With walk mode enabled, add visibility-room-reuse.enabled to use the live
walk's clipped windows directly for room and prop filtering. This skips
the copy of every exit and the second pre-query traversal on mode 2 samples.
Controls still collect the full graph. Both traversals visit exits in the
same order, so every rectangle and its position in the list must match.

room_walk_reused counts samples that consumed live windows. room_walk_verified
counts exact matches against the padded replay of the captured graph after
dPVS traversal. A mismatch stops path filtering for the process. A replay
cannot check exits that were never captured, so full controls and checks
against dPVS callbacks remain active. Remove the reuse marker and restart
to return to separate pre-query traversals.

## Indoor doorway capture

visibility-room-guard.enabled keeps indoor openings that overlap the
viewport after the existing two-pixel padding. The graph stores the original
rectangle. It also treats openings whose farthest point is between minus
one near distance and the near plane as uncertain, retaining the incoming
view during crossings. Closed and disabled portals remain excluded.
Remove the marker and restart for the previous capture policy.

room_guard_near and room_guard_edge count retained openings. For reported
cells missing from the graph, room_guard_back and room_guard_side count
targets with only behind-plane or only offscreen rejected entrances.
room_guard_other covers mixed or unknown routes. These describe candidate
entrances and do not establish the cause of a miss. capture_dropped counts
failed log writes since the last successful row. A failed write restarts the
control sequence. Read only newline-terminated rows during play.
