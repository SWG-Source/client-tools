# Testing and benchmarking

**You can run the full suite without a game installation or an account.** The tests use local fixtures. A live session checks sign-in and gameplay separately.

Start in the repository root with **Node.js 24 or newer**, npm, Git and Bash. The examples use Linux and standard shell utilities.

```sh
npm ci --ignore-scripts
npm test
```

A passing run exits with code `0`. Check the summary for failures, cancellations and skips. Some tests skip without Python 3, a C++ compiler or other optional inputs.

| What you’re checking | Where to start |
| --- | --- |
| Game folders, archives or browser startup | [Individual tests](#individual-tests) |
| Native browser modules or documentation | [Source tree checks](#source-tree-checks) |
| C++ or WebGL | [Build verification](#build-verification) |
| Input, loading and display | [In-game tests](#in-game-tests) |
| A running gateway | [Gateway tests](#gateway-tests) |
| Model queue performance | [Compare queue costs](#model-queue-benchmarks) |
| Local transfer speed | [Loopback benchmarks](#loopback-benchmarks) |

## Individual tests

Rerun the first failing file on its own, or choose a symptom below. Keep `--import` to use the suite’s temporary directory setup.

**Missing archives or unexpected patch order**

```sh
node --test --import ./test/real-tmpdir.mjs test/classic-only.test.js test/classic-priority.test.js
```

**Incorrect archive byte ranges**

```sh
node --test --import ./test/real-tmpdir.mjs test/native-archive-ranges.test.js
```

**Memory64 registration or worker startup failures**

```sh
node --test --import ./test/real-tmpdir.mjs test/native-memory64.test.js test/native-start-threads.test.js
```

Record the command and the first difference between the expected and actual results. After a fix, rerun that file and then `npm test`.

<details>
<summary><strong>Full Node.js test suite</strong></summary>

`npm test` executes all `test/*.test.js` files in separate processes, up to six at once. To run it directly, use this command from `package.json`.

```sh
node --test --import ./test/real-tmpdir.mjs --test-isolation=process --test-concurrency=6 test/*.test.js
```

</details>

## Source tree checks

```sh
npm run native:summary
npm run native:modules
npm run native:graph -- --preset 4k
```

- `npm run native:summary` includes `--check`. Exit code `0` requires valid source mirrors and documentation with working local links and no symlinks. The `OWN` routes in `lib/native-app.js` must exist and point to valid files under `public/`.
- `npm run native:modules` checks route registration, MIME types, imports and Node-only code. It calls `validateGraphV3()` and `validateGraphV4()` when a module exports them.
- `npm run native:graph` fails on any v4 warning or error. The `4k` preset estimates memory use. Measure frame times in a running client.

> [!NOTE]
> A clean audit reports `18/18` for the [18 browser modules](NATIVE-MODULES.md) in `public/native/`. This includes the five shared graphics modules. The v3 warning about the texture name on unit 0 in `P06_Clouds_NightSky` alone does not fail the audit.

See [the checkout tools](TOOLS-CLI-REFERENCE.md#source-checks) for options and machine-readable reports.

## Build verification

Use a case-sensitive Linux checkout with the [native toolchain](../native/README.md#toolchain). The first command checks prerequisites. The second compiles the C++ client and WebGL renderer.

```sh
npm run build:web -- --check
npm run build:web
```

Check the generated loader and record both hashes with the source revision.

```sh
npm run native:modules -- --glue native-app/SwgClient.mjs
SWG_TEST_LOADER="$PWD/native-app/SwgClient.mjs" node --test test/native-start-threads.test.js
sha256sum native-app/SwgClient.mjs native-app/SwgClient.wasm
```

Keep `SwgClient.mjs` and `SwgClient.wasm` from the same build together. The `--glue` check inspects the generated JavaScript arguments to `EM_ASM`. With `SWG_TEST_LOADER` set, the test simulates worker failures in the generated pool code. Otherwise it uses a fixture.

### Shared graphics tests

For the dedicated build, run `npm run build:web -- --check --shared-gpu` to check prerequisites and `npm run build:web -- --shared-gpu` to compile. Use `native-app-multi/` for the loader and hash checks. Start its gateway with `npm run web:multi`.

The [compiled fixture](../test/shared-pthread/README.md) checks switching, drawing, isolation and cleanup with synthetic assets. The [expected counts](performance/shared-vram.md#browser-tests) apply only to that fixture. To measure live sessions, record the [activity counters](MULTI.md#activity-counters) and which assets the clients use in common.

### In-game tests

**This check requires a patched installation, an account and a reachable server.**

1. Run `npm run web`. Open the link beside **SWG Web Client** in a browser that supports shared Memory64.
2. Select your game folder, wait for **Game files ready** and sign in. Confirm that the world appears.
3. Open your inventory, walk into a new area, turn the camera and return. Repeat the walk. Note where a pause starts and whether it recurs.
4. Log out and stop the gateway with <kbd>Ctrl</kbd> + <kbd>C</kbd>. Restart it and check that it remembers your folder.

Report the first failed step, revision, both hashes, browser version, operating system, resolution and graphics settings. [Remove private details](SECURITY-ISOLATION.md#credentials) before sharing.

## Gateway tests

Leave `npm run web` running. In a second terminal, use the port shown at startup.

```sh
npm run native:diag -- --port 8787
```

**A successful probe can report `ready=false`.** Exit code `0` confirms valid replies from `/native/status.json` and `/native/udp-stats.json`. The `ready` field reports whether the gateway has a game folder selected.

| Result | What to check |
| --- | --- |
| Unreachable or timed out | Check the process and port in the first terminal. |
| `ready=false` | Choose the [client folder](NATIVE.md) on the start page, then repeat the command. |
| `ready=true` but sign-in stalls | Compare `sessions`, `in` and `out` before and during sign-in. If browser traffic (`in`) rises without replies (`out`), [check the server choice](NATIVE-HTTP-API.md#server-selection). |

## Model queue benchmarks

The [C++ replay](performance/world-streaming.md#linux-and-wasm64-timings) feeds identical requests to the earlier and current model queues on Linux x86-64 and in Memory64. It needs no game files, browser or server. [Compare queue costs](performance/desktop-and-web.md#model-queue-benchmarks) in microseconds per batch.

## Loopback benchmarks

`npm run native:bench` times local HTTP requests for status, UDP statistics and archive byte ranges. It creates a temporary gateway and synthetic data, then removes both.

The first command prints a table. Run the second before your change, then repeat it with `after.json` in place of `before.json`. Redirection overwrites existing files.

```sh
npm run native:bench
node tools/native-bench.mjs --iterations 200 --warmup 10 --archive-bytes 524288 --json > before.json
```

Keep the machine, Node version and options fixed. **At 40 requests per endpoint, p99 is the slowest request. At 200, it’s the third slowest.**

![Sort timed requests from fastest to slowest for each endpoint. With 40 requests, p50, p95 and p99 select ranks 20, 38 and 40. With 200, they select ranks 100, 190 and 198.](assets/request-ranks.svg)

Compare the same fields under `endpoints.archiveRange` across several runs of each revision.

| Question | Look for |
| --- | --- |
| Did typical latency improve? | Lower `latencyMs.p50` in milliseconds |
| Did slower reads improve? | Lower `latencyMs.p95` and `latencyMs.p99` |
| Did throughput improve? | Higher `throughputMBps` in decimal MB/s at the same range size |

The default range is 524,288 bytes (512 KiB). Save the raw JSON, including `environment` and `config`, with each revision.

For slow startup, [time folder selection](TOOLS-CLI-REFERENCE.md#folder-selection-benchmark). For visual hitches, [repeat the same walk](#in-game-tests) or [check recorded display counters](TOOLS-CLI-REFERENCE.md#frame-delivery-tests).

---

[← Commands](TOOLS-CLI-REFERENCE.md) · [Contents](README.md) · [Web Client →](../README.md)
