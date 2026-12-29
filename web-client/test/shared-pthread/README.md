# SWG Web Client shared graphics tests

This fixture runs the multi-client host with synthetic WebGL2 programs. It uses the real browser-side registration checks, per-client GL state, native visibility observer, command batching, static resource hints and presentation. It has no game, archive, account, profile, UDP or gateway dependency. The generated site belongs on an isolated local test origin only.

## Fast tests

From the repository root run the UI and owner simulations. They use Node's test runner without a browser.

```sh
node --test test/shared-gpu-host.test.js test/shared-gpu-ui.test.js
```

## Compiled browser fixture

Use Linux with Bash, Node 24, Python 3, rsync, GNU coreutils and the Emscripten 7.0.5 SDK. Set `EMSDK` to the installed SDK root if it differs from `$HOME/emsdk`. Set `B` to an absolute checkout path only when running the fixture outside its Git checkout.

```sh
bash test/shared-pthread/build.sh
```

The build uses a private copy of the SDK driver and cache. It keeps the compiler's temporary files on the same volume as this directory and removes the temporary copy on exit. It compiles only the synthetic application and FrameYield.cpp. The real shared command headers, JSPI library, scene callbacks and presentation bridge come from the selected checkout.

After browser-only changes refresh the test pages and renderer modules with the command below. The script checks the C++ and frame inputs and generated pair before doing so. Rebuild if an input check fails.

```sh
bash test/shared-pthread/build.sh --modules-only
```

Use `test/shared-pthread/site/` as the document root for a private static server on `http://127.0.0.1`. Use a dedicated port with no gateway, service worker or real client files. The browser must supply WebGL2, JSPI, wasm64, shared memory and a visible, focused page. Serve these response headers throughout the fixture.

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
Cross-Origin-Resource-Policy: same-origin
Cache-Control: no-store
```

Serve .mjs files as text/javascript and .wasm files as application/wasm. Allow same-origin frames, scripts and module workers. The root must serve `/native/?sharedGpu=1` from `site/native/index.html` without a redirect or a change to the URL. Preserve the normal gateway's existing headers and route restrictions.

Run the following three entries one at a time. The two pthread entries hand off to the exact host path `/native/multi.html`. Keep that tab in front. The host controls move focus between frames during the test.

| Entry | Raw output | Expected observation |
|---|---|---|
| /test/shared-gl-proof.html | static.json | Three GL sessions share immutable data across two planets. Writing either resource creates a private copy. |
| /test/shared-pthread.html | pair.json | Two independent wasm64 heaps and threads on one owner, four references, 163,840 duplicate payload bytes avoided. |
| /test/scale-pthread.html | scale.json | Eight simultaneous workers, sixteen references, 1,146,880 duplicate payload bytes avoided. One client exits and a ninth takes its place. |

Wait for `document.getElementById('proof')?.dataset.status` to become `passed` or `failed`. Allow 55 seconds per page. The output element is hidden on the host page. Read its `textContent` directly after navigation. Save the three raw JSON objects in order, without a console wrapper or screenshots. A page with no completion record is incomplete.

```sh
node test/shared-pthread/verify.mjs static.json pair.json scale.json
```

Retain the output and the local `site/test/*.sha256`, `site/public/native/modules.sha256` and `site/native/routes.sha256` manifests with the browser version and graphics device. The manifests identify both the original C++ inputs and the exact generated assets. Generated sites and local build directories are excluded from source control.

## What qualifies

The native client checks that it runs on a pthread with 64-bit pointers. A clear straddles the 512-command queue boundary. Each module gets its own #draw context and #canvas output. Each shader uses a static mesh and samples a complete 128 × 128 texture. A second identical buffer in a nested private loader scope must remain outside the shared store. Every emitted image is sampled from both GL and the presented canvas.

The v6 pthread fixture keeps the textured center and checks a stripe at x = 7. Its red, green and blue channels use two rows each from `glUniform3fv`, `glUniform4fv` and `glUniform4iv`. The worker overwrites its inputs before dispatch. Every draw changes the expected color. The verifier checks both readbacks, each 48 MiB initial heap and the pool counters through the final close. Hits are cumulative and include the replacement. Rebuild the synthetic module before collecting v6 results.

The [idle probe](idle.inc) runs a covered worker for twelve updates with each presentation path, first with checks on every update and then with `sharedIdleGpu` enabled. The pair allows zero unfinished frames and the larger group allows one. With the setting enabled, the [observer](idle.mjs) expects a fence and flush in direct mode or a one-pixel read in forced copy mode on entry, after a buffer upload and after a queued state change. All twelve updates must service events without drawing. The copy check runs on the same JSPI-capable browser.

The static test intentionally uses a float setter on a sampler to generate a WebGL error. The next client must see a clean error queue and the old program must be unbound when its owner exits.

After each tab selection the fixture sends every worker the same request. The worker independently calls `swg_frame_hidden()` to decide whether to draw. The host compares its foreground signal, actual document focus, native response, draw count and frame count. Each selected client must submit exactly one draw and one presentation. The switcher takes focus without covering the selected frame through its panel settings. All workers must skip that turn. The test also checks the host meter, cancelled close, exit and restart focus, rejection of stale ownership and final cleanup.

The test controller appends a result element and test script to a copy of the shipping host HTML. It uses the existing host script and its normal import URL. A small test-only observer receives a reference to the real renderer owner for counters. The [fixture builder](modules.sh#L36-L39) copies `sharedGpuHost` and `bindSharedGpu` from `boot.mjs` into `bridge.mjs` and adds named exports. The [child frame](frame.mjs#L12) imports both functions from that generated module. The synthetic client uses `sharedGpu: true` and `present: draw`. No authentication or origin exception is needed.

The results measure pooled static payload and submitted graphics work for controlled inputs. FPS in the host meter counts presentations over a sampling interval. The fixture does not establish total VRAM usage, CPU utilization, network performance, gameplay quality or a supported maximum number of actual clients.
