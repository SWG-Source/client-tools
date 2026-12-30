# Web Client build

[Toolchain](#toolchain) · [First build](#first-build) · [Run](#launch-verification) · [Rebuilds](#rebuilds) · [Troubleshooting](#build-failures)

On **Linux or WSL2**, build the C++ client and start the local gateway. You can check both before you choose an SWG installation. Already have `SwgClient.mjs` and `SwgClient.wasm`? [Start the gateway](#launch-verification).

## Local build from a Windows checkout

Use a Git clone. Keep the checkout separate from your game directory. Install Windows Node.js 24 or newer with npm and Python 3.10 or newer. In the default WSL2 distribution, install the [Linux tools](#toolchain) and activate Emscripten 7.0.5 at `~/emsdk`. If the SDK lives elsewhere, set `SWG_WEB_EMSDK` to its Linux path. Windows users can keep the checkout on NTFS.

From the repository root in Windows, check the tools and compile Solo.

```bat
python web-client\tools\build_web.py --check
python web-client\tools\build_web.py
```

To build both Solo and Multi in one run, use `python web-client\tools\build_web.py --multi` for the second command. On Linux, use `python3 web-client/tools/build_web.py` with the same switches. The helper uses eight jobs by default. Set `JOBS` to a smaller positive integer on machines with limited memory.

The helper compiles the committed web sources in a fresh, case-sensitive Linux directory. It checks the tracked files before building and again before installation. Git preserves the shell script permissions. Changes in untracked files are excluded. For active development with uncommitted edits, use the direct [npm build](#first-build) in Linux instead. Downloading an archive of the repository omits the Git information used by the helper.

The first run needs access to the locked npm dependency and the four source libraries verified by the build. Stop the local gateway before replacing an active build. The helper stages the checked browser files and npm dependencies before replacing the previous local files. The results live in `web-client/native-app/`, optionally `web-client/native-app-multi/`, and `web-client/node_modules/`. Keep these generated directories local.

### Launch your local build on Windows

From `web-client`, start **Start Win64 Web Client.cmd** for Solo or **Start Win64 Web Multi.cmd** for Multi. These shortcuts use Node from PATH on a clean checkout. Neither launches the native Windows executable. The browser and native game use the same patched game files. Keep the gateway on this computer.

A saved game folder takes priority over `SWG_CLIENT`. Otherwise the launcher can detect a single valid `SWG Native Win64` installation in the default location. A custom install or multiple matches can be selected on the start page. Run **Stop Web Client.cmd** before changing modes, changing `SWG_WEB_PORT`, or rebuilding. Stop acts only on the gateway started by this copy.

## Toolchain

Use Bash on a case-sensitive Linux filesystem that supports symbolic links. Keep whitespace out of the paths to the checkout and SDK.

> [!TIP]
> On Windows, run the commands inside WSL2. Keep the checkout and SDK in your Linux home directory.

### Required tools

Install Git, curl, GNU build tools and **Python 3.10+** with matching libclang and `clang.cindex` bindings. On Ubuntu, use the system packages.

```bash
sudo apt update
sudo apt install build-essential ca-certificates curl git python3 python3-clang libclang-dev \
  coreutils diffutils findutils gawk grep gzip sed tar util-linux xz-utils
```

The build requires **Emscripten 7.0.5**. Its Linux SDK includes Node.js 24+ and npm.

```bash
git clone --depth 1 https://github.com/emscripten-core/emsdk.git "$HOME/emsdk"
"$HOME/emsdk/emsdk" install 7.0.5
"$HOME/emsdk/emsdk" activate 7.0.5
```

### Shell environment

Adjust the first line for your SDK. The second puts its Node, npm and LLVM tools first on your path.

```bash
source "$HOME/emsdk/emsdk_env.sh"
export PATH="$(dirname "$EMSDK_NODE"):$EMSDK/upstream/bin:$PATH"
node --version
npm --version
emcc --version
command -v llvm-nm
python3 -c 'from clang.cindex import Index; Index.create()'
```

Check for Node 24 or newer, Emscripten 7.0.5 and an `llvm-nm` path under the SDK. The Python command should finish silently.

## First build

Use the same Bash window you used to [activate the SDK](#shell-environment). Keep the source folder separate from the SWG installation you play with.

The steps below build a single client. For several games in one tab, use the [multiple-client build](../docs/MULTI.md#build-and-launch) after installing the tools.

### 1. Open the checkout

If your checkout already contains `web-client/server.js`, stay on that branch. Open `web-client/` and skip to [Check the setup](#2-check-the-setup). The build restores header aliases in its Linux overlay so Windows can check out one spelling of each header.

For a standalone checkout of the `web-client` branch, use sparse checkout to download just the Web Client and the repository’s top-level files.

```bash
git clone --branch web-client --single-branch --filter=blob:none --sparse \
  https://github.com/SWG-Source/client-tools.git "$HOME/swg-web-client"
cd "$HOME/swg-web-client"
git sparse-checkout set web-client
cd web-client
```

Run the following npm commands from `$HOME/swg-web-client/web-client`. In a new terminal, use `cd "$HOME/swg-web-client/web-client"` to return here.

### 2. Check the setup

Install the packages for the start page, then check the compiler, source files and output paths. The extra `--` passes `--check` through npm to the build script.

```bash
npm ci --ignore-scripts
npm run build:web -- --check
```

With the default settings, look for `SWG Web Client build tools ready for native-app. Using 8 jobs.`

If you see [a setup error](#setup-and-source-files), fix it and repeat the check. This step leaves the C++ files uncompiled.

### 3. Compile the client

The first build downloads four libraries. To use fewer compiler processes, set `JOBS` on the command line, for example `JOBS=4 npm run build:web`.

```bash
npm run build:web
```

**Wait for `Built native-app.`** The earlier `PUBLISHED` message means the libraries are ready. The graphics build and final link still have to finish.

The last two checksums identify the files you’ll use together.

- `native-app/SwgClient.mjs` starts the runtime and loads the game.
- `native-app/SwgClient.wasm` contains the compiled client and renderer.

If the command stops before printing both checksums, [find the first failure](#build-failures). An earlier build may still be in `native-app/`.

## Launch verification

Start the gateway in `web-client/`. Keep this terminal open.

```bash
npm run web
```

In Chrome or Edge, open the link beside **SWG Web Client**, usually `http://127.0.0.1:8787/`. [Choose your game folder](../docs/PLAYING.md#game-files) and [sign in](../docs/PLAYING.md#server-and-sign-in). The second link, **Native client**, opens `/native/` with the current selection.

<details>
<summary><strong>Gateway test without game files</strong></summary>

Open a second terminal, [activate the SDK](#shell-environment) and return to `web-client/`. Use the port printed beside **SWG Web Client**.

```bash
npm run native:diag -- --port 8787
```

`result: ok` means the gateway answered both [diagnostic requests](../docs/TOOLS-CLI-REFERENCE.md#gateway-diagnostics). Expect `ready=false` until you select an installation. This check can’t tell you whether the game renders or your account can sign in.

Run `npm test` for repository checks. The build also [tests the Memory64 XML parser](third_party/check-libxml2-wasm64.sh). Both work without game files.

</details>

<details>
<summary><strong>Custom build directory</strong></summary>

Pass the directory containing the two output files directly to the gateway.

```bash
node server.js --native-app "/path/to/app"
```

Use this command in place of `npm run web`, which already sets `--native-app`.

</details>

![Reuse the two build files for new game folders, servers or settings. Rebuild both files after changes to C++, headers, the renderer or linked JavaScript.](../docs/assets/build-pair.svg)

## Rebuilds

| What changed | What to run |
| --- | --- |
| Game folder or server | [Choose the installation and server](../docs/PLAYING.md#game-files) on the start page. Reuse the compiled files. |
| [Browser startup code](../public/native/boot.mjs) | Log out, then reload the page. |
| [Gateway](../server.js) or [route registration](../lib/native-app.js) | Stop the gateway with `Ctrl+C` and restart it with `npm run web`. |
| C++, headers, renderer or [JavaScript linked into the client](platform/wasm/winsock/library_swg_winsock.js) | Stop the gateway. Run `npm run build:web`, wait for `Built native-app.` and restart the gateway. |

To test [shader translation](graphics/webgl/README.md) separately, run `bash native/graphics/webgl/tests/classic_vertex_test.sh` with a host C++14 compiler. Installing `glslangValidator` adds GLSL checks.

### Source selection

For matching paths, the [overlay script](overlay.sh) prefers `native/patches/`, then `native/platform/`, then `native/source/`.

After a build, follow the `native/src/` link for [Transform.cpp](patches/engine/shared/library/sharedMath/src/shared/Transform.cpp).

```bash
readlink -f native/src/engine/shared/library/sharedMath/src/shared/Transform.cpp
```

Edit the file this command identifies under `native/patches/`. The base copy in `native/source/` has no effect while the patch exists.

### Renderer-only build

After a successful build, [compile the renderer archives](graphics/webgl/README.md#wasm64-libraries) with the same headers and flags. Expect two `OK` lines for the archives in `native/build64/renderer-check/`. The playable files stay untouched. Rebuild the Web Client to test in the browser.

## Build artifacts

To reproduce a build, start from a fresh checkout of the same commit. The [build command](build-web.mjs) clears inherited `SWG_*` settings. Paths below are relative to `native/`.

1. The [download script](third_party/fetch-third-party.sh) verifies SHA-256 digests in `third_party/dl/` for miniaudio 0.11.23, PCRE 4.1, libxml2 2.6.7 and FFmpeg 8.1.4.
2. The [source snapshot](freeze64.sh) copies patches, platform files, STLport headers and flags into `.src-trees/wasm64-*/`. Base files stay linked to the checkout, so wait for the build to finish before editing them.
3. The [library build](build-all.sh) checks source records and [64-bit formats](check-format64.sh). Inspect `build/current64/BUILDINFO` for the result. The library and [graphics](build-graphics-set.sh) checksums are in `build/current64/MANIFEST.sha256` and `build64/graphics/MANIFEST.sha256`.
4. The [linker](app/build-app.sh) rejects unresolved symbols. The [build script](build-web.sh) checks the loader syntax and validates the shared Memory64 module in a staging directory before replacing the output files.

## Build failures

Look for the first error. Other libraries can keep compiling after one fails, and `native-app/` may still contain files from a previous build.

### Setup and source files

| Message or symptom | What to try |
| --- | --- |
| Wrong SDK or Node version | Repeat [the shell setup](#shell-environment). Check `command -v emcc` and `command -v node`. |
| Python or libclang error | Check `command -v python3`. Leave any virtual environment that hides the system bindings. |
| `incomplete checkout` | Restore the named source file. |
| `JOBS must be a positive integer` | Run `unset JOBS` to restore the default of eight. |
| `unexpected output` | Check that `native-app/` is a real directory and its output files are regular files. The build refuses symlinks. |
| `another SWG Web Client build is running here` | Wait for the other build in this checkout to finish. |
| `freeze refused` | Move the listed `.orig`, `.rej` or `*~` files outside `native/platform/` and `native/patches/`. |

### Download and extraction errors

For `sha256 mismatch`, check the URL and hash in the [fetch script](third_party/fetch-third-party.sh). The next build downloads the file again. To retry PCRE alone, wait for the build to stop and run this command.

```bash
bash native/third_party/fetch-third-party.sh pcre
```

`ok pcre (pcre-4.1.tar.gz)` confirms the archive hash. The script skips existing extraction directories, even incomplete ones. If unpacking stopped early, move `native/third_party/pcre-4.1/` aside and repeat the command. Keep the verified archive in `native/third_party/dl/`.

### Compiler and linker logs

| Failure | Where to look |
| --- | --- |
| Library marked `FAILED` | Find the library’s `FAILED` file under `native/build64/log/`. Read the `.err` file for the listed source in the same directory. |
| Graphics compilation | Look under `native/build64/graphics/obj/` for the failing library and its `.err` files. |
| libxml2 | Read `configure.log` or `make.log` in `native/build64/gen/libxml2/`. |
| `format gate failed` | Start with `native/build64/format-gate/scan.out`. For libclang errors, check `long64/hits.txt.errors` or `npos32-ast/hits.txt.errors` there. |
| Linking or release checks | Read `link.log` or `release-strings.txt` in `native/app/build64/app/`. |

If the build finished but the game won’t start, see [launch troubleshooting](../docs/NATIVE.md#troubleshooting).

## Platform replacements

The Web Client uses WebGL 2, a UDP relay, miniaudio with Web Audio, FFmpeg for Bink movies and its own visibility code. See [excluded dependencies](HELD.md).

## Credits

The [audio replacement](replacement/clientAudio/) and FFmpeg playback build on Heron’s work in SWG-Source/client-tools (`feature/win32-audio`). The [visibility code](platform/sdk-replacements/visibility/) adapts Russ Andrews’ scene traversal from the same project (`feature/win32-release-candidate`, `ba8a0ed3`).

## Licences

See the [third-party notices](../THIRD-PARTY-NOTICES.txt) and the [STLport licence](stlport/README). Keep the original headers and notices in derived source files.

---

[← Before you start](../docs/GETTING-STARTED.md) · [Contents](../docs/README.md) · [Play →](../docs/PLAYING.md)
