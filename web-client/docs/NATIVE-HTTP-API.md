# Web Client gateway API

Use [`GET /native/status.json`](#gateway-status) to check readiness. Without a launch ID, `GET /native/config.json` can replace the active snapshot.

[Session setup](#session-setup) · [Inspect a launch](#launch-snapshot) · [Read game files](#archive-protocol-nativearchive) · [Look up an error](#error-responses) · [Relay](#websocket-udp-relay-udp) · [Diagnostics](#optional-diagnostics)

## Gateway status

After [building the Web Client](../native/README.md#first-build), run `npm run web` from `web-client/`. In a second terminal, use the printed port (`8787` unless you set `SWG_WEB_PORT`).

```sh
curl -fsS http://127.0.0.1:8787/api/target
curl -fsS http://127.0.0.1:8787/native/status.json
```

| Result | Next step |
| --- | --- |
| `GET /api/target` omits `native` | Set the build directory. Otherwise `/native/` and its subroutes return `404`. |
| `native` is `/native/` | Use the ordinary client. |
| `native` is `/native/multi.html` and `sharedGpu` is `true` | Use **Open multiple clients** and sign in inside each client. |
| `GET /native/status.json` reports `ready=false` | Choose the installation containing `client.cfg` on the [start page](PLAYING.md). |
| `ready=true` and `archivesConfigured=true` | [Read the manifest](#get-nativearchivemanifest) to check the files. These flags confirm only folder selection and archive service availability. |

Status also includes `edition`, `entry`, `present`, `cfgs`, `args`, `profileNamespace` and `udp`. The shared gateway adds `sharedGpu: true` to status, even before folder selection. Keep paths, addresses and raw responses private.

<details>
<summary>Build directory</summary>

`npm run web` serves `SwgClient.mjs` and `SwgClient.wasm` from `native-app/`. Change the [build directory](#compiled-client-files-nativeapp-file) with `node server.js --native-app <dir>`. Without the flag, `node server.js` reads `SWG_NATIVE_APP`. In [shared graphics mode](ARCHITECTURE-64BIT.md#shared-graphics-mode), the server defaults to `native-app-multi/` if neither is set. Choose the game installation on the start page.

</details>

## Session setup

`GET /` serves the start page. Its setup POSTs require the exact loopback origin, `Content-Type: application/json` and at most 2 KiB per request body. See [request checks](SECURITY-ISOLATION.md#request-checks).

### Game folder

Send one `action` to `POST /api/game-files`.

| Action | Purpose | Additional field |
| --- | --- | --- |
| `status` | Inspect the selection | None |
| `choose` | Open the Windows picker | None |
| `browse` | List folders | Absolute `folder` path, or an empty string for Windows drives |
| `use` | Select an installation | Absolute `folder` path |
| `recheck` | Retry the choice or reload the saved folder | None |

**Check `folder`, `issue` and `missing` even on `200`.** A failed selection can leave the previous folder active with `ready=true`. While a shared relay session is active, `status` and `browse` remain available. The gateway rejects `choose`, `use` and `recheck` with `409 inWorld`.

### Server selection

Read `GET /api/select-server`. When `selected` is `null`, the game uses the installation’s login settings. If sign-in stalls, inspect `blocked` and any `refused` reason. Leave the game before switching servers. Switching invalidates the snapshot.

On a shared gateway, a second launcher can reuse the same server and port during play, or confirm an already empty selection. This needs a fresh token and leaves the existing session and approvals intact. A change during play returns `409 inWorld`.

<details>
<summary>Address selection</summary>

The start page issues a single-use `token` valid for ten minutes. Use `nextToken` for the next change. Reload `/` after `403 token`.

- **Set** the server with `POST /api/select-server`. Include `token` and a `target` containing `host` and UDP `port` (1–65,535).
- **Clear** the selection with `token` and `clear` set to `true` on the same endpoint. The ordinary sign-in form leaves the selection active when both server fields are blank. **Open multiple clients** submits a clear request when both fields are blank.
- **Approve** a game address with `POST /api/allow-server`. Include `token` and a `host` matching `blocked.ip`. Approval replaces `connectionIp`. On `409 noBlockedServer`, recheck `blocked`.

A selection has `host`, `ip`, `port` and optional `named` and `connectionIp` fields. The relay can also learn game addresses from [server replies](SECURITY-ISOLATION.md#allowed-server-addresses).

</details>

### Sign in

For an ordinary client with an account name, the start page sends `username` and `password` to `POST /api/native-sign-in` and opens `/native/#sign-in`. Keep credentials out of URLs and logs.

Each sign-in replaces the previous one. The game can collect it once within **five minutes** by posting `{"take":true}` to the same endpoint. This clears the pending sign-in. Missing, expired or previously collected credentials yield `{}`.

On the shared gateway, sign in inside each game client. The start page hides the account fields. A valid `POST /api/native-sign-in` returns `404` on this gateway, including requests to collect credentials. The gateway [filters automatic login settings](SECURITY-ISOLATION.md#shared-client-profiles) from their launch files.

## Launch snapshot

`GET /native` redirects to `/native/` with `308`. The [boot module](../public/native/boot.mjs) uses a `bootId` to detect changes during startup.

![Poll status.json. Probe config.json with X-SWG-Boot before profile restore and startup. Reload if bootId is missing or any launch field differs, even on HTTP 200.](assets/gateway-snapshot.svg)

1. **Start** with `GET /native/config.json` without `X-SWG-Boot`. Save the `bootId`. With no folder selected, expect `{"ready":false,"edition":null,"profileNamespace":null}`.
2. **Load** the [manifest](#get-nativearchivemanifest), entry script, WebAssembly module and [settings](#configuration). Send `X-SWG-Boot` with that ID on the manifest and settings requests.
3. **Confirm** with `GET /native/config.json` and `X-SWG-Boot` before profile restoration and again before game startup. Neither probe commits a launch.

**A `200` probe can omit `bootId`.** Reload if the ID is missing or any [launch field](../public/native/boot.mjs#L661-L668) differs.

<details>
<summary>Launch fields</summary>

| Field | Type | Meaning |
| --- | --- | --- |
| `ready`, `archives` | booleans | Folder selected and archive service enabled |
| `edition`, `profileNamespace` | strings | `source` and the [folder profile](SECURITY-ISOLATION.md#startup-files-and-browser-profiles) for `npm run web` |
| `entry`, `present` | strings | `SwgClient.mjs` and `draw` by default |
| `cfgs`, `args` | string arrays | Settings filenames and arguments. `args` defaults to `["--"]`. |
| `udp` | URL | `ws://127.0.0.1:<port>/udp` |
| `bootId` | 32 lowercase hex digits | ID of the committed launch, omitted on a mismatch |
| `memory64` | optional `true` | Shared 64-bit memory detected |
| `sharedGpu` | optional `true` | Dedicated gateway, included on ready launches and ready probes |
| `selectedServer` | optional object | Resolved IPv4 address in `host` and UDP `port` |
| `udpAllow` | optional list | Configured ranges or selected and approved `/32` addresses |

The [fingerprint](../lib/native-app.js#L998-L1003) covers `[profileNamespace, args, wasmStamp, …]`, server choice and settings names and hashes. `wasmStamp` is null unless the gateway detects shared 64-bit memory. A change gives the next launch a new `bootId`. The initial response can include `X-SWG-Entry-Tag` for the entry script.

</details>

### Configuration

`GET /native/cfg/<name>` returns text. Choose a name from `cfgs`. Send `X-SWG-Boot` for the launch copy or omit it for current settings. A server choice can add or replace `login.cfg` in memory.

| Request | Result |
| --- | --- |
| No `Range` | `200` with the whole file |
| `bytes=a-b`, `bytes=a-` or `bytes=-n` | `206` with `Content-Range`, clipped to the file length |
| Missing file | `404` |
| Missing selection or launch ID mismatch | `409` |
| Invalid or unsatisfiable range | `416` with `Content-Range: bytes */<length>` |

## Archive protocol (`/native/archive/*`)

Both requests require `X-SWG-Archive: range-v1`. A missing or incorrect value returns an empty `403`.

### `GET /native/archive/manifest`

Send `X-SWG-Boot` during launch. Omit `Range`. For a separate folder check, print only the HTTP status.

```sh
curl -sS -o /dev/null -w '%{http_code}\n' \
  -H 'X-SWG-Archive: range-v1' http://127.0.0.1:8787/native/archive/manifest
```

On `409`, omit `-o /dev/null` to inspect the error locally. On `200`, find IDs in `files` for archives or `playerFiles` for [loose resources](SECURITY-ISOLATION.md#loose-game-resources). Loose files override matching archive members.

<details>
<summary>Manifest format and limits</summary>

This example uses invented names and IDs.

```json
{
  "version": 1,
  "edition": "source",
  "files": [
    {
      "name": "sample.tre",
      "id": "0123456789abcdef0123456789abcdef",
      "bytes": 4096,
      "priority": 8
    }
  ],
  "playerFiles": [
    {
      "name": "texture/sample.dds",
      "id": "123456789abcdef0123456789abcdef0",
      "bytes": 512
    }
  ]
}
```

- `files` lists 1–512 archives of 36–2,147,483,647 bytes each. `priority` is 0–99 for direct mounts and `null` for indirect entries. The gateway reads tables of contents up to 16 MiB.
- Use a flat lowercase `.tre` or `.toc` name. Its stem can contain 1–91 letters, digits, underscores, dots or hyphens. Start with a letter, digit or underscore. Consecutive dots are invalid.
- `playerFiles` appears only for eligible loose resources. IDs are unique across both lists.
- The optional `X-SWG-Game-Files` header carries URI-encoded JSON with local diagnostics, up to 20 names per list.

</details>

### `GET /native/archive/<id>`

Send the manifest’s **opaque ID** and one inclusive `Range` of 1–524,288 bytes. Specify both offsets within the file. The first 36 bytes span offsets 0–35.

```http
GET /native/archive/0123456789abcdef0123456789abcdef HTTP/1.1
Host: 127.0.0.1:8787
X-SWG-Archive: range-v1
Range: bytes=0-35
```

Expect these headers followed by the 36 bytes.

```http
HTTP/1.1 206 Partial Content
Content-Type: application/octet-stream
Accept-Ranges: bytes
Content-Range: bytes 0-35/4096
Content-Length: 36
```

Byte reads identify the file version by ID. Only launch checks, settings and the manifest use `X-SWG-Boot`. See [when old IDs still work](performance/asset-streaming.md#gateway-restarts).

## Error responses

Check the route, status and body together, especially for `403` and `409`.

| Response | Next step |
| --- | --- |
| `400 invalid` | Check the body and remove duplicate headers. |
| `403 origin` | Use the printed address and port. For setup POSTs, check `Origin` and `Content-Type`. |
| Empty `403` on an archive request | Set `X-SWG-Archive` to `range-v1`. |
| `404` for an ID | Fetch the manifest again for current IDs. |
| `405 method` | Use GET on native routes except `POST /native/perf`. |
| `409 gameFiles` or `409 selection` | Confirm the folder, select **Check again** and reload. |
| `409 archives` or `409 damaged` | Check the names in `missing`, when present, against the installed files and server patches. |
| `409 noMounts` | Check the archive paths and priorities in `client.cfg` and its includes. |
| `409 busy` or `409 inWorld` | Wait for the pending operation or leave the game before switching servers. |
| Empty `409` | Reload after a folder or file change. For the manifest, check `X-SWG-Boot`. |
| `416` | Omit `Range` on the manifest. On archive reads, specify both offsets and request at most 512 KiB. |

## WebSocket UDP relay (`/udp`)

### Upgrade handshake

Open the launch’s `udp` URL. The [relay](../lib/udp-relay.js) checks the exact `/udp` path, loopback peer, matching `Host` and `Origin`, and `Sec-Fetch-Site: same-origin` when supplied. Success returns `101`.

Use GET over HTTP/1.1 or later with upgrade headers and `Sec-WebSocket-Version: 13`. Duplicate raw `Host` header fields fail with `400`. Failures include `400 Bad Request`, `403 Forbidden`, `404 Not Found` and, when all 64 default sessions are occupied, `503 Service Unavailable`.

### Binary frame format

Each binary message carries one UDP datagram. The browser masks outgoing frames. The six-byte header identifies the destination on send and the source on receive.

| Byte offsets | Value |
| --- | --- |
| 0–3 | IPv4 address in network order |
| 4–5 | Unsigned 16-bit port in network order |
| 6 onward | Up to 65,507 payload bytes |

### Bounds, opcodes and error semantics

The relay drops malformed datagrams, disallowed destinations and replies from unknown senders. Idle sessions close after five minutes.

| Close code | Cause |
| --- | --- |
| `1002` | Invalid framing or `> 128` fragments |
| `1007` | Invalid UTF-8 close reason |
| `1009` | Message over 65,513 bytes including the header |

<details>
<summary>Relay limits and reconnection</summary>

Each session tracks up to 64 peers. The outbound UDP queue holds up to 4,096 datagrams or 4 MiB, whichever comes first. The WebSocket write limit is 4 MiB.

The shim reserves `0.0.0.0:0` for local control messages.

- `SWG-LIVE/1` enables policy replies. `SWG-ASK/1` requests a verdict.
- `SWG-VERDICT/1` reports the decision. `SWG-ICMP/1` reports an unreachable port.
- `SWG-TERM/1` registers a termination datagram of at most 512 bytes.
- After an abnormal disconnect, `SWG-RESUME/1` can recover the same socket within two seconds. Log out in game for a normal shutdown.

</details>

## Optional diagnostics

### Connection diagnostics

1. **Check connection** (`POST /api/check`) contacts the login server outside the game relay without account details. Success includes `latencyMs`.
2. **Compare traffic** with `GET /native/udp-stats.json` before and during sign-in. Inspect `activeSessions`, `droppedPackets` and `rejectedOrigins`. Browser traffic increments `packetsIn` and `bytesIn`. Replies increment `packetsOut` and `bytesOut`. Byte counts exclude the six-byte header.
3. **Check DNS** with `GET /native/resolve?name=<host>`. One name of up to 253 characters returns up to eight permitted IPv4 addresses. Lookups time out after three seconds. Expect `400` for invalid input, `404` for no usable answer and `429` for a busy resolver.

### Performance logs

Open `/native/?perf=1` for [frame recording](NATIVE-MODULES.md#frame-diagnostics). `POST /native/perf` accepts JSON with a 16-digit lowercase hexadecimal `id` and a `lines` array. Limit each request to 600 records and 256 KiB. The gateway skips unsupported records even on `204`. A full log returns `507`.

`--native-coverage <watch.json>` enables local coverage reporting without adding routes. See [local data handling](SECURITY-ISOLATION.md#local-data).

## Compiled client files (`/native/<app-file>`)

| Request | Status | Response |
| --- | --- | --- |
| `GET /native/<app-file>` | `200`, `403`, `404`, `405`, `409` or `304` | JavaScript or WebAssembly with an `ETag` |

**Restart the gateway after replacing a build.** It records eligible names at startup. A change during opening or hashing can return `409 { "error": "changed" }`.

A matching `If-None-Match` returns `304`. The exact `?v=<tag>` on the entry script allows five minutes of private caching. Other compiled files require revalidation.

## Built-in assets (`OWN`)

[Built-in assets](../public/native/) take precedence over files in the build directory. See [module exports](NATIVE-MODULES.md).

Only the dedicated gateway (`npm run web:multi` or `SWG_NATIVE_SHARED_GPU=1`) serves the seven **Shared only** routes. On an ordinary gateway, valid same-origin GET requests for these assets and for `/native/?sharedGpu=1` return `404`. A same-named build file cannot override that response.

Open `/native/multi.html` without a query or fragment. The host loads `/native/?sharedGpu=1` in a same-origin frame. A host query such as `?v=1` returns `404`. A child URL with extra parameters can return the game page with framing blocked. See the [framing policy](SECURITY-ISOLATION.md#isolation-headers).

<details>
<summary>URLs, source files and content types</summary>

| Route | Source | `Content-Type` | Gateway |
| --- | --- | --- | --- |
| `/native/multi.html` | [multi.html](../public/native/multi.html) | `text/html; charset=utf-8` | Shared only |
| `/native/native-audio-zones.mjs` | [audio-zones.mjs](../public/native/audio-zones.mjs) | `text/javascript` | Both |
| `/native/native-boot.mjs` | [boot.mjs](../public/native/boot.mjs) | `text/javascript` | Both |
| `/native/native-frustum-hiz-cull.mjs` | [frustum-hiz-cull.mjs](../public/native/frustum-hiz-cull.mjs) | `text/javascript` | Both |
| `/native/native-haptics.mjs` | [haptics.mjs](../public/native/haptics.mjs) | `text/javascript` | Both |
| `/native/native-multi-host.mjs` | [multi-host.mjs](../public/native/multi-host.mjs) | `text/javascript` | Shared only |
| `/native/native-multi.css` | [multi.css](../public/native/multi.css) | `text/css` | Shared only |
| `/native/native-opfs-import.mjs` | [opfs-import.mjs](../public/native/opfs-import.mjs) | `text/javascript` | Both |
| `/native/native-perf.mjs` | [perf.mjs](../public/native/perf.mjs) | `text/javascript` | Both |
| `/native/native-profile-import.mjs` | [profile-import.mjs](../public/native/profile-import.mjs) | `text/javascript` | Both |
| `/native/native-render-graph-slots.mjs` | [render-graph-slots.mjs](../public/native/render-graph-slots.mjs) | `text/javascript` | Both |
| `/native/native-render-graph-v3.mjs` | [render-graph-v3.mjs](../public/native/render-graph-v3.mjs) | `text/javascript` | Both |
| `/native/native-render-graph-v4.mjs` | [render-graph-v4.mjs](../public/native/render-graph-v4.mjs) | `text/javascript` | Both |
| `/native/native-screenshots.mjs` | [screenshots.mjs](../public/native/screenshots.mjs) | `text/javascript` | Both |
| `/native/native-shared-gl-pool.mjs` | [shared-gl-pool.mjs](../public/native/shared-gl-pool.mjs) | `text/javascript` | Shared only |
| `/native/native-shared-gl-state.mjs` | [shared-gl-state.mjs](../public/native/shared-gl-state.mjs) | `text/javascript` | Shared only |
| `/native/native-shared-gl-storage.mjs` | [shared-gl-storage.mjs](../public/native/shared-gl-storage.mjs) | `text/javascript` | Shared only |
| `/native/native-shared-gl.mjs` | [shared-gl.mjs](../public/native/shared-gl.mjs) | `text/javascript` | Shared only |
| `/native/native-stock.mjs` | [stock.mjs](../public/native/stock.mjs) | `text/javascript` | Both |
| `/native/native-user-files.mjs` | [user-files.mjs](../public/native/user-files.mjs) | `text/javascript` | Both |
| `/native/native.css` | [native.css](../public/native/native.css) | `text/css` | Both |

</details>

The notice routes `/native/THIRD-PARTY-NOTICES.txt` and `/native/COPYING.LGPLv2.1` use the build directory first and fall back to the repository if the files are absent.

## Optional reference files

`npm run web` follows the installation’s settings. It can report differences against a private [optional `indices.json` file](TOOLS-CLI-REFERENCE.md#archive-list-generation) of 1–524,288 bytes. A malformed file prevents startup.

<details>
<summary>Archive entries and hashes</summary>

Each pin specifies a name, size in bytes, priority, `stock` or `source` role, `head` length up to 16 MiB and `sha256` of that prefix. It can include `indexHash` for an index up to 8 MiB and optional `fileSha256` 64 lowercase hex digits long.

An embedded gateway using a pinned catalog takes the manifest’s optional `sha256` from `fileSha256`. A prefix check alone cannot verify the whole file. Live folder scans omit the digest.

</details>

## API tests

During a [live game session](TESTING-AND-BENCH.md#in-game-tests), check the [gateway](../server.js), [native routes](../lib/native-app.js) and [relay](../lib/udp-relay.js) against the active installation and galaxy. Use the browser’s Network panel to locate an unsuccessful request. Confirm the resulting action in the world through the server before reporting success.

---

[← Browser modules](NATIVE-MODULES.md) · [Contents](README.md) · [Isolation →](SECURITY-ISOLATION.md)
