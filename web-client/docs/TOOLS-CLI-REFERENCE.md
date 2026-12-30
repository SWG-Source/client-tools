# Command-line tools

Use **Node.js 24 or newer**. From `web-client/`, install dependencies once with `npm ci --ignore-scripts`. See [Testing and benchmarking](TESTING-AND-BENCH.md) to choose a test or interpret a result.

[Build](#build-and-launch-commands) · [Archive lists](#archive-list-generation) · [Windows](#windows-shortcuts) · [Command index](#command-options) · [Exit codes](#exit-codes)

## Command index

| Task | Command |
| --- | --- |
| [Single client](#build-and-launch-commands) | `npm run web` |
| [Multiple clients](MULTI.md#build-and-launch) | `npm run web:multi` |
| [Test without game files](TESTING-AND-BENCH.md) | `npm test` |
| [Check links and source files](#repository-links-and-routes) | `npm run native:summary` |
| [Audit browser modules](#browser-module-audit) | `npm run native:modules` |
| [Check the 4K render graph estimate](#render-graph-checks) | `npm run native:graph -- --preset 4k` |
| [Probe a running gateway](#gateway-diagnostics) | `npm run native:diag` |
| [Folder selection benchmark](#folder-selection-benchmark) | `node tools/bench-classic-start.mjs` |
| [Measure local transfers](#local-transfer-benchmark) | `npm run native:bench` |

For a frozen picture, [check frame delivery](#frame-delivery-tests) from a recording. For resizing or focus problems, [check browser layout](#browser-layout-tests) in Chromium.

Pass npm script options after `--`. For JSON without npm’s own output, use `npm --silent run` or invoke Node directly. These commands are equivalent.

```sh
npm --silent run native:summary -- --json
node tools/native-repo-summary.mjs --check --json
```

When using Node directly, include the flags npm supplies. Both `native:summary` and `native:graph` add `--check`. The `native:modules` script adds `--strict`.

## Build and launch commands

To launch an existing build, run `npm run web`. It starts `server.js` with `--native-app native-app`. Keep `native-app/SwgClient.mjs` and `native-app/SwgClient.wasm` from the same build together.

For a first build, prepare a case-sensitive Linux checkout with the [native toolchain](../native/README.md#toolchain). The first command checks prerequisites without downloading or compiling.

```sh
npm run build:web -- --check
npm run build:web
npm run web
```

The [multiple-client build](MULTI.md#build-and-launch) uses `--shared-gpu`, writes to `native-app-multi/` and requires `npm run web:multi`.

For another build directory, run `node server.js --native-app "build-output"`. See [startup and game files](NATIVE.md).

## Source checks

All three tools accept `--json` and `--root <dir>`. Use a trusted checkout because the module and graph tools import its JavaScript.

### Repository links and routes

```sh
npm run native:summary
```

For a broken link, inspect `docs.brokenLinks` in the JSON report. For a missing route, compare `OWN` in `lib/native-app.js` with the files under `public/`. The `mirrorPairs` report compares files in `native/platform/` and `native/replacement/`.

| Direct Node option | Effect |
| --- | --- |
| `--check` | Success requires documentation with working local links and no symlinks, valid source mirrors and `OWN` routes with valid backing files. |
| `--json` | The report includes `checkOk` and lists the affected paths. |
| `--root <dir>` | The report describes the selected directory. |

`npm run native:summary` includes `--check`. Without this flag the script can exit with code `0` even when `checkOk=false`.

### Browser module audit

```sh
npm run native:modules
npm run native:modules -- --glue native-app/SwgClient.mjs
```

The audit checks registration, imports and Node-only code in `public/native/*.mjs`. It calls `validateGraphV3()` and `validateGraphV4()` when exported. Graph warnings alone do not fail the audit.

The npm script runs `tools/native-modules-check.mjs` with `--strict`. This rejects empty module directories, missing targets, duplicate registrations and wrong MIME types. After a build, add `--glue` to check the loader’s `EM_ASM` arguments without starting the game.

### Render graph checks

```sh
node tools/native-render-graph-summary.mjs --check --preset 4k --json
```

Choose `1080p`, `1440p` or `4k` with `--preset`. Omit it for all three estimates. The report lists passes, texture units, uniform buffer slots and estimated memory without rendering. With `--check`, v4 validation must pass without warnings.

## Gateway diagnostics

Leave `npm run web` running. In a second terminal, use the port shown at startup. Choose the first command for a summary or the second for JSON.

```sh
npm run native:diag -- --port 8787
node tools/native-diag.mjs --url http://127.0.0.1:8787 --timeout 3000 --json
```

**A successful probe can report `ready=false`.** The tool requests `/native/status.json` and `/native/udp-stats.json` in parallel.

- `ok=true` means both replies passed validation.
- If `status.data.ready` is false, select your game folder on the start page.
- Compare `udpStats.data` before and during sign-in. The [gateway counters](NATIVE-HTTP-API.md#connection-diagnostics) show outgoing packets and replies.

Use `--port` or `--url`. Only `http://127.0.0.1:<port>` is accepted. Credentials, extra paths, query strings and redirects fail. The per-request `--timeout` accepts 100–60,000 ms and defaults to 3,000 ms.

## Folder selection benchmark

The benchmark times three steps in folder selection using 64 temporary archives and one table of contents. It needs no installation, gateway or browser.

```sh
node tools/bench-classic-start.mjs
node tools/bench-classic-start.mjs --iterations 25 --json
```

For each phase, compare the median (`p50Ms`) and the 95th percentile (`p95Ms`) across revisions.

- `selection` checks the generated installation for the first time.
- `recheck` repeats the check on the selected folder.
- `admission` builds the archive catalog from the prepared list.

Use `--iterations` for 1–50 rounds per checkout. The default is 15. The `--json` report includes individual timings. A separate untimed pass counts file operations in `mainThreadIO`. Invalid options or a failed run return `1`.

<details>
<summary><strong>Benchmark run order</strong></summary>

Set `BASELINE` to a trusted checkout with compatible `GameFiles` and `buildCatalog` interfaces. The `--baseline <checkout>` option loads its `lib/game-files.js` and `lib/native-app.js`. The revisions take turns running first.

```sh
node tools/bench-classic-start.mjs --baseline "$BASELINE" --iterations 25 --json
```

</details>

## Local transfer benchmark

```sh
npm --silent run native:bench -- --iterations 200 --warmup 10 --archive-bytes 524288 --json
```

This run times 200 requests per endpoint after ten warm-ups. The tool starts its own loopback gateway with temporary data and cleans up afterward.

| Option | Default | Accepted values |
| --- | --- | --- |
| `--iterations` | 40 | 1–5,000 timed requests per endpoint |
| `--warmup` | 5 | 0–500 untimed requests per endpoint |
| `--archive-bytes` | 524,288 | 1–524,288 bytes per range |
| `--format` | `table` | `table` or `json` |

`--json` is shorthand for `--format json`. See [how to compare two runs](TESTING-AND-BENCH.md#loopback-benchmarks) for latency and throughput.

## Archive list generation

### `tools/generate-native-pins.mjs`

**The Web Client can start without an archive list.** Create one to compare installations. The game follows local includes from `client.cfg`. The `--stock-dir` scan uses a smaller set of configuration files.

Set `GAME_DIR` to your installation in a POSIX shell. Use an existing output directory, such as `native-app/` after a build. Choose a new filename to preserve an existing list.

```sh
npm run pins -- --stock-dir "$GAME_DIR" --out-indices native-app/indices.json
```

Choose one input and supply `--out-indices <file>`. The tool validates the list before replacing the output and prints the row count.

- `--stock-dir <game-dir>` starts at `client.cfg` and follows includes only through `login.cfg`, `live.cfg`, `preload.cfg`, `options.cfg` and `user.cfg`. These files can name custom server archives.
- `--base-indices <file>` validates a saved list and preserves its archive roles. Only whole-file hashes need game files.

<details>
<summary><strong>Archive list validation</strong></summary>

`--hash-dir <game-dir>` adds `fileSha256` by reading each archive in full. Allow time for this pass. This example writes a separate list.

```sh
npm run pins -- --base-indices native-app/indices.json --hash-dir "$GAME_DIR" --out-indices native-app/checked-indices.json
```

</details>

If the **stock scan** fails, check the includes and archive names.

1. A stock configuration file in the include chain must specify a `searchTOC` mount. Normal play can also follow custom includes.
2. Each archive must be directly inside the game folder. On non-Windows systems, use lowercase filenames.
3. The scan rejects duplicate direct mounts and priorities above `maxSearchPriority`. The last setting in stock include order wins. The default is 20. Normal play skips mounts above the limit.

The list must contain 1–512 distinct archives and fit in 512 KiB of JSON. See [the archive rules](NATIVE.md) for names, sizes and table references.

## Frame delivery tests

Frame counters are available in `draw` mode. Record one active display during continuous play, excluding loading, resizing and restarts.

1. Collect `[Date.now(), globalThis.__swgScreenSnapshot?.()]` on the client page every five seconds for at least 15 seconds. At that interval you need four samples.
2. Save the pairs as one JSON array in `samples.json`. Timestamps must increase. Use integer milliseconds or UTC timestamps in the form `YYYY-MM-DDTHH:mm:ss.sssZ`.

```sh
node tools/check-native-presentation.mjs < samples.json
```

The offline checker accepts up to 1 MiB and 10,000 samples. It allows 15 seconds to read the file. Check `reason` in the result.

| Result | Next step |
| --- | --- |
| `advancing` | The display counter advanced. Check image quality in the client. |
| `no-display` | Wait for an active display with nonzero `shown`, `width` and `height` before recording. |
| `sparse` or `insufficient` | Record a longer window with gaps of 7.5 seconds or less. |
| `resized`, `restarted` or `reset` | Record again on one display at a fixed size. |
| `display-error` | Check when the `failed` counter increased. |
| `stalled` | Look for repeated `shown` counts. A ten-second freeze counts even after recovery. Large gaps around repeated readings can also trigger this result. |

![Two illustrative display counters sampled every five seconds. The sequence 120, 220, 320, 420 passes as advancing. The sequence 120, 120, 120, 420 stalls for ten seconds despite the same 300-frame gain.](assets/screen-samples.svg)

### Browser layout tests

Set `CHROMIUM` to the absolute path of a Chromium executable. The check uses a temporary profile and synthetic gateway. It needs no game installation.

```sh
node tools/check-native-viewport.mjs --chromium "$CHROMIUM"
```

Look for `PASS` in both presentation modes (`canvas` and `draw`) at display scales of 1, 1.25, 1.5 and 2. Failures can point to layout, resizing, focus, input or browser startup. The tool removes temporary files on exit.

## Windows shortcuts

The Windows shortcuts call `tools/launcher.mjs` and use `SWG_WEB_PORT` or the default port in `package.json`.

- **Start Web Client.cmd** starts the gateway or reuses one from this checkout. It looks for `SwgClient.mjs` and `SwgClient.wasm` in `native-app/`.
- **Start Win64 Web Client.cmd** starts your local Solo build. A saved folder takes priority over `SWG_CLIENT` and a single verified default Win64 installation. Use **Change folder** on the start page to select another installation.
- **Start Win64 Web Multi.cmd** uses the shared GPU build in `native-app-multi/`. Run `python web-client/tools/build_web.py --multi` at the repository root to compile both modes. Stop the current gateway before changing modes or ports.
- **Stop Web Client.cmd** checks the saved process and port before stopping the gateway.
- **Set Game Folder.cmd** updates the saved folder while the gateway is stopped.

## Command options

For **Direct** entries, run `node` followed by the script path. The browser checks import the **Library** entries.

| Script | npm shortcut | Effect |
| --- | --- | --- |
| `tools/native-repo-summary.mjs` | `npm run native:summary` | Reads checkout |
| `tools/native-modules-check.mjs` | `npm run native:modules` | Audits modules |
| `tools/native-render-graph-summary.mjs` | `npm run native:graph` | Validates graph |
| `tools/native-diag.mjs` | `npm run native:diag` | Reads local gateway |
| `tools/bench-classic-start.mjs` | Direct | Uses temporary archives |
| `tools/native-bench.mjs` | `npm run native:bench` | Uses temporary data |
| `tools/generate-native-pins.mjs` | `npm run pins` | Writes archive list |
| `tools/check-native-presentation.mjs` | Direct | Reads standard input |
| `tools/check-native-viewport.mjs` | Direct | Runs temporary Chromium |
| `tools/launcher.mjs` | Windows shortcuts | Manages local process and folder |
| `tools/native-browser.mjs` | Library | Controls test browser |
| `tools/native-environment-fixture.mjs` | Library | Creates test module |

### Exit codes

All five `native:` commands support `--help`. They return `0` for success, `1` for a failed check or runtime error and `2` for invalid arguments.

- The presentation checker returns `1` for an unsuccessful measurement and `2` for invalid arguments or unreadable or malformed JSON.
- The Windows launcher returns `2` for an unknown command or unsupported platform.
- The pin generator returns `1` for invalid input or a failed write.
- A benchmark interrupted by SIGINT or SIGTERM can exit with `130` or `143`.

---

[← Source inventory](../native/HELD.md) · [Contents](README.md) · [Tests →](TESTING-AND-BENCH.md)
