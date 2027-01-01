# Check which Outpost features a build could load

Use this inventory before targeting a Web Client build. It checks the physical files for each feature, so you can tell whether an older client has the HUD hooks but lacks the newer text-size hooks. **A candidate still needs a matching gateway, game installation and live verification.**

## Compare local outputs

From `web-client` with Node.js 24 or later, select the folders containing your own `SwgClient.mjs` and `SwgClient.wasm`. Both files in a folder should come from the same link.

```sh
node outpost/studio/surface.mjs inspect native-app native-app-multi
node outpost/studio/surface.mjs inspect native-app-multi --mode multi --present draw --json
```

Each numbered result follows argument order. Omit the second directory if you only built one mode. The default `--mode auto` follows each loader independently. Use `--mode solo` or `--mode multi` to check a specific intended launch. The default display is `draw`. Solo can also use `--present canvas`. Multi requires `draw` and explicit shared GPU mode at the gateway.

The inventory targets **Source edition**. The files cannot identify the selected game folder, gateway settings or edition. Historical launches cannot activate these profiles.

## Read a result

Start with the file hashes, shared Memory64 result and graphics mode. If a common prerequisite fails, every feature is incomplete. Then review each feature independently. A build can remain a HUD candidate even when it lacks typography.

| Check | Required evidence |
| --- | --- |
| Memory | The [gateway width reader](../../lib/native-width.js) recognizes the shared 64-bit `env.memory` import within its 128 KiB prefix. An unconfirmed result can also mean an unfamiliar binary layout. |
| Mode | Multi needs `_swg_shared_gpu_abi` in the loader and the corresponding function in Wasm. Solo needs that marker absent from both. A loader that still contains `SWG_SHARED_GPU_PAGE_ONLY` anywhere in the file needs the final canvas rewrite. Every capability remains incomplete until that step finishes. |
| All profiles | The [browser bootstrap](../../public/native/boot.mjs) needs `_swg_archive_add`, `_swg_archive_seal`, `_swg_archive_count`, `_malloc` and `_free`. |
| `web.hud/1` | `_swg_hud_set_v1` and `_swg_hud_status_v1` |
| `web.palette/1` | `_swg_palette_set_v1` and `_swg_palette_status_v1` |
| `web.accent/1` | The palette pair above. The resolver folds the accent into the exact selected palette release. |
| `web.painting/1` | `_swg_painting_set_v1` and `_swg_painting_status_v1`. The installed gallery texture still needs its own check. |
| `web.typography/1` | The HUD pair plus `_swg_typography_set_v1` and `_swg_typography_status_v1`. The pinned HUD must provide vitals. See [native sizing and fallback](Typography.md). |
| Seven [presentation settings](Client-adapters.md) | `_swg_presentation_set_v1` and `_swg_presentation_status_v1` |
| Eight [resource settings](Resource-settings.md) | `_swg_resources_set_v1` and `_swg_resources_status_v1` |
| Optional [galaxy admission](Required-assets.md) | `_swg_admission_set_v1` and `_swg_admission_status_v1` |

The [gateway](../../lib/native-app.js) checks literal names in the first 16 MiB of the loader. The inventory also checks the Wasm export kind for each corresponding name, removing the leading underscore used by Emscripten. For example, `_swg_hud_set_v1` needs the Wasm function `swg_hud_set_v1`. Text alone could occur in comments or unused code. A different toolchain that aliases exports can produce an incomplete result. Check that the two files came from one current build before rebuilding.

## Share the evidence

`--json` prints `outpost.build-inventory/1` to standard output. Match `builds[].input` to the argument number. Each readable file has a byte count and full SHA-256 digest. Compare both digests with a known build record when available. The report includes only the expected symbol names and omits paths, unrelated exports, file contents and environment settings.

- `loader.literals` lists the expected names found in the scanned prefix. `wasm.exports` gives their binary names and observed kinds, including `missing`.
- `issues` explains shared blockers. `archiveAdapter` and each feature’s `symbols` separate missing loader text from missing Wasm functions. A null list means that file could not be inspected. An empty list means the relevant names were present.
- `extension.status` checks the family revision entry point for each of the 15 newer settings. Custom values need the matching revision in the running client.
- `admission.status` checks the separate client file gate. A personal profile does not require an enrolled galaxy. For an enrolled release, check this field and approve the exact `buildSha256` for each intended mode.
- Exit **0** means every requested build is a candidate for all 20 personal interfaces. Extended settings and admission have separate results. Exit **2** means at least one result is incomplete, including an unreadable input. Exit **1** indicates invalid arguments or a command failure.

This report grants no authority to activate or publish a project. It cannot prove origin, establish that the files were linked together, check runtime signatures or status values, certify compatibility or demonstrate an effect in play. It carries no profile settings and the gateway does not consume it.

## Inspection limits

Supply one to four local directories, inspected sequentially. Each input path is limited to 4096 bytes and each directory to 4096 entries. Choose a direct directory with exact filenames and no symbolic or additional hard links to either file. The loader limit is 32 MiB and the Wasm limit is 256 MiB. File identities are checked before and after reading. If a build changes during inspection, finish the link and inspect again.

Node compiles the Wasm bytes for static export metadata without instantiating the module, resolving its imports or running its code. An unsupported WebAssembly feature can prevent inspection. The command reads the loader as bytes, leaves the game and profile library untouched and makes no network requests.
