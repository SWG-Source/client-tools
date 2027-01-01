# Required client files

A galaxy operator can pin the **expanded bytes** of a required client resource. The local [required file reader](../../outpost/required-assets.mjs) checks the copy that would win in the selected Web Client installation. A matching file inside a lower archive cannot satisfy a requirement when a different copy takes precedence.

The gateway verifies the signed release. The file reader inspects the local installation without mounting, copying or repairing it. The native client checks the actual mounted bytes before login. Access to the galaxy remains a server decision.

## Start an enrolled client

1. Confirm the issuer's public key, galaxy, sequence, release digest and numeric login endpoint independently with the operator. Use [Studio enrollment](../../outpost/studio/operations.mjs) to verify the signed requirements and save a private local enrollment. Keep that file outside the game and web folders.
2. Start the gateway from the Web Client directory with `node server.js --native-app BUILD --outpost-enrollment FILE`. Replace `BUILD` with the approved link directory and `FILE` with the local enrollment. Add `--shared-gpu` for the approved Multi link. The gateway accepts either a space or an equals sign before the enrollment filename.
3. Choose the matching Source installation and login server on the start page. The resolved IP, port and any separately allowed connection address must match the enrollment. Verify personal projects in Mods, then launch. The file check can take time on a large installation.
4. Restart the gateway with the intended file if the enrollment changes. A running gateway will refuse new launches after replacement or removal. Omitting the flag starts the ordinary client without galaxy requirements.

The approved build digest binds the exact loader and Wasm bytes to Solo or Multi. The browser also checks each required interface on the loaded module, including individual presentation and resource slots. Required capabilities describe what the build supports. They do not select a personal project.

Use the public key and release details from the trusted operator. The `--root` argument takes the full **release** digest. The nested file inventory has a separate digest that Studio verifies internally. Replace the uppercase arguments below and use a new output filename in a private directory.

```sh
node outpost/studio/operations.mjs enroll --requirements REQUIREMENTS_JSON --public-key ISSUER_PEM \
  --galaxy GALAXY_ID --sequence RELEASE_NUMBER --root RELEASE_SHA256 \
  --ip LOGIN_IP --port LOGIN_PORT --out ENROLLMENT_FILE
```

### A separate connection server

If the operator gives you a separate numeric connection address, verify it independently and supply `--connection-ip ADDRESS` when creating your local enrollment with Studio. It is optional. The gateway uses a distinct enrolled address only when you select the exact enrolled login IP and port. The existing secondary-address restrictions and any operator allow-list still apply. If the policy refuses the address, check it with the operator.

An explicit second address limits this selection to the login and connection addresses. Without a separate pin, the usual server-announced address checks still apply. A listing, web page or query cannot set or replace an enrolled connection address. To change it, update your private enrollment and restart the gateway.

## Calling the reader

Use the selected absolute game folder and the same in-memory settings map and [archive catalog](../../lib/player-archives.js) used for this launch. A verified requirements document already contains member objects. A raw [asset declaration](../../public/outpost/operations/world.mjs) uses strings that Studio converts with `assetMember` before signing.

```js
const report = await inspectRequiredAssets({
  folder, settings, mounts, members: document.assets.members, sku: document.assets.sku
});
```

Only `report.ok === true` means that every requested member matched. Check the current selection, settings, ordered mounts, SKU, build and release again before admission. Discard a result after any change. When checking another installation or launch, request a fresh result.

## Reading results

The reader returns one record per requested virtual name in input order. It can include a provider type (`loose`, `tre` or `toc`), byte count, measured SHA-256 and a fixed reason code. Reports omit local paths, archive names, settings and file contents.

| State | Meaning | Next step |
| --- | --- | --- |
| `matching` | The effective member has the exact length and digest. | Keep the selection unchanged through admission. |
| `different` | The winning length or digest differs. A size mismatch stops before reading the payload. | Check the selected game version and higher priority overrides. |
| `missing` | No eligible copy exists, or a TREE deletion hides lower copies. | Check the required SKU and patch level. |
| `ambiguous` | A winning archive alias or TOC path has competing entries. | Resolve duplicate names and scan again. |
| `unchecked` | The source changed, a layout was unsupported, or a bounded read could not complete. | Review the reason and retry after fixing the cause. |

## Supported lookup order

1. The [shared file resolver](../../lib/player-search.js) walks configuration includes in place. It preserves repeated assignments and restores the calling section after each include. The gateway, compatibility view and admission reader use the same active layers. The compatibility worker applies the selected server and sign-in mode in memory before resolving paths. Selecting a server moves `login.cfg` to the end of `client.cfg`. This can change which archive wins a tie. The file fingerprint still covers the original settings on disk.
2. [ClientMain](../../native/patches/game/client/application/SwgClient/src/win32/ClientMain.cpp) translates the local feature bits into installed SKUs. All enabled expansions participate, even when a mod only requires the base game. A nonzero mask includes base SKU 0. A zero mask selects legacy unnumbered keys alone.
3. Higher priority wins. A tie favors the later enabled SKU, then TOCs over TREs over directories, then the last declaration within that group. This follows [TreeFile insertion](../../native/source/engine/shared/library/sharedFile/src/shared/TreeFile.cpp). The ordinary root precedes these layers. The Web Client can flatten an extra directory only when it wins over every mounted archive. A directory behind an archive, an incomplete traversal or an ambiguous folder name blocks a positive required-file result. Check the reported path and native configuration before proceeding.
4. The [index reader](../../public/outpost/tools/tre-format.mjs) supports TREE 0004 and 0005 and TOC 0001. A TOC may address a TREE 0006 container in the gateway catalog. A TOC entry with zero length or offset falls through. A TREE deletion stops the search.
5. The reader independently resolves the gateway inventory at both ends. Stock archive links can point to another local library when the gateway resolves the same canonical files. A TOC name selects an existing catalog member. It cannot supply a disk path. [Stamped range reads](../../lib/native-archive-handles.js) verify file identity during payload hashing.

