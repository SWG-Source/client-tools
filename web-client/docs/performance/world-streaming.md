# World streaming

When you cross a doorway, SWG Web Client may need to create every missing object in the room during a single update. Turning the camera can trigger requests for finer models of objects already in the scene. Both can delay a frame, but the work runs in different parts of the engine.

| When the pause happens | Start here |
| --- | --- |
| Entering the world | [Snapshot preload and readiness](#initial-scene-load) |
| Crossing into a new area or room | [Object creation and lifetime](#object-creation) |
| Waiting for the ground to fill in | [Terrain selection and insertion](#terrain-tiles) |
| Turning the camera | [Level of detail requests](#model-detail-selection) |
| Many files finish at once | [Game thread callbacks](#loader-callbacks) |

## Initial scene load

The loading camera turns through **16 directions** from the player’s position. Each step requires a player object, terrain ready for play, an idle asynchronous loader and completion of the snapshot, space and file-cache preloaders.

When you change planets, the Web Client can show the destination’s loading screen for one frame before closing the old scene. The preview can appear before any part of the new scene is ready.

Character selection supplies a planet name. Once the server confirms the scene, the [artwork selector](../../public/splash.js) uses the arrival coordinates. On Tatooine, for example, (3,460, −4,768) selects Mos Eisley. The game never waits for the image to load. Crossing a landmark boundary during play leaves the view alone.

The world snapshot records object positions, template names and room contents. The game indexes these records for spatial searches and can preload the templates they reference.

A single expensive template can stall the progress display. The preload loop checks elapsed time **between templates**, so one template can exceed the configured interval.

<details>
<summary>Loading screen requirements</summary>

The [desktop transition](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/client/library/clientGame/src/shared/network/GameNetwork.cpp#L480-L497) closes the old ground scene first. The Web Client enables [`[ClientGame] loadingScreenFirst`](../../native/source/engine/client/library/clientGame/src/shared/network/GameNetwork.cpp#L694-L715) by default. The [preview](../../native/source/game/client/library/swgClientUserInterface/src/shared/core/SwgCuiManager.cpp#L233-L270) moves the destination page to the front unless the page is unavailable, a loading screen is already visible or the interface is changing modes.

The [game loop](../../native/app/build-app.sh#L112) runs on a worker. The page can still receive input during a preload step.

[`GroundScene::postload`](../../native/source/engine/client/library/clientGame/src/shared/scene/GroundScene.cpp#L1528-L1544) loads the snapshot unless the scene disables it. [`preloadWorldSnapshot`](../../native/source/engine/client/library/clientGame/src/shared/core/ConfigClientGame.cpp#L1113-L1116) defaults to on for a memory limit of 375 MiB or more.

The [template loop](../../native/source/engine/client/library/clientGame/src/shared/core/WorldSnapshot.cpp#L957-L1024) gets 1,000 ms per call by default. Lowering `[ClientGame] loadingSliceMs` allows more frequent progress updates and message processing but can spread the same work across more frames.

The [scene update](../../native/source/engine/client/library/clientGame/src/shared/scene/GroundScene.cpp#L2229-L2255) also advances the [space preloader](../../native/source/engine/client/library/clientGame/src/shared/core/SpacePreloadedAssetManager.cpp#L295-L320) in space scenes and the [file cache](../../native/source/engine/shared/library/sharedUtility/src/shared/CachedFileManager.cpp#L183-L202) when files are queued. The space preloader gets its own `loadingSliceMs` interval. The file cache uses a separate one-second loop. Neither shares the snapshot timer.

The [readiness checks](../../native/source/engine/client/library/clientGame/src/shared/scene/GroundScene.cpp#L1986-L2006) precede each [camera step](../../native/source/engine/client/library/clientGame/src/shared/scene/GroundScene.cpp#L2464-L2488). With deferred textures enabled, [`picturesAreThere`](../../native/source/engine/client/library/clientGame/src/shared/scene/GroundScene.cpp#L2367-L2382) allows another draw after the turn and can wait for [recently visible or nearby textures](../../native/graphics/webgl/draw/Demand.inc#L502-L506). The five-second threshold applies only to this final check.

Three other options are off by default.

- [`loadingPreparesPlanet`](../../native/source/engine/client/library/clientGame/src/shared/core/WorldSnapshot.cpp#L599-L629) can start preparing a selected planet before entry when there is no active scene.
- `loadingLooksRound` samples other directions while the current one loads. The final 16-step turn still runs.
- [`[ClientTerrain] earlyLoadEnd`](../../native/source/engine/client/library/clientTerrain/src/shared/appearance/ClientProceduralTerrainAppearance.cpp#L2334-L2349) lets the terrain report readiness with requests still pending once it has enough coverage for play. The other readiness checks still apply.

</details>

## Object creation

By default, the main snapshot loop examines up to **1,000 pending creation entries per update**. Entries reserved for events count toward this limit even when no object is created.

Creating an object may require a template lookup and a building layout check. Buildings that share a layout file can reuse its checksum while retaining their own room contents.

A separate loop visits every child record of a newly visible room and tries to create any missing objects. The main loop’s 1,000-entry limit does not apply here.

<details>
<summary>Snapshot search cache</summary>

The world is divided into cells, including individual rooms. [`WorldSnapshot::update`](../../native/source/engine/client/library/clientGame/src/shared/core/WorldSnapshot.cpp#L1233-L1306) can skip a search if the cell is unchanged, no creations or deletions are pending and the reference position has moved [less than 4 m](../../native/source/engine/client/library/clientGame/src/shared/core/WorldSnapshot.cpp#L470-L481) since the previous search.

Pending deletions can force a search every update. With [`shortSearch`](../../native/source/engine/client/library/clientGame/src/shared/core/WorldSnapshot.cpp#L145-L164) on by default, the game [collects candidates](../../native/source/engine/client/library/clientGame/src/shared/core/WorldSnapshot.cpp#L1154-L1181) within an extra 8 m margin. The [reuse check](../../native/source/engine/client/library/clientGame/src/shared/core/WorldSnapshot.cpp#L1070-L1088) permits another pass over that list while it remains valid and the reference position stays within 7 m of the search center.

The [desktop layout check](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/client/library/clientGame/src/shared/core/WorldSnapshot.cpp#L149-L158) requests the checksum each time it applies. The Web Client caches [successful lookups by filename](../../native/source/engine/client/library/clientGame/src/shared/core/WorldSnapshot.cpp#L172-L195), skips empty names and retries failures on the next request. [`rememberLayoutChecksums`](../../native/source/engine/client/library/clientGame/src/shared/core/WorldSnapshot.cpp#L136-L139) defaults to `true`.

The [main creation loop](../../native/source/engine/client/library/clientGame/src/shared/core/WorldSnapshot.cpp#L1371-L1415) and [visible room loop](../../native/source/engine/client/library/clientGame/src/shared/core/WorldSnapshot.cpp#L1451-L1484) both use the [template and layout checks](../../native/source/engine/client/library/clientGame/src/shared/core/WorldSnapshot.cpp#L199-L252).

</details>

### Object lifetime

Snapshot objects usually stay in memory until the scene ends. Appearance templates have a separate lifetime. An eligible named template can remain available for 15 to 20 seconds after its last reference disappears.

<details>
<summary>Object removal and template expiry</summary>

The [default deletion test](../../native/source/engine/client/library/clientGame/src/shared/core/WorldSnapshot.cpp#L1486-L1507) reads a distance that stays at zero on the active search path. Walking out of range therefore leaves the object in place.

The optional [`unloadFarObjects`](../../native/source/engine/client/library/clientGame/src/shared/core/WorldSnapshot.cpp#L1115-L1149) path is off by default. Each full search can remove up to four whole objects at least 1.5 times their loading radius away.

The occupied building and objects with contents outside the client cache are protected. Removing a building also clears its rooms, which may need furnishing again on a return visit.

The Web Client enables [timed caching](../../native/source/game/client/application/SwgClient/src/win32/ClientMain.cpp#L331-L340) for eligible named templates. [`AppearanceTemplateList::release`](../../native/source/engine/shared/library/sharedObject/src/shared/appearance/AppearanceTemplateList.cpp#L357-L377) caches them on the last release. The [default interval](../../native/source/engine/shared/library/sharedObject/src/shared/core/ConfigSharedObject.cpp#L57-L59) is 15 seconds plus up to 5 seconds of random variation. A [later lookup](../../native/source/engine/shared/library/sharedObject/src/shared/appearance/AppearanceTemplateList.cpp#L583-L592) can reuse a template until an expiry check removes it.

</details>

### Distance-based prefetch

The game can prioritize pending object creation by relative distance or fetch templates beyond the normal search radius. Both options are off by default.

<details>
<summary>Distance ranking and the prefetch radius</summary>

[`[ClientGame/WorldSnapshot] nearestFirst`](../../native/source/engine/client/library/clientGame/src/shared/core/WorldSnapshot.cpp#L1195-L1219) divides squared distance by squared loading radius, with a minimum radius of 1 m. Event entries sort last. The camera’s model detail queue uses a separate ordering rule.

[`[ClientGame] snapshotPrefetchMeters`](../../native/source/engine/client/library/clientGame/src/shared/core/SnapshotPrefetch.cpp#L141-L155) defaults to zero, leaving the worker off. A positive margin enables a [search](../../native/source/engine/client/library/clientGame/src/shared/core/WorldSnapshot.cpp#L399-L442) for up to 64 distinct template names per pass. Moving at least one eighth of the margin permits another pass. Turning in place does not.

</details>

## Terrain tiles

The game can split a terrain tile into four children. Workers can build them in parallel, but the game adds them in request order. A slow first child holds up its completed siblings.

During play, the game aims to spend **1 ms per frame** inserting terrain. It stops at the first unfinished request and checks elapsed time only between groups with different parents. A group can exceed the target, and new tiles can trigger vegetation updates.

<details>
<summary>Tile order, worker count and jumps over 512 m</summary>

1. With `keepTerrainSelection=2`, the default, the [terrain selector](../../native/source/engine/client/library/clientTerrain/src/shared/appearance/ClientProceduralTerrainAppearance_LevelOfDetail.cpp#L855-L878) can reuse unchanged branches of the terrain tree.
2. By default, `orderGroundRequests` gives [priority](../../native/source/engine/client/library/clientTerrain/src/shared/appearance/ClientProceduralTerrainAppearance_LevelOfDetail.cpp#L476-L492) to the original client’s coverage, then two distance bands, other visible tiles and finally the rest. Nearer tiles come first within a category. A [table keyed by position and size](../../native/source/engine/client/library/clientTerrain/src/shared/appearance/ClientProceduralTerrainAppearance_LevelOfDetail.cpp#L1604-L1692) avoids scanning the pending list for every tile. The game sorts requests before locking the queue.
3. [Threaded generation](../../native/source/engine/client/library/clientTerrain/src/shared/core/ConfigClientTerrain.cpp#L271-L273) defaults to on. With `groundWorkers=0`, the [thread budget](../../native/source/engine/shared/library/sharedFoundation/src/shared/ThreadBudget.h#L26-L42) selects one worker below six reported processors, two at six or seven and three at eight or more. [Workers](../../native/source/engine/client/library/clientTerrain/src/shared/appearance/ClientProceduralTerrainAppearance_LevelOfDetail.cpp#L1251-L1367) reserve positions in order, then release the lock to build tiles.
4. [`groundInsertMilliseconds`](../../native/source/engine/client/library/clientTerrain/src/shared/appearance/ClientProceduralTerrainAppearance_LevelOfDetail.cpp#L151-L158) sets the [insertion target](../../native/source/engine/client/library/clientTerrain/src/shared/appearance/ClientProceduralTerrainAppearance_LevelOfDetail.cpp#L1424-L1486). Initial fill and [jumps over 512 m](../../native/source/engine/client/library/clientTerrain/src/shared/appearance/ClientProceduralTerrainAppearance.cpp#L1266-L1278) can suspend the limit until selection finishes. For [terrain changes](../../native/source/engine/client/library/clientTerrain/src/shared/appearance/ClientProceduralTerrainAppearance_LevelOfDetail.cpp#L1521-L1596), the game waits until all replacement tiles are ready before swapping them in. Either case can concentrate more work in one frame than ordinary travel.

</details>

## Model detail selection

A model can have several levels of detail (LOD). While the preferred level loads, the game searches outward for an available alternative, checking the coarser level first at each step. If none is ready, the object can disappear from that frame.

![Two example meshes represent the same shape. The game can draw the loaded 64-triangle mesh while the requested 256-triangle mesh loads. If no detail level is ready, the game can skip that object.](../assets/model-choice.svg)

The game prioritizes deferred requests by squared distance to the camera. During play, it checks the **4 ms** allowance after each request, so even one request can exceed it. Scene loading skips this time check.

![The queue compares squared camera distances. B at 10 m comes first, then C at 20 m. A and D tie at 40 m, so the earlier request for A goes third.](../assets/model-priority.svg)

### Queue indexing threshold

The earlier browser queue scanned a list for duplicates, scanned again for the nearest request and shifted entries on removal. Draining 512 distinct requests required 511 comparisons, then 510, down to one. That totals **130,816 distance comparisons** for selection alone.

The Web Client keeps small batches in a linear list. With 64 entries waiting, the next request normally builds an index to detect duplicates and a heap to select the nearest model. Even a repeat request can trigger this transition.

<details>
<summary>Request priority and cancellation</summary>

The [distance selector](../../native/source/engine/client/library/clientObject/src/shared/appearance/DetailAppearance.cpp#L708-L752) looks for a loaded alternative. With the asynchronous loader active and [`readLevelsWhileDrawing`](../../native/source/engine/client/library/clientObject/src/shared/appearance/DetailAppearance.cpp#L88-L93) off, the [draw path](../../native/source/engine/client/library/clientObject/src/shared/appearance/DetailAppearance.cpp#L284-L290) queues a level the template has never created. The queue records the squared camera distance at request time.

If the template has already created that level for another object, the game can request it immediately. [Forced low detail](../../native/source/engine/client/library/clientObject/src/shared/appearance/DetailAppearance.cpp#L577-L601) bypasses the queue. Forced high detail uses the same request path for the finest level.

The [game loop](../../native/source/engine/client/library/clientGame/src/shared/core/Game.cpp#L1208-L1216) calls [`makeWantedLevels`](../../native/source/engine/client/library/clientObject/src/shared/appearance/DetailAppearance.cpp#L267-L279) before processing loader callbacks. [`DetailWanted`](../../native/source/engine/client/library/clientObject/src/shared/appearance/DetailWanted.h#L26-L104) preserves the same ordering rules in both representations.

- Repeat requests for the same object and level retain the [smaller distance](../../native/source/engine/client/library/clientObject/src/shared/appearance/DetailWanted.h#L109-L134). Ties preserve the original request order, even when a later update creates the tie.
- When an object [leaves the world](../../native/source/engine/client/library/clientObject/src/shared/appearance/DetailAppearance.cpp#L807-L814) or is destroyed, the queue cancels all its pending levels. [Stale entries](../../native/source/engine/client/library/clientObject/src/shared/appearance/DetailWanted.h#L136-L172) cannot give a new object at the same address the old object’s priority.
- An [index rebuild](../../native/source/engine/client/library/clientObject/src/shared/appearance/DetailWanted.h#L203-L237) compacts storage while preserving the order of live requests. A `NaN` distance forces a linear scan for the rest of that batch.

[`finestAhead`](../../native/source/engine/client/library/clientObject/src/shared/appearance/DetailAppearance.cpp#L62-L80) defaults to on, but [advance requests](../../native/source/engine/client/library/clientObject/src/shared/appearance/DetailAppearance.cpp#L298-L351) also require forced high detail, which defaults to off. After scene loading, the game can request one nearby model at its finest level per frame when the visible queue is empty. The defaults allow eight outstanding loads within 128 m of the player.

</details>

### Ray intersections

To identify the triangle under the pointer, the game first rules out regions of the collision mesh that the ray misses.

<details>
<summary>Collision mesh traversal</summary>

The [desktop collision code](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/client/library/clientGraphics/src/shared/ShaderPrimitiveSetTemplate.cpp#L525-L573) already divides some meshes into buckets. For larger buckets, the Web Client builds [bounding boxes on first use](../../native/source/engine/client/library/clientGraphics/src/shared/ShaderPrimitiveSetTemplate.cpp#L600-L637) for [groups of 16 blocks](../../native/source/engine/client/library/clientGraphics/src/shared/ShaderPrimitiveSetTemplate.cpp#L96-L97), each block holding up to 16 faces. Missing a full group eliminates 256 faces.

[Buckets with 32 faces or fewer](../../native/source/engine/client/library/clientGraphics/src/shared/ShaderPrimitiveSetTemplate.cpp#L666-L691) use direct triangle tests. For larger buckets, a box can rule out a hit, but the surviving triangles still determine what the ray struck. [`meshPickingBlocks`](../../native/source/engine/client/library/clientGraphics/src/shared/ShaderPrimitiveSetTemplate.cpp#L793-L794) defaults to on.

</details>

## Loader callbacks

The game thread runs callbacks for completed reads. When several workers finish together, the burst of callbacks can delay the next frame.

<details>
<summary>Loader threads, callbacks and frame budgets</summary>

The [asynchronous loader](../../native/source/engine/shared/library/sharedFile/src/shared/ConfigSharedFile.cpp#L39-L44) defaults to on. If it cannot open the [data file](../../native/source/engine/shared/library/sharedFile/src/shared/AsynchronousLoader.cpp#L965-L978) for the current shader capability, it does not install and the draw path requests model levels directly.

The loader normally handles [dependency lookup and decompression](../../native/source/engine/shared/library/sharedFile/src/shared/AsynchronousLoader.cpp#L1045-L1056) in the background. It can unpack files itself. It gets no extra helper below four reported processors, one at four to seven and two at eight or more.

The [archive reader](../../native/source/engine/shared/library/sharedFile/src/shared/FileStreamer.cpp#L154-L163) and [direct game thread reads](../../native/source/engine/shared/library/sharedFile/src/shared/FileStreamer.cpp#L330-L357) are enabled by default. Direct reads can bypass the ordinary queue, but a [missing block](../../native/platform/engine/shared/library/sharedFile/src/linux/OsFile.cpp#L992-L1028) can still stall the caller.

The [desktop client](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/shared/library/sharedFile/src/shared/ConfigSharedFile.cpp#L39-L44) and the [Web Client](../../native/source/engine/shared/library/sharedFile/src/shared/ConfigSharedFile.cpp#L39-L44) both default to `asynchronousLoaderCallbacksPerFrame=0`. Zero sets [no count limit](../../native/source/engine/shared/library/sharedFile/src/shared/AsynchronousLoader.cpp#L1940-L1950) on the ordinary callbacks processed by the [completion loop](../../native/source/engine/shared/library/sharedFile/src/shared/AsynchronousLoader.cpp#L1784-L1827).

[`[SharedFoundation] frameBudget`](../../native/source/engine/client/library/clientGame/src/shared/core/Game.cpp#L1129-L1144) is off by default. When enabled, it assigns targets of 4 ms during play, 8 ms for catch-up and 100 ms during loading.

The [scheduler](../../native/source/engine/shared/library/sharedFoundation/src/shared/FrameBudget.h#L79-L125) estimates costs from previous work. [Nearby requests, cancellations and a blocked reader](../../native/source/engine/shared/library/sharedFile/src/shared/AsynchronousLoader.cpp#L405-L438) can bypass deferral. These targets cover only participating work.

</details>

## Queue tests

If an object reuses a memory address, it must never inherit the previous object’s requests. The checks also cover terrain insertion when workers finish out of order.

<details>
<summary>Offline queue tests</summary>

From `web-client/` on Linux, use Bash, GNU C++14, `sed` and `timeout`. Neither check needs game files.

```sh
bash native/app/tests/detail_wanted_test.sh
bash native/app/tests/terrain_chunk_lookup_test.sh
```

The [detail test](../../native/app/tests/detail_wanted_test.cpp) compares the queue with a linear reference across threshold crossings, ties, repeated requests, partial drains, cancellation and address reuse. Expect `39605 matching pops and empty checks`.

The [terrain test](../../native/app/tests/terrain_chunk_lookup_test.cpp) compares request ordering and exercises worker completion. Look for `terrain_chunk_lookup_test: OK`.

</details>

## Model queue benchmarks

With the game’s STLport headers, median time to fill and drain a Memory64 queue of 512 requests fell from **372.03 to 35.03 µs**. For four requests it rose from **0.046 to 0.065 µs**.

This test isolates queue operations. The number of requests during a turn and the cost of creating and drawing models depend on the scene.

<details>
<summary>STLport results by batch size</summary>

A standalone Memory64 program gave both queues the same squared distances for distinct objects. It alternated which queue ran first, timed each batch from the first request to the final removal and checked that both returned the same results.

| Requests | Linear queue (µs) | Current queue (µs) |
| ---: | ---: | ---: |
| 4 | 0.046 | 0.065 |
| 16 | 0.509 | 0.554 |
| 64 | 6.29 | 6.43 |
| 128 | 23.73 | 7.25 |
| 512 | 372.03 | 35.03 |
| 1,024 | 1,484.62 | 68.12 |
| 4,096 | 23,475.83 | 392.33 |

Each value is the median time per batch over seven paired samples after warm-up. Smaller batches ran more times per sample. The 4,096-request case is a stress test.

The test used Emscripten 7.0.5 at `-O2`, the project’s STLport headers and ordinary C++ allocation in a Node.js 26.13.1 worker on Linux x64. It excludes file reads, appearance creation, rendering and browser scheduling.

</details>

### Linux and Wasm64 timings

A second experiment ran both queues on Linux x86-64 and in Memory64 under Node.js. Each build used its toolchain’s default standard library. Compare the queues **within each target**.

<details>
<summary>Compiler results by batch size</summary>

On Linux x86-64, activate the [Emscripten SDK](../../native/README.md#toolchain). Use Node.js 24 or newer, Python 3 and a host C++ toolchain. Run the benchmark from `web-client/`.

```sh
CXX="$EMSDK/upstream/bin/clang++" NODE="$(command -v node)" \
  bash native/app/tests/detail_wanted_bench.sh > detail-samples.csv
```

The [benchmark script](../../native/app/tests/detail_wanted_bench.sh) prints medians to the terminal and writes a header and **448 sample rows** to `detail-samples.csv`. The [driver](../../native/app/tests/detail_wanted_bench.cpp) seeds both queues with the same requests, drains them and compares output checksums. A mismatch stops the run.

Sample counts, object layout and timing conditions differ from the STLport experiment. The table reports median microseconds per batch.

| Requests | x86-64 list | x86-64 current | Memory64 list | Memory64 current |
| ---: | ---: | ---: | ---: | ---: |
| 4 | 0.028 | 0.033 | 0.066 | 0.050 |
| 16 | 0.298 | 0.320 | 0.681 | 0.502 |
| 64 | 2.83 | 3.18 | 8.98 | 6.26 |
| 65 | 2.92 | 3.13 | 9.31 | 3.26 |
| 128 | 8.78 | 6.39 | 35.10 | 6.60 |
| 512 | 110.39 | 35.12 | 537.14 | 36.79 |
| 1,024 | 406.31 | 77.55 | 2,092.03 | 80.68 |
| 4,096 | 5,876.28 | 366.85 | 33,200.77 | 334.02 |

A fresh queue stays linear through 64 distinct requests. The 65th normally triggers indexing. At that size, the current queue was slower on x86-64 and faster in Memory64. Repeated runs can favor either queue at the boundary.

</details>

<details>
<summary>Benchmark configuration</summary>

Both targets used the Clang 24 frontend from Emscripten 7.0.5 on a Ryzen 9 7950X under Linux, with `-O2`, 64-bit pointers and 16-byte entries. The WebAssembly module ran under Node.js 26.13.1. The test alternated target order over four runs. Each batch had two warm-ups and seven measured pairs per run. The driver also alternated which queue ran first.

At 512 requests, a separate rebuild measured 111.94 → 35.18 µs on x86-64 and 534.22 → 38.61 µs in Memory64. Both measurements exclude file reads, model creation, the graphics driver and display timing.

</details>

[512-request chart and desktop comparison](desktop-and-web.md#model-queue-benchmarks)

For a frame-time comparison, repeat a [playable session](../TESTING-AND-BENCH.md#in-game-tests) along the same camera path at the same display rate and graphics settings. Record typical and slow frames separately for the first visit and the return trip.

A 60 Hz display allows about 16.7 ms per refresh. At 120 Hz the interval falls to 8.3 ms. A 4 ms callback alone consumes nearly a quarter of the first interval and almost half of the second.

---

[← Camera](input-and-camera.md) · [Performance](README.md) · [Archives →](asset-streaming.md)
