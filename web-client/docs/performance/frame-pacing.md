# Frame pacing

The Web Client’s default **60 FPS** cap allows **16.67 ms** per frame. Time spent waiting for the display or the GPU counts toward that interval. The limiter waits only for the time left.

[Frame budget](#frame-budget) · [Presentation paths](#presentation-paths) · [Hidden tabs](#hidden-tabs) · [Frame timing tests](#frame-timing-tests)

## Frame budget

A 120 Hz display refreshes every 8.33 ms. If one refresh interval has elapsed when the limiter runs, about 8.33 ms remain. If 17 ms have elapsed, the limiter returns immediately.

Raising the cap allows more frequent game updates. A 60 Hz display still refreshes every 16.67 ms, even with a 240 FPS cap.

![With 5 ms already spent, including presentation, the 60 FPS cap leaves about 11.67 ms. A 120 FPS cap leaves 3.33 ms. At 240 FPS the 4.17 ms deadline has already passed and there is no additional wait.](../assets/frame-budget.svg)

<details>
<summary><strong>Remaining frame time</strong></summary>

At `N` FPS the frame interval is `1000 / N` milliseconds. Here the previous wait ended on time and 5 ms have elapsed since the clock sample, including presentation.

| Cap | Budget | Time left after 5 ms |
| --- | ---: | ---: |
| 60 FPS | 16.67 ms | 11.67 ms |
| 120 FPS | 8.33 ms | 3.33 ms |
| 240 FPS | 4.17 ms | 0 ms |

The [Windows client](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/game/client/application/SwgClient/src/win32/ClientMain.cpp#L165-L167) starts at **144 FPS** (6.94 ms per frame) and the [Web Client](../../native/patches/game/client/application/SwgClient/src/win32/ClientMain.cpp#L222-L224) at **60 FPS** (16.67 ms). Both the [desktop configuration reader](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/shared/library/sharedFoundation/src/win32/ConfigSharedFoundation.cpp#L91-L97) and its [browser counterpart](../../native/source/engine/shared/library/sharedFoundation/src/win32/ConfigSharedFoundation.cpp#L96-L101) accept `[SharedFoundation] frameRateLimit`. Set the same cap before comparing the two clients.

</details>

### Budget overruns

The model detail queue checks the clock after each request. If the first model takes 5 ms to create, the queue has already exceeded its 4 ms target by the time it can defer the next request.

Terrain generation and shader linking have separate targets. Both allow an operation in progress to finish before checking the clock.

<details>
<summary>Time limits and exceptions by task</summary>

| Task | When the game can defer work |
| --- | --- |
| [Model detail](../../native/source/engine/client/library/clientObject/src/shared/appearance/DetailAppearance.cpp#L265-L290) | After each request, with a 4 ms target during play. Scene loading can drain the queue. |
| [Ground tiles](../../native/source/engine/client/library/clientTerrain/src/shared/appearance/ClientProceduralTerrainAppearance_LevelOfDetail.cpp#L1424-L1486) | Between groups of sibling tiles, with a 1 ms target. Initial terrain generation and long jumps can bypass this check. |
| [Early shader links](../../native/graphics/webgl/draw/Ahead.inc#L69-L85) | After each step with parallel compilation. The target is 6 ms if the previous frame had fewer than 400 draws, otherwise 1 ms. |
| [Completed reads](../../native/source/engine/shared/library/sharedFile/src/shared/AsynchronousLoader.cpp#L1784-L1827) | The [default configuration](../../native/source/engine/shared/library/sharedFile/src/shared/ConfigSharedFile.cpp#L39-L44) sets no limit on the number of callbacks during ordinary play. An [optional shared budget](../../native/source/engine/client/library/clientGame/src/shared/core/Game.cpp#L1129-L1164) can defer some of them. |

The shared budget is off by default. When enabled, it [estimates the cost of the next task](../../native/source/engine/shared/library/sharedFoundation/src/shared/FrameBudget.h#L85-L123) from earlier work. A single call can still exceed the estimate. The [world streaming guide](world-streaming.md#loader-callbacks) lists the exceptions.

</details>

## Frame sequence

After processing window messages and sampling the clock, the game handles input, network traffic and world updates. It draws and presents the frame before the limiter checks the deadline.

![The game handles messages, samples the clock, updates and draws. Direct presentation yields for refresh and checks a GPU fence. Copy mode sends pixels only if the page is ready. Both paths finish the frame. The limiter waits only for spare time before the next loop.](../assets/frame-loop.svg)

### Simulation time

After a two-second pause the clock records the full interval. By default the simulation advances by at most one second in the next update.

The cockpit camera scales joystick input to keep the turn rate consistent. Compared with a step at 60 FPS, the same deflection produces **half a step at 120 FPS** and **a quarter at 240 FPS**.

<details>
<summary><strong>Clock samples and camera movement</strong></summary>

The [Windows message pump](../../native/source/engine/shared/library/sharedFoundation/src/win32/Os.cpp#L721-L755) updates the clock after draining the message queue. The [browser adapter](../../native/platform/engine/shared/library/sharedFoundation/src/linux/Os.cpp) runs the same code using the Web Client’s Win32 functions. After presentation the [game loop](../../native/source/engine/client/library/clientGame/src/shared/core/Game.cpp#L1122-L1362) handles remaining work, including video playback, and calls `Clock::limitFrameRate()`.

The [engine clock](../../native/source/engine/shared/library/sharedFoundation/src/shared/Clock.cpp#L288-L349) divides the difference between successive `QueryPerformanceCounter` (QPC) samples by the counter frequency. The [browser’s monotonic counter](../../native/platform/engine/shared/library/sharedFoundation/src/linux/Win32Kernel.cpp#L93-L166) reports 10 MHz, so each tick represents 100 ns. Browser timestamps can have coarser resolution.

The clock accumulates real time before it limits the simulation step. The default `minFrameRate=1` allows at most one second per update. If the message pump reports a loss of focus, the game reuses the previous step for that update.

In `[SharedFoundation]`, `frameRules=1` enables [frame scaling](../../native/source/engine/shared/library/sharedFoundation/src/shared/FrameRule.h#L40-L62) by default. For frames shorter than 1/66 second, selected effects such as [cockpit joystick yaw and pitch](../../native/source/engine/client/library/clientGame/src/shared/camera/CockpitCamera.cpp#L638-L655) advance by `60 × elapsed seconds` of a step. Longer frames advance by one step. The rest of the game still receives elapsed seconds.

</details>

### Frame limiter

The limiter measures how late the worker wakes and allows for that delay on subsequent waits. With **5 ms or less** remaining, the worker can trade CPU time for finer timing by checking the clock in a loop.

<details>
<summary><strong>Sleep timing and late wake-ups</strong></summary>

The [Windows limiter](../../native/source/engine/shared/library/sharedFoundation/src/shared/Clock.cpp#L490-L533) checks the counter between whole-millisecond sleeps. The [browser’s Win32 sleep function](../../native/platform/engine/shared/library/sharedFoundation/src/linux/Win32Kernel.cpp#L268-L297) rounds the wake-up time to a timer boundary. The [user interface requests a 10 ms timer period](../../native/source/external/3rd/library/ui/src/win32/UISystemDependancies.cpp#L19), so even a short sleep can miss the deadline.

With `[SharedFoundation] frameWait=1`, the [default browser limiter](../../native/source/engine/shared/library/sharedFoundation/src/shared/FrameWait.h#L31-L136) subtracts elapsed QPC time from the frame interval. It returns immediately if the deadline has passed. Otherwise it reserves the second-largest delay from the last 16 sleeps plus 0.15 ms, discounting a single unusually late wake-up.

If two sleeps in that window run more than 4 ms late, the worker requests a [1 ms page timer](../../native/source/engine/shared/library/sharedFoundation/src/shared/Clock.cpp#L96-L125) and starts sampling again. While the timer runs, the limiter deducts any delay shorter than one frame from the next wait. Set `frameWait=0` to use the older loop.

</details>

<details>
<summary><strong>Frame cap settings</strong></summary>

Set `[SharedFoundation] frameRateLimit=0` to remove the cap. Direct presentation can still wait for the display and the GPU.

By default [uncapped startup](../../native/source/engine/shared/library/sharedFoundation/src/shared/Clock.cpp#L193-L208) skips four 1 ms test sleeps. The fixed QPC frequency keeps late wake-ups from affecting calibration. [Changing the cap](../../native/source/engine/shared/library/sharedFoundation/src/shared/Clock.cpp#L421-L455) clears any delay carried over from the old limit. Removing the cap stops the helper timer. Restoring it lets the limiter learn from subsequent waits.

</details>

## Presentation paths

The single-client build can display the worker’s canvas directly or read back each frame. At 3840 × 2160 each readback transfers **31.64 MiB** before the page rearranges the rows. [MULTI](multithreading.md#graphics-submission) uses a separate path through the host canvas.

### Direct presentation

The worker submits the draw commands and suspends so the browser can display the canvas. A refresh callback schedules the worker to resume in a separate task.

The GPU may still be drawing. By default, the renderer permits **one unfinished frame** when it starts the next one. A longer queue adds delay between moving the mouse and seeing the view turn.

<details>
<summary><strong>Canvas ownership, refresh callbacks and GPU fences</strong></summary>

The Windows [graphics layer](../../native/source/engine/client/library/clientGraphics/src/win32/Graphics.cpp#L1092-L1096) delegates presentation to the graphics API. The Direct3D renderer [disables tearing by default](../../native/source/engine/client/application/Direct3d9/src/win32/ConfigDirect3d9.cpp#L65-L70). The [browser bridge](../../native/platform/wasm/frame/library_swg_frame.js#L1-L23) approximates that behavior by waiting for a refresh.

The [Emscripten build](../../native/app/build-app.sh#L68-L72) enables JavaScript Promise Integration (JSPI), [runs the game on a pthread](../../native/app/build-app.sh#L112-L114) and transfers `#draw` to that worker. The [presentation code](../../native/graphics/webgl/draw/PresentBridge.inc#L48-L88) positions `#draw` above `#canvas`, which retains input and focus.

The [renderer](../../native/graphics/webgl/draw/State.inc#L371-L401) inserts a GPU fence after the draw commands, flushes them and [yields through JSPI](../../native/platform/wasm/frame/FrameYield.cpp#L16-L22). The WebAssembly stack stays suspended in place. The [worker callback](../../native/platform/wasm/frame/library_swg_frame.js#L45-L83) requests the next refresh and schedules C++ to resume once the callback returns.

By default the [fence check](../../native/graphics/webgl/draw/FrameGate.h#L12-L40) waits for the frame immediately preceding the latest submission. The worker yields between checks so the browser can update the fence status. It stops polling after about one second if the GPU never signals completion.

</details>

### Copy presentation

The worker reads pixels into shared memory. The page reverses the row order and paints the image.

Copying skips the direct refresh wait but requires synchronization with the GPU. Only one transfer can be in progress, so the worker skips a transfer if the page is still painting.

<details>
<summary><strong>Fallback conditions and transfer size</strong></summary>

If [JSPI is unavailable](../../native/platform/wasm/frame/swg_frame_pre.js), the worker cannot suspend and the renderer uses [pixel readback](../../native/graphics/webgl/draw/PresentBridge.inc#L203-L255). The same fallback applies if the worker lacks refresh callbacks or the browser cannot display its canvas. At four bytes per RGBA8 pixel, the [page painter](../../native/graphics/webgl/draw/PresentBridge.inc#L127-L164) receives `3840 × 2160 × 4 = 33,177,600` bytes per 4K frame.

If suspension fails, the renderer switches to copying immediately for the rest of the session. The same switch occurs if three consecutive waits end with the canvas visible and **no refresh since startup**. Once a refresh has arrived, later stalls use the watchdog described below.

</details>

### Renderer settings

To compare paths, change only the presentation preference. Keep the limit on unfinished frames fixed.

<details>
<summary><strong>Presentation settings and defaults</strong></summary>

The [renderer](../../native/graphics/webgl/draw/State.inc#L337-L352) reads these keys from `[Direct3d9]`.

| Key | Default | Effect of changing it |
| --- | ---: | --- |
| `directPresent` | `1` | `0` prefers pixel readback |
| `directUnfinishedFrames` | `1` | `0` waits for the latest fence, reducing overlap between CPU and GPU work |
| `quietFrameWait` | `0` | `1` uses [asynchronous atomic waits](../../native/platform/wasm/frame/library_swg_frame.js#L223-L256) where available to reduce timer and message traffic |
| `hiddenPause` | `1` | `0` keeps requesting draws while hidden or unfocused, subject to browser throttling |
| `sharedIdleGpu` | `1` | In MULTI, `0` checks the GPU on every suspended update while keeping `hiddenPause` in effect |

</details>

## Hidden tabs

By default, switching tabs or moving focus to another window suspends ordinary scene draws and presentation. A visible game window can lose focus. Click back into the game to resume. Moving between controls in the same document keeps the game active. To keep drawing in an unfocused window, set `hiddenPause=0` under `[Direct3d9]`.

The [game loop](../../native/source/engine/client/library/clientGame/src/shared/core/Game.cpp#L1298-L1362) still processes input, chat, networking, sound, streaming and UI updates. The first frame, scene loads and loading screens still draw. Browser throttling or freezing a page may delay these updates.

<details>
<summary><strong>Visibility changes and background waits</strong></summary>

The [page handler](../../native/platform/wasm/frame/library_swg_frame.js#L169-L211) registers asynchronously. It signals a shared word on transitions into or out of the background. An embedded MULTI client also observes its own panel’s selection. If the user switches back before a delayed blur notification reaches the worker, the worker keeps waiting for a genuine refresh. A visible page returning from the back-forward cache must also have focus to resume ordinary draws.

During a [background wait](../../native/platform/wasm/frame/library_swg_frame.js#L109-L150), the worker drops its refresh subscription and keeps an interruptible update clock capped at about 60 Hz. Returning to the game wakes that wait. The next foreground wait requests a fresh refresh. The one-second watchdog still covers a stalled display.

[Pending uploads](../../native/graphics/webgl/draw/HiddenPause.inc) still reach the GPU. Direct mode checks fences. Copy mode synchronizes by reading one pixel. In MULTI, a suspended client can skip further checks once its work completes. The client still services updates, waits for outstanding fences and checks again when it submits more work. Set `sharedIdleGpu=0` under `[Direct3d9]` to compare the two behaviors without enabling background draws. The game requests [page and network work](../../native/platform/wasm/frame/FrameYield.cpp#L33-L46) about every 250 ms. A build without the frame bridge or a failed direct suspension falls back to normal drawing.

</details>

## Frame timing tests

Repeat the same camera turn with each presentation path. Check which path ran, since a session requesting direct presentation can fall back to copying.

<details>
<summary><strong>Session comparison</strong></summary>

1. Open `/native/?perf=1&present=direct` and `/native/?perf=1&present=copy` in separate sessions. The URL overrides the preference, subject to browser support. Keep the build, display refresh, cap, resolution, scene and camera path fixed.
2. On loopback the [local recorder](../../lib/native-perf-log.js) writes to `runtime/perf/` by default. Keep [engine samples](../../public/native/perf.mjs#L260-L314) with `src=engine` and `vis=visible`. Read `present` to identify `direct` or `readback`. Discard `src=page` samples, which measure page callbacks, and exclude loading, resizing and tab changes.
3. Repeat each run and compare the median, 99th percentile and maximum frame times. Test hiding and restoring the tab separately. At each cap, confirm that drawing resumes and that input and camera movement remain consistent.

</details>

<details>
<summary><strong>Offline timing tests</strong></summary>

Run these offline checks from the repository root with Node.js 24 or later and a host C++ compiler.

```bash
node --test test/native-clock-frame-wait.test.js test/native-browser-objects.test.js \
  test/native-presentation.test.js test/perf-rec-frame-recorder.test.js
```

The [clock test](../../test/native-clock-frame-wait.test.js) simulates uncapped, 60 FPS and 120 FPS operation. The [worker test](../../test/native-browser-objects.test.js) controls refresh and visibility. The [presentation](../../test/native-presentation.test.js) and [recorder](../../test/perf-rec-frame-recorder.test.js) tests check the counters. Measuring live frame rates requires a browser.

</details>

### Timing counters

A presentation starts at 0 ms and ends at 6 ms. The next starts at 16 ms. The **16 ms frame interval** includes 6 ms of presentation and 10 ms of game work and waiting.

<details>
<summary><strong>Timing boundaries in the recorder</strong></summary>

The [engine counters](../../native/graphics/webgl/draw/PerfBlock.inc#L63-L84) measure a frame from one presentation start to the next. Each record pairs the interval that just ended with the duration of the presentation that just began.

- `presentMs` includes yields and GPU fence checks. In this example it measures the presentation that starts at 16 ms.
- `game` covers the interval between presentations, including limiter waits. Here it runs from 6 ms to 16 ms, a total of 10 ms.
- `clock` compares accumulated game time with real time over about one second. Changes in focus and the limit on long simulation steps can affect the ratio.

</details>

**Read the frame-time percentile directly.** The slowest update and presentation can occur in different frames. Adding their percentiles can describe a delay that never occurred.

---

[← Shared VRAM](shared-vram.md) · [Performance](README.md) · [Network and audio →](network-and-audio.md)
