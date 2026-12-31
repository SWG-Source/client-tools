# Windows and Web Client comparison

At 240 updates per second, the desktop zoom formula closes 99.53% of the distance to a fixed target in 100 ms. The Web Client closes 73.79%, the same distance the desktop camera covers at 60 Hz. Scaling each step to the time available keeps a faster update loop from accelerating the camera.

[Browse 38 changes and defaults](changes.md), [time a single algorithm change](#model-queue-benchmarks) or [compare two live sessions](#benchmark-setup).

[Camera timing](#zoom-speed-by-frame-rate) · [Toolbar positions](#toolbar-positions-by-resolution) · [Game files](#startup-and-file-access) · [Rendering](#model-loading) · [C++ timings](#model-queue-benchmarks)

## Zoom speed by frame rate

![After 100 ms the original zoom rule covers 73.79%, 86.58%, 93.13% and 99.53% at 60, 90, 120 and 240 updates per second. The Web Client covers 73.79% at every tested rate.](../assets/zoom-rates.svg)

At 60 Hz the camera takes six steps in 100 ms. At 240 Hz it takes 24. If every step covers the same fraction of the remaining distance, the faster loop brings the camera much closer to its target.

The [desktop camera](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/client/library/clientGame/src/shared/camera/FreeChaseCamera.cpp#L595-L603) applies the [default 20% zoom step](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/client/library/clientGame/src/shared/core/ConfigClientGame.cpp#L1122) on every update. The [web camera](../../native/source/engine/client/library/clientGame/src/shared/camera/FreeChaseCamera.cpp#L619-L629) splits that step across short frames. At 120 Hz each update closes about 10.56% of the remaining gap, so two updates together close 20%.

<details>
<summary><strong>Camera test conditions</strong></summary>

- The desktop reference is [SWG Source client-tools at ea41440](https://github.com/SWG-Source/client-tools/tree/ea41440e357b7f17531f77ddbf3d87c43703de73). Other client builds can differ.
- [Run the camera test](input-and-camera.md#input-tests) to compare the desktop formula with the [Web Client’s frame rule](../../native/source/engine/shared/library/sharedFoundation/src/shared/FrameRule.h#L39-L62) for a stationary target. Native and Memory64 test binaries printed identical values. The test supplies fixed update rates, so the results tell us how far the camera moves at each rate. Measuring either client’s FPS requires a live session.
- [Frame rules are on by default](../../native/source/engine/shared/library/sharedFoundation/src/shared/Clock.cpp#L165-L169). Frames shorter than 1/66 second split the step. Longer frames take one full step. [Camera collision](input-and-camera.md#camera-collision) can limit the final travel.

</details>

## Toolbar positions by resolution

![A saved-layout test moves the toolbar to the right at 1280 × 900. At 1920 × 1080 the toolbar returns to the lower left and the pet bar to the lower right.](../assets/bar-layouts.svg)

The Web Client can restore the bars’ positions at a familiar resolution while keeping your latest shortcuts. To try it, use the same character, game folder, browser profile and gateway address throughout. [Change the drawing size](../PLAYING.md#4k-resolution) between launches.

1. At **1920 × 1080**, put your toolbar on the left and your pet bar on the right. Log out to save the layout.
2. At **1280 × 900**, move the bars, change a shortcut and log out.
3. Return to **1920 × 1080**. The bars should return to their original positions with **the new shortcut still in place**.

The desktop game [saves four numbers](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/game/client/library/swgClientUserInterface/src/shared/page/SwgCuiToolbar.cpp#L3368-L3378) for the bars’ X and Y positions and [applies those coordinates](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/game/client/library/swgClientUserInterface/src/shared/page/SwgCuiToolbar.cpp#L3468-L3486) at the next launch. The port’s [C++ toolbar](../../native/source/game/client/library/swgClientUserInterface/src/shared/page/SwgCuiToolbar.cpp#L3355-L3366) also keeps the bars within the screen.

At startup, the Web Client [keeps positions by drawing size](../../public/native/boot.mjs#L1093-L1159). It can group saved sizes within 15% on both axes. When the target size matches a saved size exactly, it [copies just those four numbers](../../public/native/boot.mjs#L1082-L1092) into the latest layout. Resizing an open tab does not trigger this step.

The [layout test](../../test/display-fit-layouts.test.js#L99-L106) alternates between these sizes three times. A [separate content check](../../test/display-fit-layouts.test.js#L181-L201) verifies that slots, chat, macros and options survive the changes.

## Startup and file access

| Task | Desktop C++ path | What the Web Client adds |
| --- | --- | --- |
| Find a missing archive | The [file reader](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/shared/library/sharedFile/src/shared/TreeFile_SearchNode.cpp#L607-L616) can stop when it tries to open a missing required file. | The [start page](../../public/client.js#L301-L330) lists [up to five missing names](../../lib/game-files.js#L157-L165) and offers **Check again**. Missing required archives block startup. |
| Try a different server | The [login screen](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/game/client/library/swgClientUserInterface/src/shared/page/SwgCuiLoginScreen.cpp#L268-L284) reads configured addresses and ports. | A [gateway selection](../../lib/native-app.js#L666-L694) changes the copy used for this launch and leaves the installed configuration intact. |
| Try an existing profile | C++ saves [character windows](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/client/library/clientUserInterface/src/shared/core/CuiSettings.cpp#L186-L204) and [machine options](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/shared/library/sharedUtility/src/shared/LocalMachineOptionManager.cpp#L22-L61) to files. | [Preview the import](../../public/native/boot.mjs#L1271-L1295), then save a separate copy in [browser storage](../../native/platform/wasm/userfs/library_swg_userfs.js#L3-L15). |

Patch the [game folder](../PLAYING.md#game-files) for your server first. The folder check covers the archives in your settings, while the game reads individual assets during play. If a layout disappears, check which [saved profile](../PLAYING.md#saved-profiles) the folder, browser and gateway address selected.

## Model loading

On Windows, the [detail selector](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/client/library/clientObject/src/shared/appearance/DetailAppearance.cpp#L480-L492) requests a model and then checks whether it has loaded. [Creating a missing appearance](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/client/library/clientObject/src/shared/appearance/DetailAppearance.cpp#L329-L341) can start work during drawing even though the engine has a background loader. In [one special case](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/client/library/clientObject/src/shared/appearance/DetailAppearanceTemplate.cpp#L248-L265), the engine temporarily disables asynchronous loading to fetch the level-zero template.

With the background loader active, the [Web Client’s detail selector](../../native/source/engine/client/library/clientObject/src/shared/appearance/DetailAppearance.cpp#L282-L292) can queue a missing detail level while it [looks for a loaded alternative](../../native/source/engine/client/library/clientObject/src/shared/appearance/DetailAppearance.cpp#L708-L752). The game [takes the nearest requests first](../../native/source/engine/client/library/clientObject/src/shared/appearance/DetailAppearance.cpp#L265-L278) and checks its [default 4 ms budget](../../native/source/engine/client/library/clientObject/src/shared/appearance/DetailAppearance.cpp#L88-L93) **after** each creation. A single model can exceed that budget. During scene loading, the queue can drain without the time limit.

| Boundary | Desktop | Browser |
| --- | --- | --- |
| Events | The game runs its Windows message loop. | The page can receive input while [a worker runs the game](runtime.md#startup-sequence). The worker still has to yield to show frames. |
| File access | C++ reads installed archives through the operating system. | A [cached range](asset-streaming.md#archive-reads) can satisfy the read in memory. A cache miss can require a request to the local gateway. |
| Presentation | The Direct3D 9 device presents the back buffer. | [WebGL 2](rendering.md#canvas-presentation) draws into a worker canvas. Direct delivery avoids reading back 31.64 MiB for each full 4K frame. |
| Networking | The client sends UDP datagrams. | The [local relay](network-and-audio.md#packet-overhead) receives WebSocket messages and forwards the game payload over UDP. |

## Model queue benchmarks

![With the default C++ libraries, median time per 512-request batch fell from 110.39 to 35.12 µs on Linux x86-64 and from 537.14 to 36.79 µs in Memory64 under Node.js.](../assets/queue-targets.svg)

For a batch of 512 requests, the median time to fill and drain the queue fell from **110.39 to 35.12 µs** on Linux x86-64 and from **537.14 to 36.79 µs** in Memory64 under Node.js. The current queue finished sooner than the earlier list in all 28 measured pairs on each target.

Both implementations come from the **browser port**. The Windows client had no such queue. The [driver](../../native/app/tests/detail_wanted_bench.cpp#L89-L141) feeds both algorithms the same requests and checks that their output order yields matching checksums. Each 512-request timing averages 40 batches. The **0.50 ms** difference per batch in Memory64 excludes model loading and drawing.

<details>
<summary><strong>Small batch overhead</strong></summary>

With **64** requests, the current queue still scans a list. On Linux, the median rose from 2.83 to 3.18 µs. The [65th request](world-streaming.md#queue-indexing-threshold) can trigger an index to detect duplicates and a heap to retrieve the nearest request first. Building those structures takes time.

At **65** requests, the Linux median rose from 2.92 to 3.13 µs in one run and fell from 3.21 to 3.17 µs in a second build. At **512**, the current queue kept its advantage on both targets across both builds.

Compare algorithms **within a target**. The host and Memory64 builds use different standard libraries and runtimes, so the gap between targets cannot predict a game’s frame rate.

</details>

[Check all eight batch sizes and reproduce the run →](world-streaming.md#linux-and-wasm64-timings)

## Benchmark setup

The [uncapped 4K route](4k-performance.md) and [60 FPS sample](measurements.md) cover only the Web Client. To compare the clients, run both on the same machine with the same patched assets, character and view.

1. **Match the picture.** Check the actual render resolution, display refresh rate, frame limit, detail settings and shadows. Keep the scene, camera path and time of day as close as possible.
2. **Match the timing points.** Measure the time between successive starts of presentation. The Web Client [records that interval](../../native/graphics/webgl/draw/PerfBlock.inc#L63-L71) inside the [WebGL presentation code](../../native/graphics/webgl/draw/State.inc#L373-L403). On the desktop, take timestamps at entry to `Direct3d9Namespace::present`. Timing a single call measures only the work and waiting inside it.
3. **Repeat the same actions.** Time a fixed view, the first turn toward a busy street and the same turn again. Repeat in reverse client order. Compare first visits separately from returns and report any routes that failed to match.
4. **Compare slow frames.** If both clients average close to 60 FPS, compare the longest intervals and the count above 33.4 ms over equal durations. Use the same time window and ranking rule for percentiles. The Web Client’s [per-second summaries](measurements.md#recording-format) lack the individual intervals needed to reconstruct a whole-session percentile.

If the pause disappears on the second turn, investigate [first-use work](rendering.md#shader-compilation). If it persists in an unchanged view, check [frame pacing](frame-pacing.md#frame-timing-tests). The queue benchmark alone cannot identify the cause of either pause.

---

[← CPU and memory](cpu-and-memory.md) · [Performance](README.md) · [Runtime →](runtime.md)
