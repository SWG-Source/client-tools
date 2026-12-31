# Changes by subsystem

[Startup](#startup) · [Files](#file-access) · [World](#world-streaming) · [Graphics](#graphics) · [Controls](#input) · [Sound and network](#audio-and-networking) · [Settings](#profile-storage)

SWG Web Client runs the C++ game on a browser worker. The Windows reference for this comparison is [SWG Source client-tools at ea41440](https://github.com/SWG-Source/client-tools/tree/ea41440e357b7f17531f77ddbf3d87c43703de73).

## Startup

The Windows client defaults to **144 FPS** (6.94 ms per frame) and the Web Client to **60 FPS** (16.67 ms). Before comparing the same scene, set `[SharedFoundation] frameRateLimit` to the same value in both clients.

| Startup | Behavior |
| --- | --- |
| Worker startup | If a worker fails to start, the page retries once after a second. If startup stops progressing for 20 seconds, it can start a second worker and keep the first one to respond. |
| Worker count | The standard build prepares 23 workers. On a system reporting eight processors, three workers can build terrain and two can unpack files. |
| Memory | The heap starts at 256 MiB and can grow to 16 GiB. The allocator can prepare up to 64 MiB in advance and avoid clearing fresh pages twice. |
| Graphics arguments | WebAssembly keeps 64-bit pointers. The Web Client passes selected addresses to JavaScript as numbers only when the conversion is exact. |

<details>
<summary>Worker limits and source code</summary>

The worker pool can grow beyond its initial 23 workers. With eight processors, the client allocates no extra helpers beyond the terrain and unpacking workers. Startup retries apply to workers that have yet to report in. Assigned jobs stay with their original worker.

- **Frame caps** · [Windows default](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/game/client/application/SwgClient/src/win32/ClientMain.cpp#L165-L167) · [Windows override](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/shared/library/sharedFoundation/src/win32/ConfigSharedFoundation.cpp#L91-L97) · [Web Client default](../../native/patches/game/client/application/SwgClient/src/win32/ClientMain.cpp#L222-L224) · [Web Client override](../../native/source/engine/shared/library/sharedFoundation/src/win32/ConfigSharedFoundation.cpp#L96-L101)
- **Worker startup** · [Retry delays](../../public/native/boot.mjs#L1815-L1821) · [First response](../../public/native/boot.mjs#L1841-L1867) · [Stall detection](../../public/native/boot.mjs#L1897-L1903) · [Worker pool](../../native/app/build-app.sh#L109-L112) · [Memory ceiling](../../native/app/build-app.sh#L19-L27) · [Processor counts](../../native/source/engine/shared/library/sharedFoundation/src/shared/ThreadBudget.h#L26-L41) · [Default helper limit](../../native/patches/game/client/application/SwgClient/src/win32/ClientMain.cpp#L138-L151)
- **Heap allocation** · [`trustFreshPages` and `touchPagesAhead`](../../native/source/engine/shared/library/sharedFoundation/src/win32/ConfigSharedFoundation.cpp#L126-L131) · [Heap growth](../../native/platform/engine/shared/library/sharedFoundation/src/linux/Win32Kernel.cpp#L3120-L3139) · [Page preparation](../../native/platform/engine/shared/library/sharedFoundation/src/linux/Win32Kernel.cpp#L3143-L3183) · [Clearing an allocation](../../native/platform/engine/shared/library/sharedFoundation/src/linux/Win32Kernel.cpp#L3240-L3261)
- **Calls into JavaScript** · [`plainGlueNumbers` and `pageMessagesNoWait`](../../native/patches/game/client/application/SwgClient/src/win32/ClientMain.cpp#L138-L144) · [Graphics arguments](../../native/platform/wasm/glue/SwgGlueNumbers.cpp#L47-L88) · [Asynchronous window titles](../../native/source/engine/shared/library/sharedFoundation/src/linux/Win32User.cpp#L1362-L1405)

</details>

[Startup and memory](runtime.md) · [Read the startup timings](../../public/native/boot.mjs#L2036-L2044)

## File access

The Web Client records which files the game opens at startup and when you select a character. The next time you log in, it can request those files in advance.

| Archive reads | Behavior |
| --- | --- |
| Character selection | The client can read ahead from lists of files used on previous visits. It processes up to 64 names per update. |
| Nearby files | A single read can span gaps up to 32 KiB within one archive. The combined request can cover up to 512 KiB. |
| Blocking reads | A request the game needs now can pass speculative reads. Readers waiting on the same blocks can share a request. |
| Reader timeout | A request that no worker has claimed can switch readers after 250 ms. A transfer that stalls for 10 seconds can retry once. |
| Cache pressure | The Windows client can delay new reads from a file list when the cache exceeds 8 MiB. The Web Client raises that threshold to 128 MiB. Reads in progress can exceed either threshold. |

<details>
<summary>Read limits and source code</summary>

Each list holds up to 8,192 names. Read ahead has a 48 MiB allowance. Enabling the optional callback budget raises the Web Client’s cache threshold to 256 MiB.

- **Read ahead** · [File count and byte limits](../../native/source/engine/shared/library/sharedFile/src/shared/FetchAhead.cpp#L29-L76) · [List replay](../../native/source/engine/shared/library/sharedFile/src/shared/FetchAhead.cpp#L149-L169) · [Character selection](../../native/source/game/client/library/swgClientUserInterface/src/shared/page/SwgCuiAvatarSelection.cpp#L888-L896) · [Small file limits](../../native/source/engine/shared/library/sharedFile/src/shared/SmallFiles.cpp#L28-L35) · [Request grouping](../../native/source/engine/shared/library/sharedFile/src/shared/SmallFiles.cpp#L482-L505)
- **Blocking reads** · [Read priority](../../native/platform/engine/shared/library/sharedFile/src/linux/OsFile.cpp#L990-L1016) · [Block ownership](../../native/platform/engine/shared/library/sharedFile/src/linux/OsFile.cpp#L1032-L1050) · [Blocked readers](../../native/platform/engine/shared/library/sharedFile/src/linux/OsFile.cpp#L1217-L1242) · [Timeouts](../../native/platform/engine/shared/library/sharedFile/src/linux/OsFile.cpp#L618-L623) · [Retry after a stall](../../native/platform/engine/shared/library/sharedFile/src/linux/OsFile.cpp#L644-L700) · [30-second progress check](../../native/platform/engine/shared/library/sharedFile/src/linux/OsFile.cpp#L744-L777)
- **Cache pressure** · [Windows threshold](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/shared/library/sharedFile/src/shared/AsynchronousLoader.cpp#L113-L119) · [Windows delay](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/shared/library/sharedFile/src/shared/AsynchronousLoader.cpp#L438-L449) · [Web Client threshold](../../native/source/engine/shared/library/sharedFile/src/shared/AsynchronousLoader.cpp#L253-L257) · [Web Client delay](../../native/source/engine/shared/library/sharedFile/src/shared/AsynchronousLoader.cpp#L1531-L1546)

</details>

[Archive reads](asset-streaming.md#archive-reads) · [Recover after restarting the gateway](asset-streaming.md#gateway-restarts)

## World streaming

A single turn can bring a whole street into view. Terrain tiles, models and completed file reads each have their own queue. The time targets below apply to one queue at a time. A single job can run past its target.

| World updates | Behavior |
| --- | --- |
| Travel | The Windows client closes the old ground scene first. The Web Client can show the destination’s loading screen while the old scene is still open. |
| New objects | The Web Client can request a ship’s assets before the game processes the message announcing its arrival. |
| Building interiors | Buildings with the same floor plan can share a cached checksum. The client can request floor files early. Each room keeps its own contents. |
| Terrain | Workers can finish tiles out of order. The game adds them in request order, checking a **1 ms** target between groups. |
| Model detail | While the preferred model loads, the game can draw another level of detail. During play, it checks a **4 ms** target after each deferred creation. |
| Target selection | The client calculates each candidate’s distance once. A single bounding box test can rule out 256 triangles. |
| Completed reads | Both clients normally process callbacks without a count limit. The optional `frameBudget` setting can postpone callbacks independently of terrain and model work. |

<details>
<summary>Queue limits and source code</summary>

`messageReadAhead` requires `prefetchFiles`. Both default to on. Before another fetch, the client checks a 24 MiB threshold.

Initial terrain generation and jumps over 512 m can bypass the insertion target. Each active vegetation manager can prepare one plant type per update. Forcing the highest detail level also enables advance requests. If only the coarsest model is ready after 500 ms, the game can look for an intermediate level.

For mesh buckets with more than 32 faces, the collision test groups up to 16 blocks of 16 faces each.

Both clients set `asynchronousLoaderCallbacksPerFrame=0`. With `frameBudget` enabled, the targets are 4 ms in play, 8 ms during catch-up and 100 ms while loading. Nearby work or a blocked reader can bypass them.

- **Travel** · [Windows scene change](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/client/library/clientGame/src/shared/network/GameNetwork.cpp#L480-L497) · [`loadingScreenFirst`](../../native/source/engine/client/library/clientGame/src/shared/network/GameNetwork.cpp#L694-L715) · [Loading screen timing](../../native/source/game/client/library/swgClientUserInterface/src/shared/core/SwgCuiManager.cpp#L233-L270)
- **New objects** · [Windows queue](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/shared/library/sharedNetwork/src/shared/NetworkHandler.cpp#L252-L263) · [Web Client message observer](../../native/source/engine/shared/library/sharedNetwork/src/shared/NetworkHandler.cpp#L289-L299) · [`messageReadAhead`](../../native/source/engine/client/library/clientGame/src/shared/network/MessageReadAhead.cpp#L110-L123) · [`prefetchFiles`](../../native/source/engine/shared/library/sharedFile/src/shared/TreeFile.cpp#L101-L108) · [24 MiB threshold](../../native/source/engine/client/library/clientGame/src/shared/network/MessageReadAhead.cpp#L374-L423)
- **Buildings** · [Windows layout check](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/client/library/clientGame/src/shared/core/WorldSnapshot.cpp#L149-L158) · [Checksum reuse](../../native/source/engine/client/library/clientGame/src/shared/core/WorldSnapshot.cpp#L172-L196) · [Floor requests](../../native/source/engine/shared/library/sharedObject/src/shared/portal/PortalPropertyTemplate.cpp#L1032-L1041)
- **Terrain** · [Windows tile insertion](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/client/library/clientTerrain/src/shared/appearance/ClientProceduralTerrainAppearance_LevelOfDetail.cpp#L850-L876) · [Insertion timer](../../native/source/engine/client/library/clientTerrain/src/shared/appearance/ClientProceduralTerrainAppearance_LevelOfDetail.cpp#L1424-L1486) · [Plant models](../../native/source/engine/client/library/clientTerrain/src/shared/flora/ClientStaticRadialFloraManager.cpp#L775-L797) · [Plant shaders](../../native/source/engine/client/library/clientTerrain/src/shared/flora/ClientDynamicRadialFloraManager.cpp#L478-L499) · [Long jumps](../../native/source/engine/client/library/clientTerrain/src/shared/appearance/ClientProceduralTerrainAppearance.cpp#L1266-L1278)
- **Models** · [Windows detail selection](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/client/library/clientObject/src/shared/appearance/DetailAppearance.cpp#L329-L346) · [Web Client request queue](../../native/source/engine/client/library/clientObject/src/shared/appearance/DetailAppearance.cpp#L265-L292) · [Advance requests](../../native/source/engine/client/library/clientObject/src/shared/appearance/DetailAppearance.cpp#L294-L351) · [Intermediate detail](../../native/source/engine/client/library/clientObject/src/shared/appearance/DetailAppearance.cpp#L589-L627)
- **Target selection** · [Windows distance sort](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/client/library/clientGame/src/shared/core/ClientWorld.cpp#L1438-L1449) · [Web Client distance reuse](../../native/source/engine/client/library/clientGame/src/shared/core/ClientWorld.cpp#L354-L386) · [Windows terrain test](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/client/library/clientTerrain/src/shared/appearance/ClientProceduralTerrainAppearance_ShaderSet.cpp#L635-L665) · [Web Client tile rejection](../../native/source/engine/client/library/clientTerrain/src/shared/appearance/ClientProceduralTerrainAppearance_ShaderSet.cpp#L774-L792) · [Windows triangle tests](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/client/library/clientGraphics/src/shared/ShaderPrimitiveSetTemplate.cpp#L525-L573) · [Web Client bounding boxes](../../native/source/engine/client/library/clientGraphics/src/shared/ShaderPrimitiveSetTemplate.cpp#L675-L691) · [Group size](../../native/source/engine/client/library/clientGraphics/src/shared/ShaderPrimitiveSetTemplate.cpp#L96-L97)
- **Loader callbacks** · [Windows default](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/shared/library/sharedFile/src/shared/ConfigSharedFile.cpp#L39-L44) · [Web Client default](../../native/source/engine/shared/library/sharedFile/src/shared/ConfigSharedFile.cpp#L39-L44) · [Time targets](../../native/source/engine/client/library/clientGame/src/shared/core/Game.cpp#L1129-L1164) · [Exceptions](../../native/source/engine/shared/library/sharedFile/src/shared/AsynchronousLoader.cpp#L405-L438)

</details>

[World streaming](world-streaming.md) · [Queue benchmarks](desktop-and-web.md#model-queue-benchmarks)

## Graphics

Both clients use the same 119-slot graphics interface. The Windows client loads Direct3D 9. The Web Client supplies a WebGL 2 renderer and reports shader model 2.0 support.

| Rendering | Behavior |
| --- | --- |
| Toolbar icons | The Windows client starts a new batch at each shader change. The Web Client can group the first and third icons if they share a shader and the third can move ahead of the second without covering it. |
| Lighting | Two props under the same lights can reuse the active light list within one drawing phase. |
| Shadow seams | The shadow builder pairs faces that run in opposite directions along a shared edge. This can close a gap where three faces meet in a shadow volume. |
| New materials | With parallel compilation, the time target for linking shaders is **6 ms** after a frame with fewer than 400 draws and **1 ms** otherwise. |
| Multisampling | The Windows client requires fullscreen. In a browser tab, the renderer can use two or four samples per pixel. If allocation fails, it falls back to one. |
| Gamma | The Windows client adjusts the display ramp. The Web Client corrects the frame for display, then restores the original pixels. A screenshot can differ from the image you saw. |
| 4K display | Direct presentation avoids reading back **31.64 MiB** per frame at 3840 × 2160. If the visible canvas gets no initial refresh in three consecutive waits, the Web Client switches to copying. |

<details>
<summary>Graphics settings and source code</summary>

`joinSheets` allows icons to share a batch when their edges touch. A single pixel of overlap can block that change. Even separate draws can share an upload. `closedOutlines` defaults to on. Extra-large parts and self-shadow exclusion have separate switches, both off by default.

When the view matrix matches the camera position, the renderer can subtract the camera offset in double precision to reduce jitter far from the world origin. Separate numbering for each WebGL object type keeps frequently created fences from expanding unrelated tables.

Direct presentation requires a worker that can suspend. By default, it allows one unfinished frame. Hidden tabs and unfocused windows normally [skip scene draws](frame-pacing.md#hidden-tabs). Startup and required loading frames still draw.

With `?perf=1`, the engine keeps 1,024 frame intervals. Where available, the slow-frame buffer holds 64 entries. Each page read can collect up to 63 new entries and counts any others as missed.

- **Graphics interface** · [Windows loader](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/client/library/clientGraphics/src/win32/Graphics.cpp#L220-L241) · [Web Client loader](../../native/source/engine/client/library/clientGraphics/src/win32/Graphics.cpp#L248-L291) · [WebGL functions](../../native/graphics/webgl/draw/Api.inc#L19-L26) · [Shader translation](rendering.md#shader-translation) · [Features that require shader model 3.0](../../native/source/engine/client/library/clientGraphics/src/shared/PostProcessingEffectsManager.cpp#L363-L374)
- **Toolbar** · [Windows shader changes](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/client/library/clientUserInterface/src/shared/core/CuiLayerRenderer.cpp#L170-L183) · [Overlap test](../../native/source/engine/client/library/clientUserInterface/src/shared/core/CuiLayerBatcher.h#L57-L73) · [`joinSheets`](../../native/source/engine/client/library/clientUserInterface/src/shared/core/CuiLayerRenderer.cpp#L221-L230) · [Shared uploads](../../native/source/engine/client/library/clientUserInterface/src/shared/core/CuiLayerRenderer.cpp#L153-L205)
- **Lights and shadows** · [Windows light list](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/client/library/clientGraphics/src/shared/ShaderPrimitiveSorter.cpp#L1130-L1145) · [Light masks](../../native/source/engine/client/library/clientGraphics/src/shared/ShaderPrimitiveSorter.cpp#L1472-L1493) · [Windows edges](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/client/library/clientObject/src/shared/appearance/ShadowVolume.cpp#L1077-L1097) · [Edge direction](../../native/source/engine/client/library/clientObject/src/shared/appearance/ShadowVolume.cpp#L1528-L1545) · [`closedOutlines`](../../native/source/engine/client/library/clientObject/src/shared/appearance/ShadowVolume.cpp#L324-L346)
- **Shaders** · [Parallel linking](../../native/graphics/webgl/draw/Ahead.inc#L24-L43) · [Time and queue limits](../../native/graphics/webgl/draw/Ahead.inc#L69-L85) · [Separate WebGL object tables](../../native/app/number-gl-objects.py#L2-L26)
- **Camera** · [Windows view matrix](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/client/application/Direct3d9/src/win32/Direct3d9.cpp#L3135-L3156) · [Camera-relative coordinates](../../native/graphics/webgl/draw/State.inc#L117-L149)
- **Display** · [Windows gamma and fullscreen rules](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/client/application/Direct3d9/src/win32/Direct3d9.cpp#L2059-L2113) · [Sample counts](../../native/graphics/webgl/draw/Multisample.inc#L15-L25) · [Allocation failure](../../native/graphics/webgl/draw/Multisample.inc#L62-L78) · [Gamma restoration](../../native/graphics/webgl/draw/Gamma.inc#L148-L169) · [Screenshot pixels](../../native/graphics/webgl/draw/Capture.inc#L190-L222)
- **Presentation** · [Windows sleep](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/shared/library/sharedFoundation/src/shared/Clock.cpp#L402-L433) · [Web Client worker wait](../../native/source/engine/shared/library/sharedFoundation/src/shared/Clock.cpp#L90-L125) · [GPU fences](../../native/graphics/webgl/draw/FrameGate.h#L12-L39) · [Copy fallback](../../native/graphics/webgl/draw/PresentBridge.inc#L203-L244) · [Hidden tabs](../../native/graphics/webgl/draw/HiddenPause.inc#L11-L102)
- **Frame recording** · [Interval buffer](../../native/graphics/webgl/draw/PerfBlock.inc#L36-L45) · [Slow frames](../../native/source/engine/shared/library/sharedDebug/src/shared/SwgPerfParts.h#L51-L57) · [Page sampling](../../public/native/perf.mjs#L144-L157)

</details>

[WebGL renderer](rendering.md) · [Frame pacing](frame-pacing.md) · [Frame times](measurements.md#frame-timing-counters)

## Input

| Input | Behavior |
| --- | --- |
| Camera zoom | Two updates at 120 Hz close the same fraction of the remaining gap as one at 60 Hz. |
| Tab switch | When you return to the tab, the game releases mouse capture and cancels a drag without triggering a click. Each held key has its own repeat timer. |
| Chat | The browser passes plain text to the game. With permission already granted, the Web Client can read the clipboard again when you return to the tab. |
| Controller | Equal pressure on both triggers centers the shared axis on a standard gamepad. Optional vibration requires a compatible controller. |
| Screenshots | The game saves the file before asking the browser to download it. If the browser blocks the download, check the screenshots folder in your profile. |

<details>
<summary>Controller settings and source code</summary>

The trigger axis is left pressure minus right pressure. If no controller is present, the game checks once per second. `controllerVibration` defaults to off. Each pulse lasts 150 ms.

- **Zoom** · [Windows easing](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/client/library/clientGame/src/shared/camera/FreeChaseCamera.cpp#L595-L603) · [Web Client easing](../../native/source/engine/client/library/clientGame/src/shared/camera/FreeChaseCamera.cpp#L620-L630) · [Step length](../../native/source/engine/shared/library/sharedFoundation/src/shared/FrameRule.h#L40-L62) · [Zoom curves](desktop-and-web.md#zoom-speed-by-frame-rate)
- **Focus and chat** · [Mouse capture](../../native/source/engine/client/library/clientUserInterface/src/shared/core/CuiIoWin.cpp#L985-L997) · [Drag cancellation](../../native/source/external/3rd/library/ui/src/win32/UIManager.cpp#L2186-L2198) · [Key repeats](../../native/source/engine/client/library/clientUserInterface/src/shared/core/CuiIoWin.cpp#L1088-L1111) · [Plain text paste](../../native/platform/wasm/win32/js/library_swg_win32.js#L851-L856) · [Clipboard permission](../../native/platform/wasm/win32/js/library_swg_win32.js#L258-L272)
- **Controllers** · [Trigger axis](../../native/source/engine/client/library/clientDirectInput/src/linux/library_swg_dinput.js#L231-L243) · [Polling](../../native/source/engine/client/library/clientDirectInput/src/linux/library_swg_dinput.js#L542-L560) · [`controllerVibration`](../../native/source/engine/client/library/clientObject/src/linux/XInputHaptics.cpp#L60-L64) · [Pulse duration](../../native/source/engine/client/library/clientObject/src/linux/XInputHaptics.cpp#L16-L45)
- **Screenshots** · [Browser download](../../public/native/screenshots.mjs#L211-L238) · [Saved files](../../public/native/user-files.mjs#L23-L34)

</details>

[Input order](input-and-camera.md)

## Audio and networking

| Sound and network | Behavior |
| --- | --- |
| Music loops | The Windows client opens a Miles stream. The Web Client indexes MP3 frames to seek close to the loop point. If seeking fails, it decodes from the start. |
| Sound behind walls | Obstruction lowers volume. Occlusion cuts high frequencies. At a sample rate of 44.1 kHz and an occlusion value of 0.95, the cutoff is about 1,323 Hz. |
| Audio stalls | After a 200 ms stall the mixer can advance silently by up to one second per call. A short effect can finish before you hear it. |
| Long file reads | During a file read, the Web Client can service UDP once 250 ms have elapsed since the last regular network update. Repeat calls are at least 50 ms apart. The game handles messages later. |
| Lost connection | After an abnormal WebSocket disconnect, the relay can hold the UDP port for two seconds and buffer up to 4 MiB of replies. A normal close sends any pending disconnect immediately. After reconnecting, the client drops game packets it held for more than a second. |

<details>
<summary>Network limits and source code</summary>

The Web Client skips this extra network service when queued input exceeds 64 MiB or when the engine’s network thread is active. Each dispatch handles at most the messages waiting when it began. The login server can name up to eight destinations, subject to the gateway’s address restrictions.

Enable `[ClientGame] messageCost` to time handlers by message type. The report lists individual calls lasting at least 4 ms and returns zero when timing is disabled.

- **Sound** · [Windows stream](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/client/library/clientAudio/src/win32/Audio.cpp#L595-L610) · [MP3 frame index](../../native/source/engine/client/library/clientAudio/src/win32/GameAudio.cpp#L662-L686) · [Loop seek](../../native/source/engine/client/library/clientAudio/src/win32/GameAudio.cpp#L723-L754) · [Obstruction](../../native/source/engine/client/library/clientAudio/src/win32/GameAudio.cpp#L832-L835) · [Occlusion](../../native/source/engine/client/library/clientAudio/src/win32/GameAudio.cpp#L927-L943) · [Stall detection](../../native/source/engine/client/library/clientAudio/src/win32/GameAudio.cpp#L1927-L1930) · [Discarded output](../../native/source/engine/client/library/clientAudio/src/win32/GameAudio.cpp#L1945-L1970)
- **Network** · [File wait intervals](../../native/source/engine/shared/library/sharedFile/src/shared/FileStreamer.cpp#L50-L57) · [Transport service](../../native/source/engine/shared/library/sharedNetwork/src/shared/NetworkHandler.cpp#L439-L468) · [Windows dispatch](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/shared/library/sharedNetwork/src/shared/NetworkHandler.cpp#L138-L151) · [Web Client dispatch](../../native/source/engine/shared/library/sharedNetwork/src/shared/NetworkHandler.cpp#L167-L184)
- **Relay** · [Disconnect handling](../../lib/udp-relay.js#L1440-L1474) · [Time and byte limits](../../lib/udp-relay.js#L55-L57) · [Full queue](../../lib/udp-relay.js#L720-L726) · [Permitted destinations](../../lib/server-named.js#L28-L48)
- **Message timing** · [`[ClientGame] messageCost`](../../native/source/engine/client/library/clientGame/src/shared/network/MessageCost.cpp#L99-L105) · [Handler timings](../../native/source/engine/client/library/clientGame/src/shared/network/MessageCost.cpp#L116-L152) · [Slow messages](../../native/source/engine/client/library/clientGame/src/shared/network/MessageCost.cpp#L38-L46) · [Report format](../../native/source/engine/client/library/clientGame/src/shared/network/MessageCost.cpp#L168-L191)

</details>

[Networking and audio](network-and-audio.md) · [Local diagnostic requests](../../tools/native-diag.mjs#L10-L20)

## Profile storage

Log out before closing the tab. The browser requests a checkpoint every minute, but the standard build omits the handler that collects unsaved changes. The browser can persist only the files the game has written.

| Settings | Behavior |
| --- | --- |
| Options | **OK** requests a save. **Cancel** reverts edits. When layout autosave is active, it waits just over 10 seconds after a change. |
| Repeated saves | The Windows client writes immediately. The Web Client queues the latest version and writes after a second of quiet or three seconds from the first pending save, whichever comes first. |
| Display size | At startup, the game can restore toolbar and pet bar positions saved for the current display size. Your shortcuts stay the same. Resizing during play skips the restore. |
| Multiple tabs | Each tab can tell the others which paths it saved. Pending local edits take priority, but simultaneous saves can still overwrite one another. |
| Write failures | Failed writes go to the front of the queue. The retry delay doubles from 250 ms to a maximum of 30 seconds. Keep the tab open until the warning clears. |

<details>
<summary>Save order and source code</summary>

A saved option can override a configuration change. The client can omit values that match explicit defaults. The save queue normally writes one eligible file per update. The rename journal holds 256 entries. A directory move or a journal overflow can trigger a full scan.

- **Options** · [Windows save](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/game/client/library/swgClientUserInterface/src/shared/page/SwgCuiOpt.cpp#L217-L232) · [Web Client OK and Cancel](../../native/source/game/client/library/swgClientUserInterface/src/shared/page/SwgCuiOpt.cpp#L204-L236) · [HUD autosave](../../native/source/game/client/library/swgClientUserInterface/src/shared/page/SwgCuiHudFactory.cpp#L66-L82) · [Layout timer](../../native/source/engine/client/library/clientUserInterface/src/shared/core/ConfigClientUserInterface.cpp#L240-L246) · [Autosave check](../../native/source/engine/client/library/clientUserInterface/src/shared/core/CuiSettings.cpp#L935-L950) · [Saved overrides](../../native/source/engine/shared/library/sharedUtility/src/shared/OptionManager.cpp#L369-L450) · [Defaults omitted on save](../../native/source/engine/shared/library/sharedUtility/src/shared/OptionManager.cpp#L572-L578)
- **File writes** · [Windows write](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/client/library/clientUserInterface/src/shared/core/CuiSettings.cpp#L683-L696) · [Web Client queue](../../native/source/engine/client/library/clientUserInterface/src/shared/core/CuiSettings.cpp#L729-L741) · [`saveLater`](../../native/source/engine/shared/library/sharedFile/src/shared/SettingsWriter.cpp#L51-L59) · [Time limits](../../native/source/engine/shared/library/sharedFile/src/shared/SettingsWriter.cpp#L21-L26) · [Files per update](../../native/source/engine/shared/library/sharedFile/src/shared/SettingsWriter.cpp#L177-L200)
- **Profiles** · [Windows toolbar coordinates](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/game/client/library/swgClientUserInterface/src/shared/page/SwgCuiToolbar.cpp#L3368-L3378) · [Web Client layout copies](../../public/native/boot.mjs#L1103-L1167) · [Changes across tabs](../../native/platform/wasm/userfs/library_swg_userfs.js#L647-L710) · [Rename journal](../../native/platform/engine/shared/library/sharedFile/src/linux/OsFile.cpp#L79-L101) · [Full scan](../../native/platform/engine/shared/library/sharedFile/src/linux/OsFile.cpp#L199-L231)
- **Storage errors** · [Retry delays](../../native/platform/wasm/userfs/library_swg_userfs.js#L477-L481) · [Write order](../../native/platform/wasm/userfs/library_swg_userfs.js#L567-L590) · [Storage warnings](../../native/platform/wasm/userfs/library_swg_userfs.js#L632-L645)
- **Checkpoints** · [Page timer](../../native/platform/wasm/win32/js/library_swg_win32.js#L781-L809) · [Standard build](../../native/build-web.sh#L55-L58) · [Linked sources](../../native/app/build-app.sh#L59-L65) · [Missing checkpoint handler](../../native/source/engine/shared/library/sharedFoundation/src/linux/Win32User.cpp#L4746-L4754)

</details>

[Find your profile](asset-streaming.md#browser-storage)

---

[← Desktop comparison](desktop-and-web.md) · [Engine performance](README.md) · [Measure a session →](measurements.md)
