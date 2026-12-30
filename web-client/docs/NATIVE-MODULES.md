# Browser modules

The ordinary gateway serves 13 browser modules. The [shared graphics host](#shared-graphics-host) adds five more. Three load on every normal launch. [`boot.mjs`](../public/native/boot.mjs#L1962) starts the C++ client, `perf.mjs` supplies diagnostics and `haptics.mjs` handles gamepad vibration.

If startup stalls, trace the requests in the browser’s Network panel. For installation and sign-in, see [running the Web Client](NATIVE.md).

![The standard gateway serves 13 modules. Three load at startup, four depend on storage or settings and six stay outside normal startup. MULTI adds five modules for shared graphics.](assets/module-imports.svg)

## Module index

| What are you checking? | Where to look |
| --- | --- |
| Startup stops before the first frame | [Launch sequence, gamepad and screenshots](#startup-and-device-access) |
| The picture freezes or motion stutters | [Frame counters and timing](#frame-diagnostics) |
| A layout, chat file or screenshot is missing | [Profile import and file browser](#profile-access) |
| The browser keeps reading an archive from disk | [Browser cache requirements](#browser-archive-cache) |
| The client ignores a patch | [Settings and archive selection](#settings-filter) |
| A footstep mapping or visibility test fails | [Standalone helpers](#audio-zones-and-visibility) |
| A slot conflict or a memory estimate | [Graphics registries](#render-graph-validation) |
| A second client cannot open or shows the wrong frame | [Shared graphics host](#shared-graphics-host) |
| You added or changed a module | [Checks to run](#module-tests) |

<details>
<summary>Source files and gateway URLs</summary>

[The game page](../public/native/index.html) at `/native/` requests `/native/native-boot.mjs` and `/native/native.css`. The [gateway route map](../lib/native-app.js#L52-L74) reserves 21 routes, including seven for the shared graphics host. Files with the same names in the build directory cannot override them.

| Ordinary client source file | Gateway route |
| --- | --- |
| `public/native/boot.mjs` | `/native/native-boot.mjs` |
| `public/native/haptics.mjs` | `/native/native-haptics.mjs` |
| `public/native/screenshots.mjs` | `/native/native-screenshots.mjs` |
| `public/native/perf.mjs` | `/native/native-perf.mjs` |
| `public/native/profile-import.mjs` | `/native/native-profile-import.mjs` |
| `public/native/user-files.mjs` | `/native/native-user-files.mjs` |
| `public/native/opfs-import.mjs` | `/native/native-opfs-import.mjs` |
| `public/native/stock.mjs` | `/native/native-stock.mjs` |
| `public/native/audio-zones.mjs` | `/native/native-audio-zones.mjs` |
| `public/native/frustum-hiz-cull.mjs` | `/native/native-frustum-hiz-cull.mjs` |
| `public/native/render-graph-slots.mjs` | `/native/native-render-graph-slots.mjs` |
| `public/native/render-graph-v3.mjs` | `/native/native-render-graph-v3.mjs` |
| `public/native/render-graph-v4.mjs` | `/native/native-render-graph-v4.mjs` |

The gateway serves modules as `text/javascript` and the stylesheet `public/native/native.css` as `text/css`.

</details>

## Startup and device access

### `public/native/boot.mjs` — `/native/native-boot.mjs`

On the ordinary gateway, open the Network panel and reload `/native/`. Starting at `public/native/index.html`, follow the [launch sequence](../public/native/boot.mjs#L1962) to the first failed step.

1. **Confirm the selection.** `/native/config.json` supplies the launch ID (`bootId`), configuration names, server, profile and entry file. If the folder changed during startup, check your selection and reload.
2. **Check the game files.** Inspect `/native/archive/manifest` for missing archives. The loader, usually `SwgClient.mjs`, and `SwgClient.wasm` must come from the [same build](../native/README.md).
3. **Restore the profile.** The page rechecks the selection. With `SWGUSERFS` and a profile namespace, it restores saved files under `/swg`. Startup settings come from your installation. With `IDBFS`, the registry under `/profile` persists in IndexedDB.
4. **Register the catalog.** [Archive binding](../public/native/boot.mjs#L34-L96) registers names, sizes and IDs once. The sealed count must match the number of entries. The game requests the bytes as it needs them.
5. **Hand off to C++.** The page confirms the selection again before calling `callMain()`. If the game opens but cannot reach a galaxy, [trace the relay](NATIVE-HTTP-API.md#websocket-udp-relay-udp).

The game calls `Module.SWG_LOADING_ART` when it accepts a scene, opens or closes a loading page, or updates preload progress. Each client keeps its own [destination and artwork](../public/splash.js). The page hides the artwork during cutscenes and modal dialogs. A preload value of 100% can still leave the [camera checks](performance/world-streaming.md#initial-scene-load) outstanding.

<details>
<summary>Catalog errors and file counts</summary>

If you see `cannot seal archive catalog`, count all entries in `files` and any in `playerFiles` in the [HTTP API](NATIVE-HTTP-API.md) manifest. The sealed count must equal that total. A successful launch reports it as `archiveCount`.

| Field | Accepted input |
| --- | --- |
| Archives | 1–512 distinct `.tre` or `.toc` files, 36–2,147,483,647 bytes each |
| Priority | Integer from 0 to 99 for a direct mount, otherwise `null` |
| Loose files | 1–3,584 when present, 1–2,147,483,647 bytes each |
| Loose file name | Fewer than 260 characters |
| Root lighting file | Only `defaultLights.iff`, exactly 24 bytes |
| File ID | 32 lowercase hex digits, unique across both lists |
| Profile for the selected installation | `swg-v1-source-` followed by 12 lowercase hex digits |

</details>

<details>
<summary>Tests and exports for boot.mjs</summary>

- **Tests:** [launch and archive binding](../test/native-full-boot-smoke.test.js) · [loading screens](../test/native-loading-art.test.js) · [selection changes](../test/native-boot-race.test.js) · [profile storage](../test/native-profile-lifecycle.test.js) · [display counters](../test/native-screen-stats.test.js)

- **Exports (10):**
  - Functions and objects · `attachUserProfile`, `bindArchives`, `boot`, `checkLaunch`,
    `createBootTelemetry`, `displayOptions`, `hasArchiveExports`, `launchText`, `sameLaunch`,
    `screenSnapshot`
- **Source size** · 121,715 bytes

</details>

### `public/native/haptics.mjs` — `/native/native-haptics.mjs`

The page attaches the [controller](../public/native/haptics.mjs) to `Module.SWGHAPTICS` before `callMain()`. If a gamepad responds without vibrating, call `isSupported(index)` to check that pad for `dual-rumble`. Use `isSupported()` to check all connected pads. Play continues without vibration.

Call `rumble(index, weakMagnitude, strongMagnitude, durationMs)` or pass an options object. Valid indices run from 0 to 63. The controller limits motor strength to 0–1 and duration to 0–5,000 ms.

<details>
<summary>Tests and exports for haptics.mjs</summary>

- **Tests:** [controller](../test/native-haptics.test.js) · [game bridge](../test/native-haptics-bridge.test.js)

- **Exports (2):** `MAX_HAPTIC_DURATION_MS`, `createHapticsController`
- **Source size** · 11,167 bytes

</details>

### `public/native/screenshots.mjs` — `/native/native-screenshots.mjs`

If the browser blocks a download, check [saved files](#profile-access) before taking another screenshot. The [exporter](../public/native/screenshots.mjs) requires persistent storage and waits for `SWGUSERFS` to finish writing an image directly under `/swg/screenshots/`.

A path such as `screenshots/shot01.tga` is valid. The exporter accepts `.tga`, `.bmp`, `.jpg` and `.jpeg` files up to 64 MiB each by default. The page revokes temporary download URLs after 60 seconds.

<details>
<summary>Tests and exports for screenshots.mjs</summary>

- **Tests:** [export](../test/native-screenshots.test.js) · [limits](../test/native-screenshots-edge.test.js)

- **Exports (5):** `SCREENSHOT_MIME_TYPES`, `createScreenshotExporter`, `isScreenshotPath`, `sanitizeDownloadName`, `screenshotMimeType`
- **Source size** · 11,835 bytes

</details>

## Frame diagnostics

### `public/native/perf.mjs` — `/native/native-perf.mjs`

**Recording is off by default.** You can still inspect startup and display counters. The page [preloads the recorder](../public/native/boot.mjs#L2037) so it can summarize a graphics failure even if the gateway stops.

**If startup is slow**, inspect `globalThis.__swgBootTelemetry` in the browser console. It reports file counts, profile mode and [seven timers](../public/native/boot.mjs#L671-L679) under `stages`.

| Where time went | Fields in `stages` |
| --- | --- |
| Checking the selection and catalog | `configMs`, `manifestMs` |
| Loading and initializing the program | `wasmImportMs`, `moduleInitMs` |
| Reading settings and restoring the profile | `cfgsMs`, `profileMs` |
| Registering game files | `archiveBindMs` |

**If the picture freezes**, call `globalThis.__swgScreenSnapshot?.()` twice, a few seconds apart. Compare samples with the same `id`. A rising `shown` count means presentation continues. A rising `failed` count indicates a presentation error.

The page connects the reader in `draw` mode. If the reader is missing or returns `null`, these counters cannot tell you whether frames are arriving.

**If motion is uneven**, open `/native/?perf=1` to [start recording](../public/native/boot.mjs#L1675-L1683). Check `src` before comparing results. The `engine` source measures game frames and `page` measures browser animation callbacks. Neither measures GPU time.

On loopback, the [recorder](../public/native/perf.mjs) posts batches to `/native/perf`. The gateway saves them in `runtime/perf/` by default.

Open **Frame stats** and choose **Download records** to save up to 3,600 recent one-second samples. On other hosts a separate buffer holds up to 20,000 records, including events. See the [performance guide](performance/README.md) for comparison methods.

<details>
<summary>Frame statistics and engine counters</summary>

The recorder normally samples once a second. For each interval, `frameStats` reports the median, 99th percentile and longest frame in milliseconds. A single pause can raise the maximum while leaving the median steady. The counters `over33` and `over100` count frames strictly above 33.4 ms and 100 ms respectively.

The [version 1 engine block](../public/native/perf.mjs#L24-L53) contains a 48-byte header and three circular arrays for frame, game and presentation times. Capacity must be a power of two from 64 through 65,536. Presentation time can include the wait for refresh. The optional parts block adds per-task timings and counters.

</details>

<details>
<summary>Tests and exports for perf.mjs</summary>

- **Tests:** [frame recorder](../test/perf-rec-frame-recorder.test.js) · [startup timing](../test/native-boot-telemetry.test.js)

- **Exports (13):**
  - Functions and objects · `browserVersion`, `createFrameRecorder`, `frameStats`,
    `graphicsOff`, `localSink`, `mountSummary`, `perfBlock`, `perfParts`, `pictureOptions`,
    `rendererString`, `summaryText`
  - Constants and tables · `PERF_BLOCK`, `PERF_PARTS`
- **Source size** · 22,649 bytes

</details>

## Profile access

If **Settings could not be saved. Choose again to retry.** appears, keep the tab open and repeat the action. The ordinary client waits up to eight seconds for pending saves before offering a retry.

### `public/native/profile-import.mjs` — `/native/native-profile-import.mjs`

Open `/native/#files` to pause startup and review a profile folder before importing it into this browser.

1. Choose **Import profile folder**. The [importer](../public/native/profile-import.mjs) reads the folder and prepares a plan. It leaves the original files untouched.
2. Review the total size and the counts of accepted, skipped and rejected files. Choose **Import selected folder** to copy the accepted files into this browser profile.
3. When the import finishes, choose **Continue to game**.

If a layout is missing after import, compare the timestamps. The default `skip-newer` policy keeps the browser copy unless both timestamps are known and the incoming file is newer.

<details>
<summary>Profile file types and size limits</summary>

Under `profiles/`, the importer accepts layouts (`.uis`), chat windows (`.cht`) and other [supported files](../public/native/profile-import.mjs#L19-L52). It also accepts selected mail formats. At the root it accepts only `local_machine_options.iff` and `local_machine_options.iff.bak`.

| Limit | Default |
| --- | ---: |
| File count | 2,048 |
| Single file | 16 MiB |
| Total | 128 MiB |
| Path length | 512 characters |
| Path depth | 12 components |

</details>

<details>
<summary>Tests and exports for profile-import.mjs</summary>

- **Tests:** [import decisions](../test/w7-files-07-profile-import.test.js) · [file limits](../test/w8-fuzz-files-07-19.test.js)

- **Exports (16):**
  - Functions and objects · `applyProfileImport`, `copyToOwnedArrayBuffer`, `normalizeProfilePath`,
    `planProfileImport`
  - Constants and tables · `ALLOWED_MAIL_EXTENSIONS`, `ALLOWED_PROFILE_EXTENSIONS`,
    `ALLOWED_ROOT_FILES`, `CONFLICT_POLICIES`, `DEFAULT_CONFLICT_POLICY`, `DEFAULT_MAX_DEPTH`,
    `DEFAULT_MAX_FILES`, `DEFAULT_MAX_FILE_BYTES`, `DEFAULT_MAX_PATH_LENGTH`, `DEFAULT_MAX_TOTAL_BYTES`,
    `DEFAULT_MOUNT_POINT`, `FORBIDDEN_FILENAMES`
- **Source size** · 54,629 bytes

</details>

### `public/native/user-files.mjs` — `/native/native-user-files.mjs`

At `/native/#files`, use the [file browser](../public/native/user-files.mjs) to inspect files under `/swg`. It groups chat logs, crash logs, mail, notes, exports, screenshots and other files.

The file browser hides the temporary sign-in file `start_page_sign_in.cfg`, including copies left by older builds. If a preview ends early, download the file. By default, text previews stop at 64 KiB or 32,768 characters, whichever comes first. Downloads have a default limit of 64 MiB per file.

If the list is empty, check the installation path, browser profile, gateway address and port. When persistent user storage is unavailable, [the panel](../public/native/boot.mjs#L1233-L1251) disables browsing and import.

<details>
<summary>Tests and exports for user-files.mjs</summary>

- **Tests:** [file view](../test/w7-files-19-user-files.test.js) · [path handling](../test/w8-fuzz-files-07-19.test.js)

- **Exports (21):**
  - Functions and objects · `categorizeUserFile`, `createUserFilesView`, `downloadUserFile`,
    `downloadUserFileBytes`, `groupUserFiles`, `isSafeUserFilePath`, `listUserFiles`,
    `mimeTypeForUserFile`, `normalizeUserFilePath`, `previewUserFile`, `readUserFilePreview`,
    `sanitizeDownloadName`, `toAbsoluteUserFilePath`, `toSafeBytes`
  - Constants and tables · `DEFAULT_DOWNLOAD_MAX_BYTES`, `DEFAULT_PREVIEW_MAX_BYTES`,
    `DEFAULT_PREVIEW_MAX_CHARS`, `DEFAULT_REVOKE_DELAY_MS`, `USER_FILES_MOUNT`, `USER_FILE_CATEGORIES`,
    `USER_FILE_CATEGORY_LABELS`
- **Source size** · 38,501 bytes

</details>

## Browser archive cache

### `public/native/opfs-import.mjs` — `/native/native-opfs-import.mjs`

**The Web Client normally reads archive ranges from your installation, even with `?opfs=1`.** The [cache](../public/native/opfs-import.mjs) verifies copies against [whole-file digests](ARCHITECTURE-64BIT.md#security-isolation-contract). The live folder manifest omits those digests.

To check whether an archive qualifies, look for its `sha256` field in `/native/archive/manifest`. For entries with a digest, [startup](../public/native/boot.mjs#L2422-L2432) also checks for the browser’s origin-private file system (OPFS) and the compiled reader exports.

| Game page | Behavior |
| --- | --- |
| `/native/?opfs=1` | Use existing verified copies. |
| `/native/?opfs=import` | Ask permission to copy eligible files and resume partial copies. |
| `/native/?opfs=fit` | Ask permission, skip locked files and files over quota, then try the next file. |

The worker copies up to 512 KiB at a time. It verifies each file before making it available under `swg-archives/`. A digest mismatch stops the import. If you cancel or the browser evicts a copy, the client can still read the installation.

**Back up your profile before clearing site data.** The browser can remove saved layouts and chat files along with cached archives.

<details>
<summary>Tests and exports for opfs-import.mjs</summary>

- **Tests:** [archive setup](../test/native-pins-to-boot-e2e.test.js) · [worker locking](../test/w9-opfs-worker-locks.test.js)

- **Exports (2):** `attachArchiveCache`, `importArchives`
- **Source size** · 24,216 bytes

</details>

## Settings filter

### `public/native/stock.mjs` — `/native/native-stock.mjs`

If a patch is missing, check the archive mounts in `client.cfg` and its includes. The [gateway](../server.js#L1030) follows the selected installation’s settings. [Archive discovery](../lib/player-archives.js) uses the last `maxSearchPriority` under `[SharedFile]` in include order and skips mounts above it. The default is 20.

When a caller requests restricted settings, the [settings filter](../public/native/stock.mjs) runs `mapStockRestore`. It removes unsafe paths and archive search directives from recognized startup files and returns other files unchanged.

<details>
<summary>Tests and exports for stock.mjs</summary>

- **Tests:** [settings policy](../test/native-stock-mjs-contract.test.js) · [configuration parsing](../test/f5-528-native-stock-and-visual-tools.test.js)

- **Exports (3):** `filterStockConfig`, `mapStockRestore`, `stockLines`
- **Source size** · 19,111 bytes

</details>

## Audio zones and visibility

The gateway serves both helpers for independent tests. Neither runs at startup.

### `public/native/audio-zones.mjs` — `/native/native-audio-zones.mjs`

Pass the surface map to `createFootstepResolver` in the [audio helper](../public/native/audio-zones.mjs). Call `resolveTexture` with a texture name to see the `surface` and matching rule (`matchedBy`). Use `sampleFootstep` to check the sound for that surface.

The helper can also convert reverb presets to Web Audio parameters without opening an audio device. The defaults are 0.32 for preset gain, 1.0 for the wet signal cap and 0.8 for footstep headroom.

<details>
<summary>Tests and exports for audio-zones.mjs</summary>

- **Tests:** [audio mapping](../test/native-audio-zones.test.js) · [route](../test/native-audio-zones-route.test.js)

- **Exports (6):** `DEFAULT_PRESET_GAIN`, `DEFAULT_WET_BUS_CAP`, `FOOTSTEP_BUS_HEADROOM`, `createFootstepResolver`, `mapEfxToWebAudio`, `normalizeTextureBasename`
- **Source size** · 13,275 bytes

</details>

### `public/native/frustum-hiz-cull.mjs` — `/native/native-frustum-hiz-cull.mjs`

To reproduce a failed visibility test, use a column-major matrix and normalized device depth from −1 to 1. The [visibility helper](../public/native/frustum-hiz-cull.mjs) checks points, spheres and boxes against six viewing planes. It uses a depth pyramid for occlusion tests and unsigned 64-bit `BigInt` keys with a 24-bit depth field for sorting.

If an object disappears during play, start with the [C++ visibility code](../native/platform/sdk-replacements/visibility/src/SwgVisibility.cpp). The JavaScript tests cover the standalone calculations.

<details>
<summary>Tests and exports for frustum-hiz-cull.mjs</summary>

- **Tests:** [geometry and ordering](../test/native-frustum-hiz-cull.test.js) · [route](../test/native-frustum-hiz-route.test.js)

- **Exports (39):**
  - Functions and objects · `HiZPyramid`, `cullSceneBatch`, `decodeSortKey`, `estimateSpherePixelDiameter`,
    `extractFrustumCorners`, `extractFrustumPlanes`, `isTransparentKey`, `makeSortKey`,
    `mat4Create`, `mat4Invert`, `mat4LookAtRH`, `mat4Multiply`, `mat4OrthoGL`, `mat4PerspectiveGL`,
    `packSortKeysBigUint64`, `planeSignedDistance`, `projectAabbToScreenRect`, `quantizeDepth24`,
    `sortDrawBatches`, `testAabbFrustum`, `testAabbHiZ`, `testDistanceCull`, `testPointFrustum`,
    `testSmallObjectCull`, `testSphereFrustum`, `testSphereHiZ`, `transformPoint4`
  - Constants and tables · `BLEND_MODE`, `CULL_INSIDE`, `CULL_INTERSECT`, `CULL_OUTSIDE`,
    `PLANE_BOTTOM`, `PLANE_FAR`, `PLANE_LEFT`, `PLANE_NAMES`, `PLANE_NEAR`, `PLANE_RIGHT`,
    `PLANE_TOP`, `RENDER_PASS`
- **Source size** · 55,724 bytes

</details>

## Render graph validation

Use `npm run native:modules` to check both the v3 and v4 registries. For a detailed v4 report, run `npm run native:graph`. This command fails on any v4 warning or error.

The `1080p`, `1440p` and `4k` tables estimate planned allocations. They leave the [WebGL renderer](../native/graphics/webgl/README.md) unchanged. To measure GPU usage, profile a running client.

### `public/native/render-graph-slots.mjs` — `/native/native-render-graph-slots.mjs`

Run `validatePassBindings` against the [16-pass registry](../public/native/render-graph-slots.mjs) for schema `2.0.0`. Passes can reuse texture units 0–7 independently. Units 8–15 are shared across the graph. Uniform buffers occupy slots 0–18, leaving 19–23 free.

<details>
<summary>Tests and exports for render-graph-slots.mjs</summary>

- **Tests:** [binding rules](../test/native-render-graph-slots.test.js) · [route](../test/native-render-graph-slots-route.test.js)

- **Exports (12):**
  - Functions and objects · `validatePassBindings`
  - Constants and tables · `FREE_UBO_SLOTS`, `HARDWARE_LIMITS`, `MAX_TEXTURE_UNITS`,
    `MAX_UBO_BINDINGS`, `RENDER_GRAPH_PASSES`, `RENDER_GRAPH_SCHEMA_VERSION`, `RESERVED_UBO_RANGE`,
    `TEXTURE_UNITS`, `TEXTURE_UNIT_BY_RESOURCE`, `UBO_BINDINGS`, `UBO_BINDING_BY_NAME`
- **Source size** · 29,008 bytes

</details>

### `public/native/render-graph-v3.mjs` — `/native/native-render-graph-v3.mjs`

Expect one `resource-alias` warning from `validateGraphV3()`. For texture unit 0, `P06_Clouds_NightSky` uses the name `mat_slot_0_or_atmos_sky`. The registry uses `mat_slot_0`.

[Schema `3.0.0`](../public/native/render-graph-v3.mjs) has 23 passes and 36 uniform buffer entries. Slots 0–18 are dedicated, 19 is reserved and 20–23 are shared between stages. Each memory budget covers 29 targets.

<details>
<summary>Tests and exports for render-graph-v3.mjs</summary>

- **Tests:** [graph validity](../test/native-render-graph-v3.test.js) · [route](../test/native-render-graph-v3-route.test.js)

- **Exports (26):**
  - Functions and objects · `getVramBudgetV3`, `validateGraphV3`
  - Constants and tables · `DEDICATED_UBO_SLOTS`, `HARDWARE_LIMITS_V3`, `MAX_TEXTURE_UNITS`,
    `MAX_UBO_BINDINGS`, `MODULE_IDS_V3`, `RENDER_GRAPH_V3`, `RENDER_GRAPH_V3_PASSES`,
    `RENDER_GRAPH_V3_PASS_BY_ID`, `RENDER_GRAPH_V3_SCHEMA_VERSION`, `RENDER_GRAPH_V3_SOURCE_SHA256`,
    `RENDER_GRAPH_V3_SUPERSEDES`, `RENDER_GRAPH_V3_TARGET_API`, `RENDER_GRAPH_V3_WORKER`,
    `RESERVED_IN_PROGRESS_MODULES_V3`, `RESERVED_UBO_SLOTS`, `STAGE_DISJOINT_UBO_SLOTS`,
    `TEXTURE_UNITS_V3`, `TEXTURE_UNIT_V3_BY_RESOURCE`, `UBO_BINDINGS_V3`, `UBO_BINDINGS_V3_BY_SLOT`,
    `UBO_BINDING_V3_BY_NAME`, `VERIFICATION_TOTALS_V3`, `VRAM_BUDGETS_V3`, `VRAM_RESERVED_E5_54_V3`
- **Source size** · 91,754 bytes

</details>

### `public/native/render-graph-v4.mjs` — `/native/native-render-graph-v4.mjs`

In [schema `4.0.0`](../public/native/render-graph-v4.mjs), the cloud pass uses `mat_slot_0`. Expect no warnings or errors from `validateGraphV4()`.

The registry keeps 23 passes and 36 uniform buffer entries. Slots 0–19 are dedicated and 20–23 remain shared. Each memory budget covers 32 targets.

<details>
<summary>Tests and exports for render-graph-v4.mjs</summary>

- **Tests:** [graph validity](../test/native-render-graph-v4.test.js) · [route](../test/native-render-graph-v4-route.test.js)

- **Exports (28):**
  - Functions and objects · `getVramBudgetV4`, `validateGraphV4`
  - Constants and tables · `DEDICATED_UBO_SLOTS`, `DEDICATED_UBO_SLOTS_V2`, `DEDICATED_UBO_SLOTS_V4`,
    `HARDWARE_LIMITS_V4`, `MAX_TEXTURE_UNITS`, `MAX_UBO_BINDINGS`, `MODULE_IDS_V4`,
    `RENDER_GRAPH_V4`, `RENDER_GRAPH_V4_PASSES`, `RENDER_GRAPH_V4_PASS_BY_ID`, `RENDER_GRAPH_V4_SCHEMA_VERSION`,
    `RENDER_GRAPH_V4_SOURCE_SHA256`, `RENDER_GRAPH_V4_SUPERSEDES`, `RENDER_GRAPH_V4_TARGET_API`,
    `RENDER_GRAPH_V4_WORKER`, `RESERVED_IN_PROGRESS_MODULES_V4`, `RESERVED_UBO_SLOTS`,
    `STAGE_DISJOINT_UBO_SLOTS`, `TEXTURE_UNITS_V4`, `TEXTURE_UNIT_V4_BY_RESOURCE`,
    `UBO_BINDINGS_V4`, `UBO_BINDINGS_V4_BY_SLOT`, `UBO_BINDING_V4_BY_NAME`, `VERIFICATION_TOTALS_V4`,
    `VRAM_BUDGETS_V4`, `VRAM_IBL_TIER_NOTES_E5_54_V4`
- **Source size** · 94,503 bytes

</details>

## Shared graphics host

[Build and launch](MULTI.md#build-and-launch) · [Host controls](MULTI.md#client-controls) · [Shared VRAM](performance/shared-vram.md) · [Graphics submission](performance/multithreading.md#graphics-submission)

On the dedicated gateway (`npm run web:multi` or `SWG_NATIVE_SHARED_GPU=1`), choose the game folder and server, then **Open multiple clients**. The host opens at `/native/multi.html`. A `404` on the [seven host assets](NATIVE-HTTP-API.md#built-in-assets-own) is expected on the ordinary gateway. For a graphics mode mismatch, check the [build and gateway pairing](ARCHITECTURE-64BIT.md#shared-graphics-mode).

**Sign in inside each client.** The clients use the same game folder and server. Each keeps its own temporary settings and registry in memory. Closing, reloading or restarting a client discards its changes. Use the ordinary client for persistent profiles.

| Shared graphics source file | Gateway route |
| --- | --- |
| `public/native/multi.html` | `/native/multi.html` |
| `public/native/multi.css` | `/native/native-multi.css` |
| `public/native/multi-host.mjs` | `/native/native-multi-host.mjs` |
| `public/native/shared-gl.mjs` | `/native/native-shared-gl.mjs` |
| `public/native/shared-gl-pool.mjs` | `/native/native-shared-gl-pool.mjs` |
| `public/native/shared-gl-state.mjs` | `/native/native-shared-gl-state.mjs` |
| `public/native/shared-gl-storage.mjs` | `/native/native-shared-gl-storage.mjs` |

### `public/native/multi-host.mjs` — `/native/native-multi-host.mjs`

Choose **Open first client** or **New client** to create a game frame. The host checks the frame and its canvas before granting a graphics session. **Switch clients** shows frame and draw counts. Foreground shows which client the host asks to run. A window can lose focus while the client stays selected. Check the draw count to see whether it drew. The shared byte estimate covers duplicate static data only. A lost WebGL context affects every client attached to it.

<details>
<summary>Tests and exports for multi-host.mjs</summary>

- **Tests:** [host sessions](../test/shared-gpu-host.test.js) · [controls and meter](../test/shared-gpu-ui.test.js) · [host route and child framing](../test/native-own-assets.test.js)

- **Exports (4):** `createSessionPool`, `sampleActivity`, `sharedPayload`, `startHost`
- **Source size** · 22,623 bytes

</details>

### `public/native/shared-gl.mjs` — `/native/native-shared-gl.mjs`

`createSharedGl` owns one WebGL 2 context. Each `attach` call gives the client a distinct set of object names and a private render target. The session exposes `context`, `setPlanet`, `present`, `stats` and `dispose`. A write to shared storage first gives the writer a private copy.

<details>
<summary>Tests and exports for shared-gl.mjs</summary>

- **Tests:** [client separation and writes](../test/shared-gl-isolation.test.js)

- **Exports (1):** `createSharedGl`
- **Source size** · 24,280 bytes

</details>

### `public/native/shared-gl-pool.mjs` — `/native/native-shared-gl-pool.mjs`

`createPool` checks the resource kind, layout, size and exact upload bytes before reusing storage. The renderer uses a common pool for static assets across planets. Each owner releases its reference when finished. The last release frees the resource.

<details>
<summary>Tests and exports for shared-gl-pool.mjs</summary>

- **Tests:** [exact matches and lifetime](../test/shared-gl-pool.test.js)

- **Exports (1):** `createPool`
- **Source size** · 14,252 bytes

</details>

### `public/native/shared-gl-state.mjs` — `/native/native-shared-gl-state.mjs`

`createGlState` tracks the bindings, viewport and draw settings of one client. Switching clients restores that state. Call `invalidateGlState` after untracked changes to the underlying context so the next activation restores all affected slots.

<details>
<summary>Tests and exports for shared-gl-state.mjs</summary>

- **Tests:** [state restoration](../test/shared-gl-state.test.js)

- **Exports (2):** `createGlState`, `invalidateGlState`
- **Source size** · 19,771 bytes

</details>

### `public/native/shared-gl-storage.mjs` — `/native/native-shared-gl-storage.mjs`

`createUploadTracker` records supported static vertex and index buffers and 2D textures. A texture can arrive in slices. Every allocated mip level needs complete, nonoverlapping rows before the tracker calls `onReady`. Incomplete uploads stay private.

<details>
<summary>Tests and exports for shared-gl-storage.mjs</summary>

- **Tests:** [upload coverage and replay](../test/shared-gl-storage.test.js)

- **Exports (1):** `createUploadTracker`
- **Source size** · 14,169 bytes

</details>

## Module tests

Run these checks from `web-client/` with Node.js 24 or newer. The tests use synthetic data and a local gateway.

```sh
npm run native:modules
npm run native:graph
node --test test/native-docs-routes-sync.test.js test/native-own-assets.test.js
```

The [module check](../tools/native-modules-check.mjs) audits routes, imports and exports. The [asset tests](../test/native-own-assets.test.js) compare response bytes, content types and isolation headers. If a module imports locally but fails through the gateway, check its route and content type first.

When adding a module, update the gateway route map, the table and module section on this page, the [API route list](NATIVE-HTTP-API.md#built-in-assets-own) and the [architecture inventory](ARCHITECTURE-64BIT.md).

---

[← Architecture](ARCHITECTURE-64BIT.md) · [Contents](README.md) · [Gateway API →](NATIVE-HTTP-API.md)
