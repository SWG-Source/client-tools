#!/usr/bin/env bash
# Build SWG Web Client from this checkout. No SWG installation is
# needed until the gateway asks for a folder. Run on Linux or under WSL2.
set -euo pipefail
cd "$(dirname "$0")"
root=$(pwd -P)
die() { echo "build:web: $*" >&2; exit 2; }

# A shell variable from another job must never change the public build.
unset SWG_SHARED_GPU SWG_APP_OUT SWG_APP_WEB
check_only=0
suffix=
for arg in "$@"; do
  case "$arg" in
    --check) [[ $check_only = 0 ]] || die "duplicate --check"; check_only=1 ;;
    --shared-gpu) [[ -z $suffix ]] || die "duplicate --shared-gpu"; suffix=-multi; export SWG_SHARED_GPU=1 ;;
    *) die "unknown argument $arg" ;;
  esac
done
output=native-app$suffix
dest=$(dirname "$root")/$output
[[ -n ${JOBS:-} && -n ${EMSDK:-} ]] || die "use npm run build:web"
[[ -f $EMSDK/emsdk_env.sh ]] || die "set EMSDK to the activated Emscripten 7.0.5 SDK directory"
EMSDK=$(cd "$EMSDK" && pwd -P)
# The compiler reads some legacy flags as space-separated words.
[[ ! "$root$EMSDK" =~ [[:space:]] ]] || die "use checkout and SDK paths without whitespace"
for tool in awk curl diff find flock grep gzip make md5sum node python3 realpath sed sha256sum tar xargs xz; do
  command -v "$tool" >/dev/null || die "install $tool"
done
python3 -c 'import sys; assert sys.version_info >= (3,10); import clang.cindex as ci; ci.Index.create()' ||
  die "the format check needs Python 3.10+ with matching libclang and clang.cindex bindings"
[[ -x $EMSDK/upstream/emscripten/emcc && -f $EMSDK/upstream/emscripten/emscripten-version.txt ]] ||
  die "activate Emscripten 7.0.5 in EMSDK"
grep -Fxq '"7.0.5"' "$EMSDK/upstream/emscripten/emscripten-version.txt" ||
  die "this build uses Emscripten 7.0.5 (see native/README.md)"
for file in tools/wasm64-audit/{scan.sh,printf-long64.py} source/game/client/application/SwgClient/src/win32/WinMain.cpp graphics/webgl/draw/WebGL.cpp; do
  [[ -s $file ]] || die "incomplete checkout, missing native/$file"
done

# Never replace a link, a user-selected game directory, or any unrelated file.
check_output() {
  [[ ! -L $dest ]] || die "$output must be a real directory"
  [[ -e $dest ]] || return 0
  [[ -d $dest ]] || die "$output must be a directory"
  for file in "$dest"/SwgClient.{wasm,mjs}; do
    [[ ! -L $file && ( ! -e $file || -f $file ) ]] || die "unexpected output $file"
  done
}
check_output
[[ -z $suffix || -s app/page-canvas.py ]] || die "missing native/app/page-canvas.py"
echo "SWG Web Client build tools ready for $output. Using $JOBS jobs."
[[ $check_only = 0 ]] || exit 0

# Old development settings can point at a different tree, skip a check, or
# select a link-only graphics stub. The Web Client build always starts here.
unset CORE EXTRA EXTRA_OBJ_SOURCES GRAPHICS_STUB HELPER_LIBS PROPOSED \
  PROFILING_FUNCS DUP_OK SCAN_LIBS LIBDIR
export SWG_PORT_ROOT="$root" SWG_WASM64=1 SWG_JSPI=1 SWG_FORMAT_GATE=1 SWG_RELEASE_STRINGS_GATE=1 REBUILD=1
export EMCC_CORES="$JOBS" BINARYEN_CORES="$JOBS"
exec 8>.classic.lock
flock -n 8 || die "another SWG Web Client build is running here"
mkdir -p build64/tmp
export TMPDIR="$root/build64/tmp"
./third_party/fetch-third-party.sh miniaudio pcre libxml2 ffmpeg8
./third_party/build-ffmpeg8.sh

./freeze64.sh | tee build64/web-freeze.log
SWG_SRC_TREE=$(awk '/ frozen: / {print $1}' build64/web-freeze.log)
[[ -f $SWG_SRC_TREE/FLAGS.sh ]] || die "no frozen compiler flags"
export SWG_SRC_TREE
./build-all.sh
export SWG_SET
SWG_SET=$(realpath build/current64)
grep -Fxq "tree=${SWG_SRC_TREE##*/}" "$SWG_SET/BUILDINFO" || die "unexpected library set"
grep -Fxq 'format gate: passed' "$SWG_SET/BUILDINFO" || die "format check did not pass"
(cd "$SWG_SET" && sha256sum --quiet -c MANIFEST.sha256)
[[ -s $SWG_SET/libxml2.a ]] || die "missing libxml2.a in the selected library set"
export TERRAIN_SET="$root/build64/graphics$suffix"
export SWG_APP_OUT="$root/app/build64/app$suffix"
[[ ! -L $TERRAIN_SET && ! -L $SWG_APP_OUT ]] || die "graphics and app directories must not be links"
./build-graphics-set.sh "$TERRAIN_SET"
(cd "$TERRAIN_SET" && sha256sum --quiet -c MANIFEST.sha256)

# Link into a new directory so a failed build leaves the last good pair alone.
stage=$(mktemp -d "$root/build64/web$suffix.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
SWG_APP_WEB="$stage" ./app/build-app.sh
[[ -s $stage/SwgClient.wasm && -s $stage/SwgClient.mjs ]] || die "incomplete link"
node --check "$stage/SwgClient.mjs"
node --input-type=module - "$stage/SwgClient.wasm" "$stage/SwgClient.mjs" "${SWG_SHARED_GPU:-0}" <<'NODE'
import { readFileSync } from 'node:fs';
import { importsSharedMemory64 } from '../lib/native-width.js';
const bytes = readFileSync(process.argv[2]);
if (!importsSharedMemory64(bytes) || !WebAssembly.validate(bytes)) throw Error('Expected a valid, threaded Memory64 client');
const multi = process.argv[4] === '1';
const glue = readFileSync(process.argv[3], 'utf8');
if (glue.includes('_swg_shared_gpu_abi') !== multi) throw Error('Mismatched Web Client renderer and page bindings');
if (multi) {
  const symbols = WebAssembly.Module.exports(new WebAssembly.Module(bytes));
  if (!symbols.some(x => x.kind === 'function' && x.name === 'swg_shared_gpu_abi')) {
    throw Error('Missing shared GPU WebAssembly export');
  }
}
NODE
check_output
mkdir -p "$dest"
mv -fT "$stage/SwgClient.wasm" "$dest/SwgClient.wasm"
mv -fT "$stage/SwgClient.mjs" "$dest/SwgClient.mjs"
(cd "$dest" && sha256sum SwgClient.{mjs,wasm})
if [[ -n $suffix ]]; then
  echo "Built $output for the shared GPU host."
else
  echo "Built native-app. Start the gateway with npm run web, then choose your SWG folder on the start page."
fi
