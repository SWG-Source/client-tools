# Game asset streaming

The launcher identifies archives from the game configuration and the file names in each table of contents (TOC). The gateway then checks each selected archive before the game can read it.

In a test folder with **64 TRE archives**, selection read **804 bytes** of the TOC and opened no TREs. The earlier implementation opened TREs 70 times during that step.

[Selection time](#folder-selection-time) · [Archive reads](#archive-reads) · [Memory use](#block-cache) · [Archive diagnostics](#archive-diagnostics)

## Folder selection time

Median selection time fell from **84.046 ms to 0.810 ms** on this fixture. The launcher scanned the directory once and read the configuration and TOC prefix once each. The Web Client opens meshes and textures when the game requests them.

The saving was specific to startup. A separate test found no clear change in the latency of a 4 KiB transfer.

<details>
<summary><strong>Selection timings by stage</strong></summary>

| Stage | Before p50 | After p50 | Before p95 | After p95 |
| --- | ---: | ---: | ---: | ---: |
| First selection | 84.046 ms | 0.810 ms | 128.451 ms | 1.365 ms |
| Explicit recheck | 0.959 ms | 0.632 ms | 1.848 ms | 0.887 ms |
| Catalog admission | 4.928 ms | 3.278 ms | 11.782 ms | 4.194 ms |

The benchmark compared revisions `c6ccd50d` and `802b6326` on Linux x64 with Node.js 26.13.1 at low priority (`nice -n 19`). After one warm-up, it alternated their order over 15 timed rounds, starting with the older revision.

Here p50 is the median. With 15 samples, nearest-rank **p95 is the slowest sample**. System load and the operating system’s file cache affect both figures.

| Main-thread work | Before | After |
| --- | ---: | ---: |
| Selection directory scans | 5 | 1 |
| Selection configuration opens | 3 | 1 |
| Selection TOC opens | 4 | 1 |
| Selection TOC bytes read | 1,630,821 | 804 |
| Selection TRE opens | 70 | 0 |
| Admission TOC opens | 2 | 1 |
| Admission TRE opens | 128 | 64 |

An untimed run before warm-up counted synchronous file operations on the Node.js main thread. These counts exclude worker activity and cannot distinguish physical reads from operating system cache hits.

</details>

### Startup benchmark

Run the [startup benchmark](../../tools/bench-classic-start.mjs) from the repository root with Node.js 24 or newer. It generates a temporary folder and needs no game installation, gateway, browser or Git history.

```sh
node tools/bench-classic-start.mjs
```

<details>
<summary><strong>Benchmark options</strong></summary>

Add `--json` for individual samples. To compare revisions, set `BASELINE` to a trusted checkout with compatible `GameFiles` and `buildCatalog` exports. The benchmark runs its JavaScript.

```sh
node tools/bench-classic-start.mjs --baseline "$BASELINE" --iterations 15 --json
```

Compare the file counts before interpreting the timings. The [regression tests](../../test/bench-classic-start.test.js) check those counts independently of machine speed.

```sh
node --test test/bench-classic-start.test.js test/native-live-admission.test.js test/r2-files-08-stable-archive-ids.test.js
```

The fixture builds a 1,628,409-byte TOC for 64 small TRE archives. Six entries exercise the earlier selection checks. Another 32,768 texture names share one small image per archive, keeping the index large and the texture data small.

Each sample creates a fresh `GameFiles` instance, times `status()` and `status(true)` separately, then closes the instance. A third timer covers `buildCatalog` with a previously discovered archive list and no reference hashes.

The timings exclude loose-file discovery for the full catalog, WebAssembly startup, profile restoration and scene loading.

</details>

## Archive discovery

**Selection** follows `client.cfg` and its local includes. The fixture’s 36-byte TOC header and 64 null-terminated names of 12 bytes each account for all 804 bytes. Direct TRE entries can require index searches. A missing TOC can trigger a search for the startup table in the remaining files.

**Admission** opens each archive once per live catalog build. The browser registers the resulting file IDs with the game, leaving the archives in the selected folder.

![In the generated 64-archive folder, selection reads 804 of 1,628,409 TOC bytes. The 36-byte header is followed by 64 names of 12 bytes each. Selection opens no TRE files. Admission later checks all 64.](../assets/archive-prefix.svg)

<details>
<summary><strong>Catalog initialization</strong></summary>

1. [`GameFiles`](../../lib/game-files.js) remembers a successful native selection. An explicit recheck repeats discovery.
2. [`playerArchives`](../../lib/player-archives.js) resolves the configured search entries and TRE names in each TOC. A full launch also checks for supported loose files.
3. For a live folder, [`buildCatalog`](../../lib/native-app.js) validates and hashes each TRE’s 36-byte header and each complete TOC. It rejects TOCs larger than 16 MiB. Both path and open descriptor must match the recorded device, inode, size, modification time and change time.
4. [Browser startup](../../public/native/boot.mjs) uses `X-SWG-Boot` to associate settings and the manifest with the same launch. It registers archive and loose-file IDs with the WebAssembly client and seals the list before play.

The TRE hash covers only the header. Subsequent disk reads still check file identity, and changing launch settings can require a new catalog.

</details>

## Archive reads

The C++ client resolves a virtual filename to an archive and byte offset. On Windows the file layer opens a handle, positions the file cursor as needed and calls `ReadFile`.

The Web Client retains the archive lookup and decoding code. Its browser file layer can satisfy a read from cached blocks. On a miss, a worker normally requests the missing byte range from the gateway.

![A game or loader read copies cached bytes straight to the caller. On a miss, adjacent blocks form ranges. A browser worker requests a range, the gateway checks the file and reads at the offset, then the worker validates the reply and fills Wasm memory before the copy.](../assets/archive-range.svg)

### Concurrent reads

A C++ caller waits for its bytes. A miss on the game thread can delay the next frame while the page continues to receive input. For long reads, helpers can fetch later ranges during that wait.

<details>
<summary><strong>Reader priorities, concurrency and fallback</strong></summary>

The [Windows file layer](../../native/source/engine/shared/library/sharedFile/src/win32/OsFile.cpp) and [archive lookup](../../native/source/engine/shared/library/sharedFile/src/shared/TreeFile_SearchNode.cpp) define the game’s read semantics. The [browser file layer](../../native/platform/engine/shared/library/sharedFile/src/linux/OsFile.cpp) handles writable files under `/swg` locally and resolves mounted files through the catalog. The [Web Client build](../../native/app/build-app.sh) runs the game on a worker.

- [`FileStreamer`](../../native/source/engine/shared/library/sharedFile/src/shared/FileStreamer.cpp) lets the game thread bypass the ordinary queue with `readAt` in slices of up to 512 KiB. It can run a designated callback while waiting. If the direct read fails, it retries through the queue.
- [`FileStreamerThread`](../../native/source/engine/shared/library/sharedFile/src/shared/FileStreamerThread.cpp) reads up to 128 KiB per step. For reads larger than 512 KiB, `willRead` can queue later ranges in advance. Up to four helpers share 256 job slots. Requests with a waiting reader take precedence over announced and speculative reads.
- With `archiveReader` enabled, a dedicated worker supports up to six concurrent `fetch` requests to the loopback gateway. It requires `Atomics.waitAsync`. A worker can fall back to synchronous `XMLHttpRequest` if the reader is unavailable, all slots are busy or the asynchronous request fails.

The **250 ms** timeout covers only the wait for the reader to claim a request. Once a transfer starts, the reader can abort and retry after 10 seconds without progress.

</details>

### Range validation and handle reuse

The gateway keeps up to **64 reusable file handles** so successive requests can share an open archive. Every disk read still checks the file’s identity.

<details>
<summary><strong>Range headers, response checks and handle reuse</strong></summary>

A [range request](../NATIVE-HTTP-API.md) uses `GET /native/archive/<id>` with `X-SWG-Archive: range-v1`. The endpoints are inclusive, so `Range: bytes=0-65535` requests 64 KiB. Each request can cover up to 512 KiB.

The asynchronous reader accepts a `206` response only if the URL, `Content-Range` and byte count match the request and the response has no content encoding.

The [handle pool](../../lib/native-archive-handles.js) evicts the least recently used idle handle first. If every handle is busy, the gateway can open temporary handles beyond the pool limit.

The gateway checks the path and open descriptor before and after each asynchronous read at the requested offset. These metadata checks run synchronously, so a slow filesystem can delay unrelated requests.

On catalog replacement, the [gateway](../../lib/native-app.js) associates matching paths and file identities with the new catalog before releasing the old one. Unchanged handles stay open. Handles for changed entries close after active reads finish.

</details>

### Gateway restarts

An open tab can resume archive reads after a restart if the gateway retains its local key and the same folder and files remain available. You may still need to reconnect to the game.

**Restart the client after patching the folder.** The tab can retain blocks from the previous archive version even after a catalog rebuild.

<details>
<summary><strong>Stable IDs and errors 404, 409 and 416</strong></summary>

The gateway derives stable IDs from a persistent local key, the path, file size and modification time. The ID locates an entry. Each disk read checks file identity separately.

- After a folder switch, the running gateway can retain up to 16,384 entries from earlier catalogs for open tabs.
- After a restart, an unknown ID can trigger a rebuild if no catalog exists yet. Concurrent requests for the same selection share that work. Random IDs cannot be recovered this way.
- A changed file can produce `409`. An unresolved ID returns `404` and an invalid range returns `416`.

</details>

## Block cache

Readers share **64 KiB blocks**. Sequential reads can fetch eight adjacent blocks in one request. Scattered reads usually fetch only the missing blocks. Read-ahead saves time when later requests use those bytes, but unused blocks can displace useful data.

<details>
<summary><strong>Cache limits and the Memory64 ceiling</strong></summary>

The [block cache](../../native/platform/engine/shared/library/sharedFile/src/linux/OsFile.cpp) occupies WebAssembly memory. The gateway keeps a separate pool of buffers for HTTP responses.

| Storage | Default limit |
| --- | ---: |
| Least recently used archive blocks | 96 MiB |
| Retained blocks for TREs and TOCs up to 4 MiB each | 16 MiB combined |
| Idle gateway response buffers | 16 × 512 KiB |

The client starts with 256 MiB of shared WebAssembly memory and can grow to 16 GiB. Active transfers, decoded assets and graphics resources also need memory. The host can run out before the client reaches that ceiling.

</details>

### Socket buffer reuse

For socket responses of at least 16 KiB, the gateway can send the filled portion of a reusable buffer directly. Browser stream readers that accept a caller-supplied buffer can reuse a 64 KiB buffer across reads.

JavaScript still copies each chunk into shared WebAssembly memory. C++ copies bytes into cached blocks and into the caller’s buffer.

### Ship asset prefetch

While an object creation message waits in the queue, a background thread can read the ship’s template name and request its mesh and textures. The game processes messages in order, so a short queue leaves little time to overlap this work.

<details>
<summary>Template and texture dependencies</summary>

The [desktop network queue](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/shared/library/sharedNetwork/src/shared/NetworkHandler.cpp#L252-L263) stores the incoming bytes. The Web Client also runs a [queue observer](../../native/source/engine/shared/library/sharedNetwork/src/shared/NetworkHandler.cpp#L289-L300) that inspects object creation messages for a [template name or checksum](../../native/source/engine/client/library/clientGame/src/shared/network/MessageReadAhead.cpp#L148-L212). It skips loaded templates and unknown checksums.

The [dependency scan](../../native/source/engine/client/library/clientGame/src/shared/network/MessageReadAhead.cpp#L257-L284) looks for filenames in selected assets, including appearances, meshes and shaders. The [queue limits](../../native/source/engine/client/library/clientGame/src/shared/network/MessageReadAhead.cpp#L50-L55) allow 4,096 waiting templates and eight files awaiting inspection. The [read-ahead loop](../../native/source/engine/client/library/clientGame/src/shared/network/MessageReadAhead.cpp#L374-L423) follows references up to eight levels deep and inspects files up to 4 MiB unpacked. It stops starting new fetches when the total attributed to pending messages reaches 24 MiB. The last fetch can take that total over the threshold.

Message read-ahead requires both [`[ClientGame] messageReadAhead`](../../native/source/engine/client/library/clientGame/src/shared/network/MessageReadAhead.cpp#L110-L123) and [`[SharedFile] prefetchFiles`](../../native/source/engine/shared/library/sharedFile/src/shared/TreeFile.cpp#L100-L108). Both default to `true`. The regular loader uses a separate request queue.

</details>

### Read-ahead settings

Read-ahead can move some work to startup. During play, the default settings reserve one helper for requests with a waiting reader.

<details>
<summary><strong>Reader options and memory budgets</strong></summary>

The following options are in `[SharedFile]`.

- `archiveReader=true` enables the asynchronous reader. `readPastQueue=true` permits direct game thread reads.
- `prefetchFiles=true` lets the [asynchronous loader](../../native/source/engine/shared/library/sharedFile/src/shared/AsynchronousLoader.cpp) look four requests ahead with a 16 MiB threshold.
- `fetchAhead=true` and `fetchAheadStart=true` let [`FetchAhead`](../../native/source/engine/shared/library/sharedFile/src/shared/FetchAhead.cpp) record and replay filenames. `fetchAheadMB=48` limits how much file data the saved names represent.
- [`SmallFiles`](../../native/source/engine/shared/library/sharedFile/src/shared/SmallFiles.cpp) can retain selected fragments after ten seconds of play by default. Its limits in MiB are `smallFilesMB=64`, `animationsMB=48`, `namedFilesMB=24` and `soundsMB=0`. It allocates space as needed.

The [desktop loader](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/shared/library/sharedFile/src/shared/AsynchronousLoader.cpp#L113-L119) can postpone a listed read when cached data exceeds 8 MiB. The Web Client uses [128 MiB by default](../../native/source/engine/shared/library/sharedFile/src/shared/AsynchronousLoader.cpp#L253-L257) and [256 MiB with the optional frame budget](../../native/source/engine/shared/library/sharedFile/src/shared/AsynchronousLoader.cpp#L1531-L1546). Urgent requests discount bytes held by low-priority requests. These thresholds reserve no memory and allow reads already in progress to finish.

</details>

### Browser storage

The Web Client identifies a profile by the selected folder and browser origin. Changing the port changes the origin, so check the address if your settings appear to have disappeared.

Moving a window several times can replace its pending position with the latest one. Writing the game file and saving it to persistent browser storage are separate steps.

<details>
<summary><strong>IndexedDB profiles and optional archive copies</strong></summary>

The [desktop settings code](https://github.com/SWG-Source/client-tools/blob/ea41440e357b7f17531f77ddbf3d87c43703de73/src/engine/client/library/clientUserInterface/src/shared/core/CuiSettings.cpp#L683-L695) writes the file immediately. In the Web Client, [`CuiSettings`](../../native/source/engine/client/library/clientUserInterface/src/shared/core/CuiSettings.cpp#L729-L741) queues the bytes because [`[SharedFile] saveLater`](../../native/source/engine/shared/library/sharedFile/src/shared/SettingsWriter.cpp#L51-L59) defaults to `true` in the browser. [`SettingsWriter`](../../native/source/engine/shared/library/sharedFile/src/shared/SettingsWriter.cpp#L154-L172) skips duplicate bytes.

The [eligibility timers](../../native/source/engine/shared/library/sharedFile/src/shared/SettingsWriter.cpp#L21-L26) allow a write after one second without a change or three seconds since the first pending change. Each [writer update](../../native/source/engine/shared/library/sharedFile/src/shared/SettingsWriter.cpp#L177-L201) takes the oldest eligible file. An [explicit flush](../../native/source/engine/shared/library/sharedFile/src/shared/SettingsWriter.cpp#L204-L225) can write it sooner. These timers govern the C++ queue and give no deadline for an IndexedDB save.

The [writable filesystem](../../native/platform/wasm/userfs/library_swg_userfs.js) holds files in memory under `/swg`. The Web Client saves changes to IndexedDB in batches and refreshes the top-level configuration files at startup. The registry has a separate `/profile` mount. Profile names begin with `swg-v1-source-` and include a hash of the selected folder.

[Optional archive copies](../../public/native/opfs-import.mjs) use the browser’s Origin Private File System (OPFS). They require browser support, the reader exports in the WebAssembly module and a full-file hash for every eligible entry. The normal live folder manifest omits those hashes even if you supply a reference list.

On an eligible setup, `?opfs=1` uses existing copies. Both `?opfs=import` and `?opfs=fit` ask permission before copying. The `fit` option can skip files that exceed available space. A missing copy falls back to range reads.

</details>

## Archive diagnostics

**At launch**, inspect `globalThis.__swgBootTelemetry` in the browser console. Compare `configMs`, `manifestMs`, `archiveBindMs` and `profileMs` to distinguish configuration and catalog delays from file registration and profile restoration.

**During a transfer**, use the [local transfer checks](../NATIVE.md#local-transfer-tests) to isolate the gateway. The following benchmark times 4 KiB requests over the local connection.

<details>
<summary><strong>4 KiB transfer test</strong></summary>

```sh
npm run native:bench -- --iterations 500 --warmup 100 --archive-bytes 4096 --json
```

The median of eight per-run medians was 0.123 ms before the change and 0.120 ms after. The versions alternated order each round. Results overlapped, with no clear change in steady request latency.

</details>

**During play**, compare the first visit to a location with a return visit. On a miss, the caller may wait for worker scheduling, HTTP transfer or disk access. A cache hit can still leave decompression, object creation and graphics uploads on the path to the next frame.

Neither benchmark measures frame time or time to a playable scene.

---

[← World](world-streaming.md) · [Performance](README.md) · [Rendering →](rendering.md)