The [Old Flurry ship kit](Galaxy-files.md) uses paths including `appearance/collision/razor_crest_bridge.flr`, `clientdata/ship/client_shared_player_razor_crest.cdf`, `cockpit/razor_crest.iff` and `misc/object_template_crc_string_table.iff`. The same lookup supports WAV members under `sample/`. Check the winning archive and any loose overrides before issuing a release.

## Reasons to retry or stop

- `busy` or `timeout` means another check is active or the five-minute read window elapsed. Retry once the installation is idle.
- `sku-missing` means the installation lacks a required expansion. `sku-settings` means the reader could not interpret a feature setting. Check the installation and configuration with the operator.
- `mounts-changed`, `source-changed` or `request-changed` requires a fresh selection and scan. Finish any patching first.
- `search-settings`, `search-path`, `include-order` or `preload` means the reader cannot prove the native winner. Custom absolute and cache priorities, unsupported include syntax and individually preloaded requested names stay unchecked.
- `index-unreadable`, `index-layout`, `toc-members`, `toc-range` or `member-unreadable` calls for checking the archive set. A failed higher layer never authorizes a fallback.

A scan accepts up to 1,024 unique pins of at most 512 MiB each and a combined 8 GiB. It streams payloads in chunks of at most 1 MiB and checks decoded lengths. It visits at most 128 distinct active indexes and 1,500,000 combined records. The gateway catalog can contain up to 512 archive files, including TOC containers. One worker handles a scan so directory traversal and hashing stay off the gateway packet loop.

## Final check before login

For an enrolled launch, the [gateway](../../outpost/admission.mjs) pins the selected release and [browser startup](../../public/native/boot.mjs) stages the approved list once. An ordinary launch without a list skips native verification. A missing gate on a required launch, an invalid list or a failed native check stops startup. Fix the cause and reload the client to make a new selection.

The [native gate](../../native/app/src/WasmAdmission.cpp) seals its private copy before startup. Immediately after shared file setup, [ClientMain](../../native/patches/game/client/application/SwgClient/src/win32/ClientMain.cpp) checks the SKU mask used to mount the game, counting the base SKU even in legacy mode. It opens each name through TreeFile before initializing networking, login or personal resource recipes. The gate never changes a search path, grants access, extracts files or sends file contents to the galaxy.

The gate compares exact expanded length and SHA-256 using one 64 KiB hashing buffer. For a compressed file it takes the compressed bytes from the selected handle and uses the game's bundled zlib to reject short, malformed or trailing data. TreeFile can still hold the whole compressed member in memory. A requested one-use preload is refused to preserve the game's first read.

An exact overlap with a known personal presentation target stops this launch, even if the installed bytes match. This includes the two gallery texture targets, snowball icons, stars shader, ornament or cap detail, wave animation, music flourish effects and backpack opening sample. The check covers named targets only. It cannot infer indirect effects of arbitrary shared dependencies or detect later changes after verification.

An enrolled browser receives an opaque catalog digest in `X-SWG-Catalog`. It returns that digest with the requirement request and the last selection check before staging. The gateway compares the current archives and loose files against that snapshot. The browser waits for native status `2` before acknowledging any personal profile. A later first-use failure is reported in the affected view.

### Native interface

`swg_admission_set_v1(pointer, length)` accepts one copy before main and returns `1` on success. Memory64 exposes the pointer to JavaScript as a Number. A second attempt before the startup seal rejects the selection. A later call cannot change a sealed decision. Both Solo and Multi use the same layout.

| Section | Layout in order |
| --- | --- |
| Header | Four ASCII bytes `OPG1`, one SKU mask byte with bit 0 set and only bits 0–3 permitted, one zero byte, unsigned 16-bit member count. |
| Each member | Unsigned 16-bit name length, unsigned 32-bit expanded byte count, 32 raw SHA-256 bytes, lowercase ASCII virtual name with no terminator. |

Integers are little-endian. Include 1–1,024 names, each at most 259 bytes, in strictly increasing ASCII order. Use the reader's allowed roots and extensions. Empty segments, extra dots, backslashes, embedded zeros and trailing packet bytes are rejected. The same member and total limits apply.

| `swg_admission_status_v1()` | Meaning and next step |
| --- | --- |
| `0` | No staged list. An enrolled launch must stage its list. |
| `1` | Staged or checking. Wait for verification. |
| `2` | This startup verified the selected members. Login and server policy still apply. |
| `-1` | Invalid or duplicate staging. Reload with one valid selection. |
| `-2` | A required SKU is unavailable. Check the selected installation and expansion settings. |
| `-3` | A personal target overlaps a required member. Disable the conflicting profile entry. |
| `-4` | A member is unavailable or preloaded. Review installation and preload settings. |
| `-5` | Length or digest differs. Check the patch level and winning path. |
| `-6` | Reading, decompression or allocation failed. Check local resources and file integrity. |

The [build inventory](../../outpost/studio/surface.mjs) reports `build.admission` separately from the 20 personal capabilities. Its `candidate` status establishes only static loader and Wasm symbol evidence with the expected build mode. An absent gate leaves the personal capability count and inventory exit code unchanged.
