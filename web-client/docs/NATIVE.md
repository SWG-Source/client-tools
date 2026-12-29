# SWG Web Client setup

<a name="native-client-route-native"></a>

[First build](#build-and-launch) · [Game files](#game-installation) · [Sign in](#server-connection) · [Troubleshooting](#troubleshooting) · [Import settings](#profile-layout-and-launch-arguments) · [Diagnostics](#launch-diagnostics)

## Build and launch

The Web Client uses shared 64-bit WebAssembly memory (Memory64) to run the game and WebGL 2 to draw it. Your SWG installation supplies the data and patches. You can play without a separate data pack or `indices.json`.

After you [install the toolchain](../native/README.md#toolchain) and [build the Web Client](../native/README.md#first-build), run `npm run web` from the repository root. Leave the terminal open while you play.

<details>
<summary><strong>First build</strong></summary>

Use Node.js 24+, Emscripten 7.0.5 and Python 3.10+ with libclang on a case-sensitive Linux filesystem. On Windows, use WSL2. Run these commands from the repository root.

```sh
npm ci --ignore-scripts
npm run build:web -- --check
npm run build:web
```

After `Built native-app.` appears, start the gateway. If the build stops early, [check the first error](../native/README.md#build-failures) before starting it.

```sh
npm run web
```

</details>

Keep `native-app/SwgClient.mjs` and `native-app/SwgClient.wasm` together. If you built them elsewhere, start the gateway with `node server.js --native-app "/path/to/build"`.

Open **SWG Web Client** in Chrome or Edge, usually at `http://127.0.0.1:8787/`. Choose your installation and sign in there. The second link, **Native client**, opens `/native/` with the current selection.

## Game installation

1. Update SWG with your server’s launcher, then close it. Keep each server’s patch set in its own folder.
2. On the start page, select **Choose client folder** or **Change folder**. Open the [folder containing `client.cfg`](PLAYING.md#game-files) and select **Use folder**.
3. Check the path under **Game files ready**. If any required files are missing, repair the installation with the launcher, close it and select **Check again**.

If the gateway finds no usable archives, it looks for a single installation one level down, then tries the parent if it finds none. A failed switch can leave the old folder active.

The gateway normally saves the path in `game-folders.json`. Switching folders doesn’t require a rebuild. An incompatible archive format or network protocol may need a different build.

### File search order

**Game files ready** confirms the initial folder check. At launch, the game opens archives named by `client.cfg` and its local `.cfg` and `.inc` includes. The gateway checks archive headers when the game requests the list.

To trace a patch that hasn’t appeared in the game, start with its include in `client.cfg`.

```ini
.include "patches.inc"
```

Open `patches.inc`. In this example, the last number in `searchTree_00_8` gives `server_patch.tre` a priority of 8.

```ini
[SharedFile]
searchTree_00_8=server_patch.tre
```

Look for `patches.inc` in [the gateway’s settings list](#launch-diagnostics). Then check the last `maxSearchPriority` under `[SharedFile]` in include order. A limit of 7 skips the patch. The default of 20 allows it.

A `searchTOC` entry opens a table of contents (TOC) and the TRE archives it lists. Keep your server’s filenames and priorities.

| Symptom | What to check |
| --- | --- |
| A TRE is missing | The game can skip a missing `searchTree` file. It needs every TRE listed in a TOC it opens. |
| A TOC is missing | Startup can stop if no other file supplies `datatables/manifest/skufree.iff`. |
| An old texture still appears | Check `texture/` for a loose copy. The first matching loose file wins over an archived copy. |

<details>
<summary><strong>File limits and search order</strong></summary>

| Input | Limit |
| --- | --- |
| Settings in the game folder | 32 files, 1 MiB each |
| Archives in the game folder | 512 files, including custom `.tre` and `.toc` names |
| TRE size | 36 to 2,147,483,647 bytes |
| TOC size | 36 bytes to 16 MiB |
| [Loose game resources](SECURITY-ISOLATION.md#loose-game-resources) | 3,584 supported files |

The gateway checks resource folders such as `texture/` first, then relative `searchPath` folders in descending priority. It skips top-level `profiles/` and `screenshots/`. Search folder priorities must fall between the highest active archive priority and `maxSearchPriority`, inclusive.

</details>

## Server connection

Enter the public server’s address and UDP login port even if `login.cfg` lists them. On a fresh gateway, blank fields use `client.cfg` and its includes under the [default connection limits](SECURITY-ISOLATION.md#allowed-server-addresses).

| Start page action | What it does |
| --- | --- |
| **Use server for play** | Selects the destination and shows its IP and port. |
| [**Check connection**](PLAYING.md#no-server-response) | Tests the login service without sending account details. |
| **Sign in** | Applies the server details in the form and opens the game. |

You can go straight to **Sign in**. Enter your credentials or leave both account fields blank to use the game’s login screen. The gateway passes your credentials to the game once, within five minutes.

**All tabs share the server selection.** It overrides `login.cfg` in memory and stays active if you clear the fields. To use your installation’s settings again, [restart the gateway](PLAYING.md#server-selection) and leave both fields blank.

Log out before closing the game tab. Stop the gateway with <kbd>Ctrl</kbd> + <kbd>C</kbd> in the terminal. See [Playing and settings](PLAYING.md) for controls.

## Troubleshooting

Read the last message before you reload. **Start page** lets you change the game folder or server. **Reload the page** retries the current selection and may ask you to sign in again.

| Gateway message or symptom | First step |
| --- | --- |
| The terminal asks for `npm ci --ignore-scripts` | Run that command from the repository root and restart the gateway. |
| `Invalid --native-app directory` | Point the gateway to the folder containing [both build files](#build-and-launch). |
| `indices.json is invalid` | Move the optional list out of the build folder and restart the gateway. |

| Game message or symptom | First step |
| --- | --- |
| **Choose a game folder** | Open **SWG Web Client** and [choose the installation](#game-installation). |
| Isolation or Memory64 error | Open the printed `127.0.0.1` address in an up-to-date version of Chrome or Edge. |
| **The game selection changed** | Finish changing the folder or server in other tabs, then reload. |
| A game file is missing or unreadable | Check the [patch list](#file-search-order) and repair the named file with the launcher. |
| **The game is still loading** | Keep the tab open. If the message changes to **The game did not finish starting**, select **Reload the page**. |
| **Server online** but the world won’t load | Check whether the galaxy is available. Look in the game tab for a [blocked game address](PLAYING.md#blocked-game-server-address). |
| The picture freezes during play | [Check whether the frame counters advance](#frozen-display). |
| The browser lost the graphics card | [Restart instructions](PLAYING.md#webgl-context-loss). |

Margins preserve the game’s aspect ratio as you resize the browser. To change rendering resolution, [edit the display settings](PLAYING.md#4k-resolution) and relaunch.

**Voice** and **Card Game** are unavailable in the browser.

## Profile layout and launch arguments

If a layout is missing, check the browser profile, gateway address and port, then the installation path. Switching only the login server keeps the same saves. Layouts also depend on the account, galaxy and character ID.

![Two installations on one gateway have separate IndexedDB profiles. Each name ends with the first 12 hexadecimal digits of the resolved path’s SHA-256 hash.](assets/profile-paths.svg)

Each resolved installation path gets an IndexedDB profile named `swg-v1-source-` followed by 12 hexadecimal digits. Compare `profile=` in [the gateway diagnostics](#launch-diagnostics) before and after switching folders.

To [restore a backup](PLAYING.md#profile-backup-and-import), log out and close the game tab. Select the destination installation and open `/native/#files` in a new tab on the same gateway. Choose **Import profile folder** and select `profiles`. A single `.uis` file lacks the folders that identify its owner.

To include `local_machine_options.iff` or its `.bak` backup, select the parent of `profiles/`.

| Count | Meaning |
| --- | --- |
| **Ready to import** | Files eligible to copy. At zero, check the next two counts. |
| **skipped** | The browser copy has an equal or later timestamp, or the importer can’t compare the dates. |
| **rejected** | Check the folder structure, file types and limits. |

Limits are 2,048 files, 16 MiB per file and 128 MiB total, including supported mail. Choose **Import selected folder**. Check the **Imported** and **failed** counts before selecting **Continue to game**.

At startup, the Web Client reads the installation’s settings into `/swg` and ignores root `.cfg` and `.inc` files from saved profiles. The gateway supplies `["--"]` as the base arguments. The page adds `@start_page_sign_in.cfg` for a one-time sign-in.

## Routes

The local Node.js gateway serves the build, reads the game files and relays game traffic. The [HTTP and WebSocket reference](NATIVE-HTTP-API.md) lists request headers and response codes.

| Route | Purpose |
| --- | --- |
| `/` and `/native/` | Choose a folder and sign in at `/`. The game runs at `/native/`. |
| `/native/config.json` and `/native/cfg/<name>` | Read the launch settings and individual files. |
| `/native/archive/manifest` and `/native/archive/<id>` | List archives and fetch one explicit byte range per request, up to 512 KiB. |
| `/native/status.json` and `/native/udp-stats.json` | Check launch state and relay counters before starting a game. |
| `/udp` | Relay game datagrams over a local WebSocket. |

## Boot sequence

The gateway reports `source` in the `edition` field. The page checks browser isolation and Memory64 support, then uses one `bootId` to request the manifest and settings. After attaching the profile and registering the files, it checks the selection again before `callMain`. If another tab changed the selection, reload the page.

Keep `SWG_NATIVE_PRESENT` at its default, `draw`. The game thread renders to `#draw` and `#canvas` handles input in both display paths.

- **Direct presentation** uses JavaScript Promise Integration (JSPI) to show `#draw` over `#canvas`.
- **Copy presentation** paints frames onto `#canvas` when JSPI is unavailable.

The same build supports both paths. The separate `canvas` mode serves the test harness.

## Security model

Choose a trusted installation. The gateway follows links and matches filenames without regard to case. Avoid files whose names differ only by case.

The gateway uses opaque archive IDs and checks file identity before and after each read. It reuses unchanged file handles across list updates and can restore IDs after a restart with the same local key.

The gateway listens on `127.0.0.1` and checks the host and origin. By default the relay permits loopback and private network destinations. Selecting a server limits traffic to its login IP, permitted game servers named in that session and an explicitly approved game server address. See [gateway isolation](SECURITY-ISOLATION.md) for operator controls.

## Launch diagnostics

With the gateway running, open a second terminal in the repository root and run `npm run native:diag`. For port 8788, use `npm run native:diag -- --port 8788`.

**A final `ok` means the gateway answered both requests.** You can still get `ok` with `ready=false` or an offline game server.

| Output | How to use it |
| --- | --- |
| `ready=false` | Return to the start page and check the selected game folder. |
| `cfgs=` | Look for the settings file that names your patch. The archives still have to pass their own checks. |
| `profile=` | Compare the value before and after switching folders on the same gateway. |

Set `CHROMIUM` to the browser’s absolute executable path and run `node tools/check-native-viewport.mjs --chromium "$CHROMIUM"` to check the 4K layout with synthetic files and no game scene.

### Frozen display

Check for `present=draw` in `npm run native:diag`. Only `draw` exposes the frame counters, in both direct and copy presentation.

With the game running, enter `globalThis.__swgScreenSnapshot?.()` in the game tab’s console twice, a few seconds apart. Compare samples with `active` set to `true` and the same `id`. If you get `null`, the counters are unavailable. Wait for the display bridge to attach and try again.

- If `shown` rises, frames reached the bridge. Those frames can still contain the same picture.
- If `failed` rises, the bridge is reporting presentation errors.

To record a pause, run this in the console and play at one resolution for 20 seconds. The checker needs at least 15 seconds from one active display.

```js
{
  const samples = []
  for (const delay of [0, 5000, 5000, 5000, 5000]) {
    await new Promise(resolve => setTimeout(resolve, delay))
    samples.push([Date.now(), globalThis.__swgScreenSnapshot?.()])
  }
  console.log(JSON.stringify(samples))
}
```

Save only the printed JSON array in `samples.json`. Run the [frame delivery check](TOOLS-CLI-REFERENCE.md#frame-delivery-tests) from the repository root.

```sh
node tools/check-native-presentation.mjs < samples.json
```

Read `reason` in the result. If `shown` stays flat for ten seconds, the checker reports `stalled` even if frames resume. For `resized` or `restarted`, record a fresh sample. For `sparse`, keep the tab active and sample at intervals of 7.5 seconds or less.

## Archive manifest generation

Normal play doesn’t require `indices.json`. To compare installations or measure archive transfers, set `GAME_DIR` to your installation path and run the [pin generator](TOOLS-CLI-REFERENCE.md#toolsgenerate-native-pinsmjs) from the repository root before starting the gateway.

```sh
GAME_DIR="/Games/SWG"
npm run pins -- --stock-dir "$GAME_DIR" --out-indices "./native-app/indices.json"
```

The generator follows only `login.cfg`, `live.cfg`, `preload.cfg`, `options.cfg` and `user.cfg` from `client.cfg`. **The game can load a patch from a custom include even when the generator omits it from the list.**

The generator requires a `searchTOC` mount. It rejects missing declared archives, duplicate direct mounts and priorities above the configured limit. The `stock` and `source` labels classify reference entries.

## Local transfer tests

1. [Create a reference list](#archive-manifest-generation) that covers every mounted archive.
2. In `watch.json`, list 1–512 distinct lowercase virtual paths as a JSON array, for example `["texture/surface.dds"]`. Keep the file within 256 KiB.
3. Start the gateway with the watch file.

```sh
node server.js --native-app ./native-app --native-coverage ./watch.json
```

Sign in once, visit the scene and log out. Press <kbd>Ctrl</kbd> + <kbd>C</kbd> to print the report in the terminal. A second manifest or more than 65,536 completed ranges invalidates the check.

The report numbers targets in `watch.json` from 1 and reference entries from 0.

| Result | Meaning |
| --- | --- |
| `bounded` | Reads contained within the file covered all its packed bytes. |
| `overlap` | The reads covered the file but crossed a file boundary. |
| `ambiguous` | Partial coverage, read-ahead or multiple candidates prevent a unique attribution. |
| `review` | A matching loose file exists alongside a transfer attributed to an archive. |
| `unobserved` | The index lists a candidate but no matching bytes transferred. |
| `unindexed` | The supported indexes contain no matching entry. |

The report measures file transfers. To confirm what appeared on screen, inspect a rendering trace.

---

[← Multiple clients](MULTI.md) · [Contents](README.md) · [Support →](PARITY.md)
