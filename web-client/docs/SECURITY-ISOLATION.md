# Data isolation

Your computer serves the page at `127.0.0.1`. **Your sign-in and game traffic go to the game server.** Check the installation and destination before entering account details.

[Choose a folder](#folder-permissions) · [Protect local data](#local-data) · [Check destinations](#allowed-server-addresses) · [Troubleshoot requests](#request-checks)

## Connection settings

1. Start a [trusted build](../native/README.md#launch-verification) with `npm run web` from `web-client/`. Open the address beside **SWG Web Client**, normally `http://127.0.0.1:8787/`.
2. Choose a dedicated game installation separate from the build directory. Confirm the path under **Game files ready**.
3. Verify **Server address** and **Login port** with the server operator. The port in the browser’s address bar belongs to the local gateway.
4. For a public server, fill in both fields and choose **Use server for play**. Check the IP and port beside **Selected**.

To test without account details, choose **Check server**, then **Check connection**. **Server online** confirms only a reply. **Sign in** also selects the server when both fields are filled in.

Use a trusted computer, browser profile and extensions. Other programs can contact the gateway. All tabs on that gateway share the server choice.

When you finish, log out, close the tab and press <kbd>Ctrl</kbd> + <kbd>C</kbd> in the gateway terminal.

## Folder permissions

**Check the path after the picker closes.** Without `client.cfg` or usable archives, the [picker](../lib/game-files.js) checks up to 200 immediate subfolders. It selects a single match or tries the parent if none match. A failed choice can leave the previous folder active.

**The gateway follows filesystem links.** Files and directories can point outside the installation. Windows also supports network drives and shares. Anyone who can edit these files can change what the game loads.

### Startup files and browser profiles

**Clearing the fields on the ordinary sign-in form leaves the previous server selected.** To use the installation’s settings, [restart the gateway](PLAYING.md#server-selection) and clear both fields on the new start page. Server overrides affect only the launch copy.

On the ordinary gateway, servers using the same installation share preferences within one gateway origin and browser profile. Switching folders can change which character layouts you see.

<details>
<summary><strong>Configuration and profile settings</strong></summary>

The [settings reader](../lib/player-archives.js) follows `.cfg` and `.inc` includes from `client.cfg`, up to 32 files of 1 MiB each. It lowercases names and skips subdirectories and consecutive dots. The Web Client reserves `historical.cfg`, `display_fit.cfg` and `start_page_sign_in.cfg` for generated settings.

The browser stages settings under `/swg/`. With `ignoreRootConfigs: true`, profile restores and updates from other tabs cannot overwrite root `.cfg` or `.inc` files.

The [boot module](../public/native/boot.mjs) checks `profileNamespace`. For the selected installation, this combines `swg-v1-source-` with the first 12 lowercase hex digits of the resolved folder path’s SHA-256 hash.

</details>

### Shared client profiles

**Use the [shared host](NATIVE-MODULES.md#shared-graphics-host) only for clients you trust together.** They use one origin, game folder and server selection. Separate game frames and WebGL state do not isolate them from other scripts on that origin.

**Open multiple clients** applies your server choice. When both server fields are blank, the launcher requests the installation’s login settings. Leave all games before changing the active server or folder. A second launcher can [reuse the same selection](NATIVE-HTTP-API.md#server-selection) during play.

Sign in inside each client. The shared gateway disables `POST /api/native-sign-in` and filters automatic sign-in and character selection from the launch copy of each settings file. It removes assignments for `loginClientID`, `loginClientPassword`, `sessionId`, `stationId`, `avatarName` and the automatic connection flags. The filter keeps separate settings on the same line when it can parse them safely. It drops ambiguous lines. The files in your installation stay unchanged.

Each shared client keeps `/swg` and `/profile` in memory. It skips persistent profile mounts, the file browser and archive caching. Closing, restarting or reloading it discards its local changes.

### Loose game resources

If a texture or interface looks wrong, inspect `playerFiles` in the [manifest](NATIVE-HTTP-API.md#get-nativearchivemanifest). A loose file such as `texture/sample.dds` overrides the matching archive member.

<details>
<summary><strong>Search order, accepted files and scan limits</strong></summary>

The gateway searches the installation first, then relative `searchPath` folders in descending priority. The first match wins. A folder’s priority must fall between the highest active archive priority and `maxSearchPriority`, inclusive. The last `maxSearchPriority` in `[SharedFile]` include order wins. It defaults to 20.

Each scan skips top-level `profiles/` and `screenshots/` directories. It accepts [listed resource types](../lib/player-archives.js) in subfolders. At the virtual root it accepts only `defaultLights.iff` at exactly 24 bytes.

| Limit | Accepted values |
| --- | --- |
| Catalog | Up to 3,584 loose files and 512 archives |
| Virtual name | Fewer than 260 characters and no `..` |
| Loose file | Nonempty and at most 2,147,483,647 bytes |
| Directory scan | Up to 16 levels including the root and 200,000 entries across all roots |

</details>

## Local data

| Location | What to protect |
| --- | --- |
| `game-folders.json` | Saved installation path |
| `server-address.json` | Optional default server details |
| `runtime/native-archive-id.key` | Local key used for stable archive IDs |
| Browser site data | Character layouts, preferences, screenshots and other game writes |
| `runtime/perf/` | Optional frame logs including renderer and timing details |

If the gateway forgets your folder, check `game-folders.json`. Its saved path takes priority over `SWG_CLIENT`. Unsaved changes last until shutdown.

`SWG_NATIVE_ID_KEY` and `SWG_NATIVE_PERF_DIR` change the key and log locations.

### Credentials

For ordinary startup, the gateway holds one pending sign-in in memory. **The game can collect it once within five minutes.** A collection attempt clears it, even after expiry. A new sign-in replaces it. Only `#sign-in` appears in the URL. The [browser](../native/platform/wasm/userfs/library_swg_userfs.js#L498-L507) excludes the temporary file from profile saves.

![The single client stores layouts locally and can collect a pending sign-in once within five minutes. Login and game traffic use UDP. MULTI uses in-game sign-in.](assets/local-and-server.svg)

**For support, share the last step and the error.** A route and error code such as `GET /native/archive/manifest` with `409 noMounts` identify the failure without disclosing filenames.

Keep network traces private. They can contain request bodies, paths and settings. Before sharing logs or screenshots, remove credentials, paths, server addresses, page tokens, IDs and chat text.

### Settings storage

**If a layout is missing**, check the browser profile, gateway port and installation path. Clearing site data can erase settings for several installations.

Log out, leave the gateway running and open `/native/#files` on the same origin. [Download a backup](PLAYING.md#profile-backup-and-import) before restoring settings. [Profile import](../public/native/profile-import.mjs) accepts supported files under `profiles/` plus `local_machine_options.iff` and its `.bak` backup at the root. Check the skipped and rejected counts.

<details>
<summary><strong>Game saves and registry storage</strong></summary>

`SWGUSERFS` saves game writes in IndexedDB. When supported, `IDBFS` stores registry data under `/profile-<profileNamespace>` and `/profile` points there. The browser keeps these saves separate by profile and gateway origin.

</details>

### Diagnostic data

`/native/?perf=1` enables local [frame recording](../lib/native-perf-log.js). Logs can include browser, renderer, scene and timing details. The gateway limits them to 512 files of 64 MiB each. [Coverage recording](../lib/native-coverage.js) reports to the gateway terminal.

## Allowed server addresses

**If the character list loads but the world never opens**, check the game tab for a second address. The login server can direct you to a different machine.

- If the message says **“blocked until you allow it”**, open the start page in another tab. Verify the **Blocked game server address** with the operator, choose **Allow game server**, then reconnect in the game tab.
- If you see **“That address is blocked”**, give the operator the reason shown. The start page cannot approve a refused destination.

The relay checks IP addresses. Game traffic can use other ports on a permitted address.

| Server choice | Permitted UDP destinations |
| --- | --- |
| No explicit selection, including login settings from the installation | Loopback and RFC 1918 private networks, plus configured `SWG_UDP_ALLOW` entries |
| Selected login server | Its resolved IP, eligible addresses it names and one separately approved game IP |

Changing or clearing the login server removes the previous approval and learned addresses. Reusing the current selection during shared play preserves them.

<details>
<summary><strong>Operator limits and addresses learned from the login server</strong></summary>

The browser opens a local WebSocket at `/udp`. The gateway forwards datagrams to permitted IPv4 addresses and can resolve hostnames with DNS. The [server choice API](NATIVE-HTTP-API.md#server-selection) reports `blocked` for addresses awaiting approval and `refused` for those you cannot approve.

When you select a server, `SWG_UDP_ALLOW` limits the choice and any automatic or manual approvals. It accepts up to 32 unique canonical IPv4 addresses or ranges from `/16` to `/32`. Invalid entries prevent startup.

The [server reply handler](../lib/server-named.js) can learn up to eight game addresses from the selected login server’s replies.

- A private game address requires a private or loopback login server.
- A loopback game address requires a loopback login server.
- An address expires 30 seconds after the last session that learned it or received a reply from it closes.

The default [relay limits](NATIVE-HTTP-API.md#bounds-opcodes-and-error-semantics) are 64 sessions, 64 peers per session and `MAX_FRAGMENTS = 128` per WebSocket message.

</details>

## Request checks

For **Invalid or expired page token**, reload the start page and check the server fields. Each token lets you select or approve an address once within ten minutes.

For `403 origin`, reopen the printed IPv4 loopback address. A `localhost` bookmark can fail because the gateway checks the exact host and port. See the [API error guide](NATIVE-HTTP-API.md#error-responses).

<details>
<summary><strong>Required headers by request type</strong></summary>

| Check | Requirement |
| --- | --- |
| HTTP host | Exact `127.0.0.1:<port>` and no duplicate raw `Host` header field (else `400`) |
| Native requests | Both socket addresses must be `127.0.0.1`. When present, `Origin` must match the local origin and `Sec-Fetch-Site` must be `same-origin`. |
| Setup POSTs | Exact local `Origin`, `Content-Type: application/json` and `Sec-Fetch-Site: same-origin` when supplied |
| `/udp` upgrade | Exact `Host` and `Origin`, `sec-websocket-version: 13` |
| Native GET headers | At most one each of `Range`, `X-SWG-Boot` and `X-SWG-Archive` |

The `/native/` page and, when enabled, the exact `/native/multi.html` host also accept `Sec-Fetch-Site: none` or a top-level GET navigation from another site without an `Origin` header. These exceptions do not extend to scripts, styles or game files.

</details>

### Isolation headers

For missing cross-origin isolation, inspect the [headers](../lib/native-app.js) on `/native/` at the printed port. The start page at `/` uses a different policy. Use GET because HEAD returns `405`.

```sh
curl -sS -D - -o /dev/null http://127.0.0.1:8787/native/
```

Shared WebAssembly memory requires cross-origin isolation. Check for `200`, `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`.

<details>
<summary><strong>Expected response headers and content security policy</strong></summary>

| Header | Expected on active native routes |
| --- | --- |
| `Cross-Origin-Opener-Policy` | `same-origin` |
| `Cross-Origin-Embedder-Policy` | `require-corp` |
| `Cross-Origin-Resource-Policy` | `same-origin` |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `no-referrer` |
| `Cache-Control` | `private, no-store` except for compiled app files |

The native Content Security Policy defaults to `'none'`. Scripts, workers, images and styles come from this origin. `'wasm-unsafe-eval'` permits WebAssembly compilation. Connections stay on this origin or the gateway’s loopback WebSocket port. The policy blocks form submissions, base URLs and embedded objects. Framing is blocked by default.

Some loading screens use models from the selected installation. The gateway accepts a fixed set of model names and renders those models in a worker. After a minute without a model request, it releases the worker and its archive index.

On the shared gateway, only two successful HTML responses change the framing policy. The exact host `/native/multi.html` adds `frame-src 'self'` and still cannot be framed. Only the exact child `/native/?sharedGpu=1` allows `frame-ancestors 'self'`. Boot also checks that its direct parent is the top-level host on this origin. Extra query parameters do not grant framing permissions.

</details>

## Gateway file access

### Build directory

Keep unrelated scripts outside the build directory. At startup, the gateway records eligible top-level `.mjs`, `.js` and `.wasm` filenames. It checks static resources against their allowed directory. On `409` during a rebuild, finish the build and restart the gateway.

### Archive IDs

**Switching folders can leave old IDs usable.** The gateway retains up to 16,384 older IDs for unchanged files. Reads stop when no game folder is selected.

The [archive protocol](NATIVE-HTTP-API.md#archive-protocol-nativearchive) requires an opaque ID and an explicit range of up to 512 KiB. The reader checks file identity before and after disk reads.

<details>
<summary><strong>Optional archive checks</strong></summary>

`indices.json` stays on the gateway. A malformed file prevents startup. `npm run web` uses the list for diagnostics. Manifest projection for a pinned catalog includes optional `sha256` from validated `fileSha256`. Matching a prefix alone cannot verify an entire archive.

</details>

### `OWN` built-in route map (`lib/native-app.js`)

The `OWN` map reserves 21 routes. Files in the build directory cannot replace these [built-in assets](../public/native/). The seven **Shared only** routes require a dedicated gateway (`npm run web:multi` or `SWG_NATIVE_SHARED_GPU=1`). The ordinary gateway returns `404` for valid same-origin GET requests to those routes.

<details>
<summary><strong>All 21 reserved routes and their source files</strong></summary>

| Route | File in `public/native/` | Gateway |
| --- | --- | --- |
| `/native/multi.html` | `multi.html` | Shared only |
| `/native/native-audio-zones.mjs` | `audio-zones.mjs` | Both |
| `/native/native-boot.mjs` | `boot.mjs` | Both |
| `/native/native-frustum-hiz-cull.mjs` | `frustum-hiz-cull.mjs` | Both |
| `/native/native-haptics.mjs` | `haptics.mjs` | Both |
| `/native/native-multi-host.mjs` | `multi-host.mjs` | Shared only |
| `/native/native-multi.css` | `multi.css` | Shared only |
| `/native/native-opfs-import.mjs` | `opfs-import.mjs` | Both |
| `/native/native-perf.mjs` | `perf.mjs` | Both |
| `/native/native-profile-import.mjs` | `profile-import.mjs` | Both |
| `/native/native-render-graph-slots.mjs` | `render-graph-slots.mjs` | Both |
| `/native/native-render-graph-v3.mjs` | `render-graph-v3.mjs` | Both |
| `/native/native-render-graph-v4.mjs` | `render-graph-v4.mjs` | Both |
| `/native/native-screenshots.mjs` | `screenshots.mjs` | Both |
| `/native/native-shared-gl-pool.mjs` | `shared-gl-pool.mjs` | Shared only |
| `/native/native-shared-gl-state.mjs` | `shared-gl-state.mjs` | Shared only |
| `/native/native-shared-gl-storage.mjs` | `shared-gl-storage.mjs` | Shared only |
| `/native/native-shared-gl.mjs` | `shared-gl.mjs` | Shared only |
| `/native/native-stock.mjs` | `stock.mjs` | Both |
| `/native/native-user-files.mjs` | `user-files.mjs` | Both |
| `/native/native.css` | `native.css` | Both |

</details>

## Isolation tests

During [a live session](TESTING-AND-BENCH.md#in-game-tests), confirm the selected installation, galaxy and active character. With multiple clients, switch focus before giving each character a different action. Verify each action on the server. If input reaches the wrong character, end the check, log out and record the sequence without account details.

---

[← Gateway API](NATIVE-HTTP-API.md) · [Contents](README.md) · [Shaders →](../native/graphics/webgl/README.md)
