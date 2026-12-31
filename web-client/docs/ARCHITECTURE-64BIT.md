# 64-bit Web Client architecture

The C++ game runs on a WebAssembly worker. In a single client, that worker also draws frames with WebGL 2. In [MULTI](MULTI.md#shared-vram), the page owns the shared graphics context. A local Node.js gateway serves the program, reads game files and relays network traffic.

[Build outputs](#build-outputs) · [Routes](#route-map) · [Profiles](#settings-files-and-profile-isolation) · [Isolation](#security-isolation-contract) · [Commands](#build-and-diagnostic-commands)

## Components

By default, the archive reader requests byte ranges over HTTP. A separate network worker connects to the gateway’s UDP relay over a WebSocket. A slow texture read can delay a draw while incoming game messages continue to queue.

[Thread ownership](performance/multithreading.md#thread-ownership) separates work on the game thread from the archive reader, terrain workers, network worker and audio callback.

![The archive reader uses HTTP ranges. The network worker uses a WebSocket to the UDP relay. The game worker owns WebGL 2 in a single client. In MULTI the host owns it.](assets/classic-runtime.svg)

<details>
<summary><strong>Source files</strong></summary>

| Component | Responsibility | Start here |
| --- | --- | --- |
| Browser page | Starts modules, handles input and manages storage and diagnostics | [boot.mjs](../public/native/boot.mjs) |
| Game worker | Runs the C++ game loop, renders frames and requests assets | [Game.cpp](../native/source/engine/client/library/clientGame/src/shared/core/Game.cpp) |
| HTTP gateway | Manages launches, serves modules and limits file reads | [native-app.js](../lib/native-app.js) |
| File discovery | Reads settings, selects archives and finds loose resources | [player-archives.js](../lib/player-archives.js) |
| Network relay | Checks destinations and forwards UDP datagrams | [udp-relay.js](../lib/udp-relay.js) |

</details>

## Build outputs

Run `npm run build:web` from `web-client/` with the [Linux toolchain](../native/README.md). Keep **`native-app/SwgClient.mjs` and `native-app/SwgClient.wasm` together**. The loader and compiled game must match.

You need game files only at launch. Choose an installation patched for your server. Selecting a server leaves the files untouched.

<details>
<summary><strong>Compilation and linking</strong></summary>

![In web-client/, npm run build:web creates SwgClient.mjs and SwgClient.wasm. The gateway serves both at /native/ with npm run web.](assets/classic-build.svg)

</details>

**Memory64** gives the game 64-bit pointers. The build validates the WebAssembly binary. The gateway checks its memory declaration at launch.

<details>
<summary><strong>Memory64 detection</strong></summary>

For the default loader, the [width detector](../lib/native-width.js) scans up to 128 KiB of `SwgClient.wasm` for a shared 64-bit `env.memory` import with a maximum. It caches the result by file identity.

With `memory64: true`, the browser checks support before creating the module. Without that hint, boot inspects the running module. Archive calls preserve the allocator’s pointer type.

</details>

## Browser client gateway

If `/native/` returns `404`, check how you started the gateway. `npm run web` passes `--native-app native-app`. The shared gateway defaults to `native-app-multi/`. For a custom build directory use `--native-app <dir>` or `SWG_NATIVE_APP`.

[server.js](../server.js) registers the HTTP routes with `createNativeApp()` and the WebSocket relay with `attachUdpRelay()`.

<details>
<summary><strong>Canvas ownership</strong></summary>

On the ordinary gateway with the default `SWG_NATIVE_PRESENT=draw`, Emscripten transfers `#draw` to the worker. Boot omits `mainScriptUrlOrBlob`. [Direct presentation](../native/graphics/webgl/draw/PresentBridge.inc) displays `#draw` above `#canvas`, which retains focus and receives input.

Without JavaScript Promise Integration (JSPI), or with `?present=copy`, the page copies frames onto `#canvas`. A separate harness setting, `SWG_NATIVE_PRESENT=canvas`, passes `#canvas` and `mainScriptUrlOrBlob` to Emscripten. Both modes use `:root` for fullscreen.

</details>

### Shared graphics mode

Build the separate `native-app-multi/` pair with `npm run build:web -- --shared-gpu`. Start its dedicated gateway with `npm run web:multi`. The gateway accepts `--shared-gpu` or `SWG_NATIVE_SHARED_GPU=1` and requires the default `draw` display. The [shared host](NATIVE-MODULES.md#shared-graphics-host) opens a separate game frame for each client. Boot checks the host, the exact child URL and the compiled `_swg_shared_gpu_abi()` result (`1`) before mounting profiles or calling `callMain()`.

The game workers keep separate WebAssembly memories. The host owns the WebGL 2 context and presents each client’s render target on its own canvas. Eligible static buffers and textures can share storage across planets when their layout and bytes match. Each client keeps its settings in memory and signs in separately. The game folder and server selection apply to every client.

[Multiple clients](MULTI.md) covers setup, controls and session limits. [Shared VRAM](performance/shared-vram.md) covers the storage formats, comparison algorithm and copy-on-write rules.

### Route map

The start page sends the folder choice to `/api/game-files`, the server choice to `/api/select-server` and, on the ordinary gateway only, optional sign-in details to `/api/native-sign-in`.

**Poll `/native/status.json` for readiness.** Without a launch ID, `/native/config.json` can replace the active launch. See the [HTTP and WebSocket reference](NATIVE-HTTP-API.md).

<details>
<summary><strong>Routes, handlers and response codes</strong></summary>

All routes use GET unless marked otherwise.

| Route | Source | Contract |
| --- | --- | --- |
| `/native` | `lib/native-app.js` | `308` redirect to `/native/`. |
| `/native/` | `public/native/index.html` | Host page with `#canvas`, initially hidden `#draw` and `#status`. |
| `/native/native.css` | `public/native/native.css` | Stage sizing, input and status layout. |
| `/native/native-<name>.mjs` | `public/native/<name>.mjs` | Built-in `OWN` modules served as `text/javascript`. Five require [shared graphics mode](#shared-graphics-mode). |
| `/native/multi.html` | `public/native/multi.html` | Shared host page on the dedicated gateway. |
| `/native/native-multi.css` | `public/native/multi.css` | Shared host stylesheet on the dedicated gateway. |
| `/native/?sharedGpu=1` | `public/native/index.html` | Exact child URL for the shared host. |
| `/native/<file>` | `--native-app` or `SWG_NATIVE_APP` | Serves eligible top-level regular `.mjs`, `.js` and `.wasm` files found at startup. A change during opening or hashing can return `409` `{ error: 'changed' }`. |
| `/native/config.json` | `lib/native-app.js`, `lib/native-width.js` | Starts or reuses a launch. With `X-SWG-Boot`, checks the existing launch without replacing it. |
| `/native/status.json` | `lib/native-app.js` | Read-only launch state with `archivesConfigured`. Omits `bootId` and `memory64`. |
| `/native/cfg/<name>` | `lib/native-app.js`, `lib/player-archives.js`, `lib/native-historical.js` | Returns one settings file. Accepts one byte range and an optional `X-SWG-Boot`. |
| `/native/archive/manifest` | `lib/native-app.js` | Lists `files` and optional `playerFiles`. A range returns `416`. A stale selection or unusable catalog returns `409`. |
| `/native/archive/<id>` | `lib/native-app.js` | One explicit `Range: bytes=a-b`, up to 512 KiB. Returns `206`, `403`, `404`, `409` or `416`. |
| `/native/resolve?name=<host>` | `lib/native-app.js`, `lib/udp-relay.js` | Returns up to eight permitted IPv4 addresses for one hostname. DNS lookups time out after three seconds. |
| `/native/udp-stats.json` | `lib/native-app.js`, `lib/udp-relay.js` | Reports sessions, packets, bytes, drops and rejected origins. |
| `POST /native/perf` | `lib/native-perf-log.js` | Filters and saves supported JSON measurements when logging is enabled. |
| `/udp` | `lib/udp-relay.js` | Same-origin WebSocket upgrade. Each datagram has a six-byte IPv4 and big-endian port header. |

The built-in routes take precedence over app files. `/native/THIRD-PARTY-NOTICES.txt` and `/native/COPYING.LGPLv2.1` serve notices from the app directory with a repository fallback.

</details>

### Settings files and profile isolation

The browser sends the launch’s `bootId` in `X-SWG-Boot` for settings and manifest requests. A stale ID can return `409`. Archive reads use separate file IDs.

On the ordinary gateway, servers using the **same game folder** can share saves within a browser profile and gateway origin. A server override strips old login addresses and ports from the launch copy, updates `login.cfg` and includes it last in `client.cfg`.

<details>
<summary><strong>Launch fields, configuration policies and sign-in</strong></summary>

A ready `/native/config.json` includes `edition`, `entry`, `present`, `cfgs`, `args`, `profileNamespace`, `udp` and `archives`. A new or matching launch includes `bootId`. Optional fields include `memory64`, `sharedGpu`, `udpAllow`, `selectedServer` and `historicalNotUsed`. Both settings policies load the same compiled client.

**Selected installation (`source`).** `npm run web` sets `followGame: true`. From `client.cfg`, the gateway follows case-insensitive `.cfg` and `.inc` includes in the installation root, up to 32 files of 1 MiB each. In `[SharedFile]`, the last `maxSearchPriority` in include order wins. It defaults to 20. Mounts can name server-specific TRE and TOC files.

**Embedded gateway (`historical`).** With `followGame` omitted, the [settings filter](../lib/native-historical.js) reads `client.cfg`, `login.cfg`, `live.cfg`, `preload.cfg`, `options.cfg` and `user.cfg`. It can generate `historical.cfg` from stock pins and validated display settings in `custom.cfg`. The manifest returns `503` when `indices.json` is absent and the caller supplies no pins.

**Launch identity.** Changing the profile namespace, arguments, detected Memory64 file identity, server or settings hashes changes the next launch ID. The entry script has a separate `ETag`.

**Sign-in.** Launch arguments start with `--` and include `@historical.cfg` only when generated. On the ordinary gateway, boot adds `@start_page_sign_in.cfg` for one-time sign-in and excludes it from saves.

</details>

<details>
<summary><strong>Profile keys</strong></summary>

Profile names combine `swg-v1-source-` or `swg-v1-historical-` with the first 12 hex digits of the resolved folder path’s SHA-256 hash.

Shared clients use [temporary profiles](SECURITY-ISOLATION.md#shared-client-profiles). The ordinary client saves character layouts and options in browser storage. `SWGUSERFS` mounts at `/swg` and skips saved root settings on restore. IDBFS mounts at `/profile-<profileNamespace>` with `/profile` pointing there, or directly at `/profile` without symlink support. See the [launch guide](NATIVE.md) to import profiles or recover layouts.

</details>

### File access in Node.js

For an unexpected texture, check loose resources first. The gateway searches the installation root, then eligible `searchPath` folders in descending priority. **The first match overrides the archive copy.**

<details>
<summary><strong>File discovery, search priority and catalog limits</strong></summary>

The version 1 manifest lists up to 512 archives in `files` and 3,584 loose resources in `playerFiles`. A `searchPath` priority must fall between the highest active archive priority and `maxSearchPriority`, inclusive.

The gateway skips missing optional files and mounts above the priority limit. A missing required TOC member stops startup.

| Module | Runtime | Responsibility |
| --- | --- | --- |
| `lib/player-archives.js` | Node | Follows settings, selects mounts, expands TOC members and indexes loose files. |
| `lib/native-archives.js` | Node | Parses `[SharedFile]`, normalizes paths and checks archive signatures. |
| `lib/native-loose.js` | Node | Parses relative search paths. The only fixed loose root file is `defaultLights.iff` at exactly 24 bytes. |
| `lib/native-cfg-includes.js` | Node | Finds local includes. The embedded stock reader limits discovery to its fixed inputs with `maxDepth: 0`. |
| `lib/native-archive-handles.js` | Node | Reuses open files, checks that paths still point to them and closes unused handles. |

</details>

## Security isolation contract

**Choose a folder you trust.** The gateway follows filesystem links. The [isolation guide](SECURITY-ISOLATION.md) explains which files, requests and destinations the gateway accepts and how to check the browser’s isolation headers.

<details>
<summary><strong>Request origin, archive identity and relay limits</strong></summary>

**Origin.** Native HTTP requires `127.0.0.1` at both ends and `Host: 127.0.0.1:<port>`. A supplied `Origin` must match `http://127.0.0.1:<port>`. The `/native/` page and the enabled `/native/multi.html` host allow [limited navigation exceptions](SECURITY-ISOLATION.md#request-checks) to the `Sec-Fetch-Site` check.

**Files.** Both archive routes require `X-SWG-Archive: range-v1`. The gateway [derives opaque IDs](../lib/native-app.js#L403-L408) from path, size, modification time and a local key. If the key is unavailable, it uses random IDs. The reader checks regular-file identity before and after disk reads. A change can return `409`. Older IDs can still identify unchanged files.

**Relay.** The relay checks each datagram. By default it permits loopback, RFC 1918 IPv4 addresses and `SWG_UDP_ALLOW` entries. Selecting a server switches to its IP and eligible learned or approved game addresses. Clients must mask WebSocket frames. UDP payloads can contain up to 65,507 bytes.

</details>

<details>
<summary><strong>Archive pins and whole-file digests</strong></summary>

The gateway can compare installed files against a private `indices.json` in the build directory. It accepts a regular file with one hard link and at most 512 KiB. Each of the 1–512 entries needs a unique name, a `stock` or `source` role and a size of 36–2,147,483,647 bytes.

In a pinned catalog, `sha256` covers a prefix. The gateway validates the format of the optional whole-file digest `fileSha256` and exposes it as `files[].sha256`. With compatible native exports and browser storage, the browser verifies the complete copy before caching it.

</details>

## Browser modules (`public/native/*.mjs`)

All **18** `.mjs` modules, two stylesheets and the shared host page have reserved routes in [the gateway](../lib/native-app.js) (21 `OWN` entries). The ordinary gateway serves 13 modules and `native.css`. The [shared graphics host](#shared-graphics-mode) adds five modules, its page and its stylesheet.

[Boot preloads the performance module](../public/native/boot.mjs#L2037) for crash summaries, even if the gateway later stops. On the ordinary gateway, opening the [files panel](../public/native/boot.mjs#L1263-L1264) loads both profile helpers.

<details>
<summary><strong>Module paths, routes, byte counts and exports</strong></summary>

The [module reference](NATIVE-MODULES.md) lists exports and tests. Use `globalThis.__swgBootTelemetry` and `globalThis.__swgScreenSnapshot` for diagnostics. Add `?perf=1` to record frame data.

| Source file | Route | Size | Exports | Role & wiring |
| --- | --- | ---: | ---: | --- |
| `public/native/audio-zones.mjs` | `/native/native-audio-zones.mjs` | 13,275 B | 6 | Audio parameters and footstep surfaces. Standalone. |
| `public/native/boot.mjs` | `/native/native-boot.mjs` | 122,801 B | 10 | Host entry, launch, filesystem, relay and diagnostics. |
| `public/native/frustum-hiz-cull.mjs` | `/native/native-frustum-hiz-cull.mjs` | 55,724 B | 39 | Frustum, depth pyramid and sort keys. Standalone. |
| `public/native/haptics.mjs` | `/native/native-haptics.mjs` | 11,167 B | 2 | Gamepad rumble through `Module.SWGHAPTICS`. |
| `public/native/stock.mjs` | `/native/native-stock.mjs` | 19,111 B | 3 | Stock settings and profile filters shared with Node. |
| `public/native/opfs-import.mjs` | `/native/native-opfs-import.mjs` | 24,216 B | 2 | Optional verified archive copies and worker. |
| `public/native/perf.mjs` | `/native/native-perf.mjs` | 22,649 B | 13 | Graphics failure checks, `pictureOptions` and optional frame recording. |
| `public/native/profile-import.mjs` | `/native/native-profile-import.mjs` | 54,629 B | 16 | Profile import for `/native/#files`. |
| `public/native/render-graph-slots.mjs` | `/native/native-render-graph-slots.mjs` | 29,008 B | 12 | Schema 2.0.0 and 16 passes. Standalone. |
| `public/native/render-graph-v3.mjs` | `/native/native-render-graph-v3.mjs` | 91,754 B | 26 | Schema 3.0.0 and 23 passes. Standalone. |
| `public/native/render-graph-v4.mjs` | `/native/native-render-graph-v4.mjs` | 94,503 B | 28 | Schema 4.0.0 and 23 passes. Standalone. |
| `public/native/screenshots.mjs` | `/native/native-screenshots.mjs` | 11,835 B | 5 | Exports screenshots from `/swg/screenshots/`. |
| `public/native/user-files.mjs` | `/native/native-user-files.mjs` | 38,501 B | 21 | Browser saves panel for `/native/#files`. |
| `public/native/multi-host.mjs` | `/native/native-multi-host.mjs` | 22,623 B | 4 | Shared only. Manages client frames, focus and graphics sessions. |
| `public/native/shared-gl.mjs` | `/native/native-shared-gl.mjs` | 24,280 B | 1 | Shared only. Routes WebGL 2 calls, separates render targets and presents each view. |
| `public/native/shared-gl-pool.mjs` | `/native/native-shared-gl-pool.mjs` | 14,252 B | 1 | Shared only. Checks static data for exact matches and tracks references. |
| `public/native/shared-gl-state.mjs` | `/native/native-shared-gl-state.mjs` | 19,771 B | 2 | Shared only. Restores bindings and draw state when clients switch. |
| `public/native/shared-gl-storage.mjs` | `/native/native-shared-gl-storage.mjs` | 14,169 B | 1 | Shared only. Tracks complete buffer and texture uploads for reuse. |

</details>

### Render Graph v4 (`public/native/render-graph-v4.mjs`)

The [C++ WebGL renderer](../native/graphics/webgl/README.md) draws the game. The standalone JavaScript graphs describe the design. Version 4 resolves the `resource-alias` warning in v3. `npm run native:graph` requires zero errors and warnings.

<details>
<summary><strong>Shader inventory, binding limits and estimated GPU memory</strong></summary>

- **Shader inventory** covers 20 modules, 83 files (1,397,738 B) and 237 checks.
- **Bindings** use 16 texture units and 36 uniform blocks (8,016 B) across 24 slots.
- **Memory estimates** for 32 targets and 23 passes total 299.40 MiB at 1080p, 448.06 MiB at 1440p and 872.80 MiB at 4K. Actual GPU use varies by renderer and scene.

</details>

## Native source and overrides (`native/`)

Before editing native code, check whether a platform implementation or patch replaces the base source.

| Layer | Responsibility |
| --- | --- |
| `native/source/` | Client, engine and supporting libraries. |
| **`native/platform/` (`413` files):** | Browser implementations of Win32, Winsock, file access and devices. |
| `native/patches/` | Source overrides for this build. |
| `native/graphics/webgl/` | Renderer and shader translator compiled with `SWG_CLASSIC_ONLY`. |

<details>
<summary><strong>Source selection</strong></summary>

1. [freeze64.sh](../native/freeze64.sh) snapshots platform files, patches, STLport headers and compiler flags. Base sources stay linked to the checkout.
2. [build-all.sh](../native/build-all.sh) builds the libraries and runs the 64-bit format checks. [build-graphics-set.sh](../native/build-graphics-set.sh) builds graphics from the same tree.
3. [build-app.sh](../native/app/build-app.sh) links the program. [build-web.sh](../native/build-web.sh) checks the JavaScript syntax, validates the WebAssembly and confirms shared Memory64 before installing both files.

</details>

### Source comparison rules

Edit both copies of mirrored files together. The [mirror tests](../test/native-audio-mirror-parity.test.js) cover 21 audio and movie files. All 21 currently match byte for byte.

<details>
<summary><strong>Platform replacements</strong></summary>

- `native/replacement/clientAudio/src/<path>` ↔ `native/platform/<path>`
- `native/replacement/clientGraphics/<path>` ↔ `native/platform/engine/client/library/clientGraphics/<path>`

| Parity tier | Count | Files | Rule |
| --- | ---: | --- | --- |
| Functional (`clientAudio/src/shared/`) | 1 | `FirstClientAudio.h` | Byte-identical. |
| Functional (`clientAudio/src/win32/`) | 8 | `Audio.cpp`, `GameAudio.cpp`, `GameAudio.h`, `GameAudioMilesPan.h`, `GameAudioMilesSpeakers.h`, `GameAudioWebAudio.cpp`, `GameAudioWebAudio.h`, `SoundObject3d.cpp` | Byte-identical. |
| Functional (`clientGraphics/src/Bink/`) | 10 | `BinkVideo.cpp`, `BinkVideo.h`, `MovieAudio.h`, `MovieAudioStream.cpp`, `MovieAudioWaveOut.cpp`, `MovieDecoder.cpp`, `MovieDecoder.h`, `MoviePlayer.cpp`, `MovieVideo.cpp`, `MovieVideo.h` | Byte-identical. |
| Functional (`clientGraphics/src/shared/`) | 1 | `VideoList.cpp` | Byte-identical. |
| Comment-allowlisted (`clientAudio/src/win32/`) | 1 | `AudioNextGenFallback.h` | Only comments may differ. Line counts must match. |

</details>

## Build and diagnostic commands

For a slow launch, [choose a check](TOOLS-CLI-REFERENCE.md) based on where the delay occurs.

- [`node tools/bench-classic-start.mjs`](../tools/bench-classic-start.mjs) times folder selection, rechecks and archive validation using generated files.
- `npm run native:bench` measures synthetic HTTP requests and archive reads.
- `--native-coverage <watch.json>` tracks reads for selected archive keys on a matching pinned manifest. The [coverage report](NATIVE.md#local-transfer-tests) summarizes transfers at shutdown.

### `package.json` scripts

<details>
<summary><strong>npm scripts</strong></summary>

| Command | Script | Mode | Purpose |
| --- | --- | --- | --- |
| `npm run build:web` | `node native/build-web.mjs` | Compile | Compile and verify the program pair. |
| `npm run web` | `node server.js --native-app native-app` | Server | Serve the compiled client on loopback. |
| `npm run web:multi` | `node server.js --shared-gpu --native-app native-app-multi` | Server | Serve the shared host at `/native/multi.html`. |
| `npm test` | `node --test --import ./test/real-tmpdir.mjs --test-isolation=process --test-concurrency=6 test/*.test.js` | Synthetic tests | Run repository tests. |
| `npm run pins` | `node tools/generate-native-pins.mjs` | Writes sidecars | Generate or validate archive pins. |
| `npm run native:diag` | `node tools/native-diag.mjs` | Read-only loopback | Read status and UDP counters. |
| `npm run native:bench` | `node tools/native-bench.mjs` | Synthetic loopback | Measure local HTTP and archive reads. |
| `npm run native:modules` | `node tools/native-modules-check.mjs --strict` | Read-only | Audit all `18` `public/native/*.mjs` modules and `validateGraphV3()` / `validateGraphV4()`. |
| `npm run native:graph` | `node tools/native-render-graph-summary.mjs --check` | Read-only | Check the v4 registry. |
| `npm run native:summary` | `node tools/native-repo-summary.mjs --check` | Read-only | Count files and check routes, links and mirrors. |

</details>

## Contributor checklist

1. Keep generated modules, game data, credentials and local settings out of commits.
2. Register new browser modules in `OWN` and update route tests and both module tables. Run `npm run native:modules`.
3. Change both copies of mirrored sources together and run `node --test test/native-audio-mirror-parity.test.js`.
4. Run `npm test`. After native changes, rebuild with `npm run build:web` and check generated callbacks with `npm run native:modules -- --glue native-app/SwgClient.mjs`. See the [testing guide](TESTING-AND-BENCH.md) for runtime checks.

---

[← Design choices](design-decisions/README.md) · [Contents](README.md) · [Browser modules →](NATIVE-MODULES.md)
