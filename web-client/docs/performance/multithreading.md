# Multithreading

A Web Client instance runs its C++ game loop on a worker. The browser page handles input and window events while other threads read archives, decompress files and generate terrain. The game thread decides when completed work enters the scene.

## Thread ownership

| Execution context | Work |
| --- | --- |
| Browser page | Receives [pointer and keyboard events](input-and-camera.md#input-order), handles focus and services browser APIs. In MULTI it also owns the WebGL 2 context. |
| Game pthread | Runs the simulation, processes messages and loader callbacks, updates the UI and submits draws. In a single client it owns the drawing canvas. |
| Archive reader | Services up to six simultaneous requests. Read-ahead helpers submit work to the reader. |
| Asynchronous loader | Resolves dependencies and unpacks files. Extra unpack threads can work on other files concurrently. |
| Terrain request thread and helpers | Build terrain chunks. The game thread inserts completed chunks into the scene. |
| Network worker | Handles relay traffic when enabled. If [worker creation fails](../../native/platform/wasm/winsock/WasmWinsock.cpp#L987-L994), the page handles the relay. |
| AudioWorklet | Mixes the voices the game selected. Audio callbacks run on the browser’s audio schedule. |

The pthreads in **one game** share that game's WebAssembly memory. [Multiple clients](../MULTI.md) each have a separate memory and worker pool. Their [shared graphics storage](shared-vram.md) lives in the host's WebGL 2 context. Four characters on the same page still run four game loops.

## Worker counts

The [build](../../native/app/build-app.sh#L109-L115) starts a pool of **23 workers per module** by default. A pthread can use an idle worker immediately. Emscripten can create additional workers when the pool is busy. An idle worker uses memory but has no game work to run. The number of workers can exceed the number of CPU cores.

The engine sets its own [worker counts](../../native/source/engine/shared/library/sharedFoundation/src/shared/ThreadBudget.h#L26-L42) from the processor count reported to C++ by `sysconf(_SC_NPROCESSORS_ONLN)`.

![Default worker counts for 1–3, 4–5, 6–7 and 8 or more processors. Extra unpackers number 0, 1, 1 and 2. Terrain workers total 1, 1, 2 and 3, including the request thread.](../assets/thread-budget.svg)

With **eight reported processors**, the loader can unpack one file while two helpers unpack others. Terrain generation has a request thread and two helpers. These counts describe available workers. They can sit idle when the scene needs no new files or ground.

<details>
<summary>Build flags and engine settings</summary>

| Setting | Meaning |
| --- | --- |
| `SWG_THREAD_POOL` | Build-time override for the initial pool size. The build sets `PTHREAD_POOL_SIZE_STRICT=0`. |
| [SharedFile](../../native/source/engine/shared/library/sharedFile/src/shared/AsynchronousLoader.cpp#L1045-L1062) · `asynchronousLoaderUnpackThreads` | Unset selects the table above. Zero leaves decompression to the loader. The [maximum](../../native/source/engine/shared/library/sharedFile/src/shared/AsynchronousLoader.cpp#L217) is four additional unpackers. Disabling `asynchronousLoaderUnpack` disables them too. |
| [ClientTerrain](../../native/source/engine/client/library/clientTerrain/src/shared/appearance/ClientProceduralTerrainAppearance.cpp#L911-L942) · `groundWorkers` | With threaded terrain enabled, zero selects the automatic count. One leaves only the request thread. The upper limit is four threads in total. |
| [SharedThread](../../native/patches/game/client/application/SwgClient/src/win32/ClientMain.cpp#L143-L151) · `helpers` | Defaults to zero. The [separate helper pool](../../native/source/engine/shared/library/sharedThread/src/shared/HelperPool.cpp#L420-L425) stays off even on processors with spare capacity. |

The game and default pthread stacks are 1 MiB each. [Heap growth and stack sizes](runtime.md#memory-and-thread-limits) apply to each instance. The browser also allocates memory for the workers themselves.

</details>

### Multiple games

Each module sizes its own worker pool. Four games with the default build prepare **92 pthread workers** across the page. Those workers can take different jobs during play.

With eight reported processors and the default settings, four games can use **eight extra unpackers** and **twelve terrain threads**. Those jobs use the pools above. Adding them to 92 would count the same workers twice. The browser schedules runnable threads across the available processors.

Two clients can share a [texture](shared-vram.md#asset-overlap) while each does its own file lookup and decompression. A background client can keep the CPU busy even when the [host shows one client drawing](../MULTI.md#activity-counters).

The [20-character measurement](cpu-and-memory.md#worker-threads) found 460 dedicated workers. The browser and gateway used 6.06 logical cores in total at the median.

## Archive reads and callbacks

One [archive reader](../../native/platform/engine/shared/library/sharedFile/src/linux/OsFile.cpp#L612-L626) can service six requests because it handles response events as they arrive. It copies each piece into the waiting caller’s memory. A request slot is independent of the number of threads decompressing files.

[Read-ahead](../../native/platform/engine/shared/library/sharedFile/src/linux/OsFile.cpp#L826-L847) has a queue of 256 jobs and up to four helpers. When [`readPastQueue`](../../native/source/engine/shared/library/sharedFile/src/shared/FileStreamer.cpp#L157-L158) is enabled and [play begins](../../native/platform/engine/shared/library/sharedFile/src/linux/OsFile.cpp#L1199-L1205), at most three helpers can take speculative work. That leaves capacity for a file the game already needs.

In each [game update](../../native/source/engine/client/library/clientGame/src/shared/core/Game.cpp#L1210-L1217), the client requests model detail levels before processing loader callbacks. A burst of completions can therefore cost time on the game thread even after the last read finishes. [Callback budgets](world-streaming.md#loader-callbacks) control how much of that work the game accepts in one frame.

### Terrain insertion

Workers [reserve a position](../../native/source/engine/client/library/clientTerrain/src/shared/appearance/ClientProceduralTerrainAppearance_LevelOfDetail.cpp#L1251-L1367) in the request queue before they start building a tile. Finishing early preserves that position. If tile 2 finishes before tile 1, the game thread must still wait for tile 1.

The [insertion budget](world-streaming.md#terrain-tiles) applies after generation. During play the game checks its 1 ms target between groups of tiles that share a parent. More terrain threads can reduce generation time. They leave the insertion budget unchanged.

## Graphics submission

The regular build [transfers the drawing canvas](../../native/app/build-app.sh#L29-L49) to the game pthread. In MULTI, the browser page owns the context so it can reuse objects across clients. The draw code and shader code share one ordered [command queue per submitting pthread](../../native/graphics/webgl/draw/SharedGlCommands.h#L20-L42).

Each queue holds **512 commands**, with space for **4,096 floats** and **1,024 integers** for uniforms. A shader change must stay behind earlier draws that still use the previous program.

A call that returns a result or borrows an upload buffer [waits for the page](../../native/graphics/webgl/draw/SharedGlCommands.h#L62-L99). The page executes pending commands first, then the requested call. The worker can reuse its buffer when the call returns. The GPU may still be processing the submitted draws.

At [presentation](../../native/graphics/webgl/draw/SharedPresent.inc#L15-L35), the [host](../../public/native/shared-gl.mjs#L467-L486) copies the selected render target to the shared canvas and draws that canvas into the client’s output. The worker can then yield for the next refresh.

## Thread diagnostics

| Observation | Relevant timing or queue |
| --- | --- |
| Input arrives in bursts | [`PeekMessageA`](../../native/platform/engine/shared/library/sharedFoundation/src/linux/Win32User.cpp#L1848-L1863) services pending calls before checking the message queue. Compare [input order](input-and-camera.md#input-order) with [thread waits](runtime.md#thread-waits). |
| A file has arrived but the object is absent | Check the [loader callbacks](world-streaming.md#loader-callbacks) and scene insertion work. More unpack threads cannot drain a queue owned by the game thread. |
| Movement pauses while sound continues | The [audio callback](../../native/platform/engine/client/library/clientAudio/src/win32/GameAudio.cpp#L1359-L1367) can keep mixing during a game-thread wait. Compare [socket queues](network-and-audio.md#socket-queues) and the frame interval. |
| Several clients slow down together | Compare the host’s [activity counters](../MULTI.md#activity-counters) with each game’s [presentation time](frame-pacing.md#timing-counters). All clients submit graphics work to the same page. |

---

[← Runtime](runtime.md) · [Performance](README.md) · [Input and camera →](input-and-camera.md)
