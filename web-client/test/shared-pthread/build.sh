#!/usr/bin/env bash
# Isolated fixture only. No client build, gateway, archive or application.
set -euo pipefail
umask 077
here=$(cd -- "$(dirname -- "$0")" && pwd -P)
case "${1:-}" in
  --modules-only) exec bash "$here/modules.sh" ;;
  '') ;;
  *) printf '%s\n' 'Usage: bash build.sh [--modules-only]' >&2; exit 2 ;;
esac
base=${B:-"$(git -C "$here" rev-parse --show-toplevel)"}
sdk=${EMSDK:-"$HOME/emsdk"}
draw=$base/native/graphics/webgl/draw
frame=$base/native/platform/wasm/frame
tool=$sdk/upstream/emscripten
[[ $(<"$tool/emscripten-version.txt") == '"7.0.5"' ]]
stage=$(mktemp -d -- "$here/build.XXXXXXXX")
trap 'python3 -I -B -c "import pathlib,shutil,sys; p=pathlib.Path(sys.argv[1]); assert p.parent==pathlib.Path(sys.argv[2]) and p.name.startswith(\"build.\"); shutil.rmtree(p)" "$stage" "$here"' EXIT
mkdir -p "$stage/tmp" "$stage/out" "$stage/emscripten" "$here/site/test"
export TMPDIR="$stage/tmp" PYTHONDONTWRITEBYTECODE=1 EMCC_CORES=2 BINARYEN_CORES=2
export EM_CONFIG="$sdk/.emscripten" EM_CACHE="$stage/emscripten/cache" EM_PORTS="$stage/ports"
export NODE_COMPILE_CACHE="$stage/node-cache" PATH="$sdk/upstream/bin:$stage/emscripten:$PATH"
rsync -a --exclude '/test/' --exclude '/.git/' --exclude '/cache/sysroot/lib/wasm32-emscripten/' \
  --exclude '/cache/node_compile_cache/' --exclude '*/__pycache__/' "$tool/" "$stage/emscripten/"
(
  cd "$base"
  sha256sum native/graphics/webgl/draw/{SharedGlCommands.h,SharedScene.h,PresentBridge.inc,SharedPresent.inc,State.inc,HiddenPause.inc,FrameGate.h} \
    native/platform/wasm/frame/{FrameYield.cpp,library_swg_frame.js,swg_frame_pre.js}
) > "$stage/out/headers.sha256"
(cd "$here" && sha256sum commands.cpp idle.inc build.sh) > "$stage/out/source.sha256"
cd "$stage/out"
# Keep the game dependencies out of this synthetic module while exercising
# the exact marker operations, hidden gate and copy fallback from State.inc.
python3 -I -B - "$draw/State.inc" <<'PY'
from pathlib import Path
import sys
state=Path(sys.argv[1]).read_text()
begin=state.index('namespace Web {\n#ifdef SWG_TRANSFER_PRESENT\n')
begin=state.index('\n',state.index('#ifdef',begin))+1
end=state.index('#include "HiddenPause.inc"', begin)+len('#include "HiddenPause.inc"')
copy=state.index('static void hiddenSync(){',end)
stop=state.index('\n}',copy)+2
Path('probe-gate.inc').write_text(state[begin:end]+'\n'+state[copy:stop]+'\n')
PY
python3 -B "$stage/emscripten/em++.py" -std=c++17 -O2 -pthread -DSWG_SHARED_GPU=1 -DSWG_DIRECT_PRESENT=1 \
  -I"$draw" -I"$stage/out" -m64 -sSTACK_SIZE=1MB -sDEFAULT_PTHREAD_STACK_SIZE=1MB -sINITIAL_MEMORY=48MB \
  -sMAXIMUM_MEMORY=256MB -sALLOW_MEMORY_GROWTH=1 -sPROXY_TO_PTHREAD=1 -sPTHREAD_POOL_SIZE=1 \
  -sPTHREAD_POOL_SIZE_STRICT=1 -sALLOW_BLOCKING_ON_MAIN_THREAD=0 -sINVOKE_RUN=0 \
  -sMIN_WEBGL_VERSION=2 -sMAX_WEBGL_VERSION=2 -sMODULARIZE=1 -sEXPORT_NAME=GlThreadProof \
  -sENVIRONMENT=web,worker -sEXPORTED_RUNTIME_METHODS=callMain,PThread,HEAPU8 -sEXIT_RUNTIME=0 \
  -sJSPI=1 --js-library "$frame/library_swg_frame.js" --pre-js "$frame/swg_frame_pre.js" \
  "$frame/FrameYield.cpp" "$here/commands.cpp" -o commands.mjs
(cd "$base" && sha256sum --check "$stage/out/headers.sha256")
(cd "$here" && sha256sum --check "$stage/out/source.sha256")
node --check commands.mjs
sha256sum commands.* > commands.sha256
cat headers.sha256 commands.sha256
cp -- commands.* headers.sha256 source.sha256 "$here/site/test/"
cd "$here"
bash modules.sh
