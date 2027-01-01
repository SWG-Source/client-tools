#!/usr/bin/env bash
# build-app.sh: the wasm SwgClient (win32 worker). Compiles the unchanged SwgClient
# win32 sources (WinMain, ClientMain, FirstSwgClient) plus the client pieces not yet in
# a published set, and links them with build/current and the graphics/terrain set.
# Output: app/web/SwgClient.mjs (+ .wasm). Missing libraries are left undefined
# (-sERROR_ON_UNDEFINED_SYMBOLS=0): a call into one aborts with "missing function".
#   EXTRA_OBJ_SOURCES="a.cpp b.cpp"  more translation units (until they are in a set)
set -eo pipefail
EMSDK_QUIET=1 source "${EMSDK:-$HOME/emsdk}/emsdk_env.sh"
source ${SWG_PORT_ROOT}/flags.sh
SET=$(readlink -f $M/build/current || true)
T=${TERRAIN_SET:-}
OUT=$M/app/build/app; WEB=$M/app/web
FFP=$M/third_party/prefix-ffmpeg8; MAXMEM=4GB; W64LINK=""
# wasm64 (SWG_WASM64=1; Memory64): the build/current64 set, FFmpeg prefix-ffmpeg8-w64, outputs app/build64/app and
# app/web64. Graphics: TERRAIN_SET=<build-graphics-set.sh output> (and HELPER_LIBS), or GRAPHICS_STUB=<archive> to link the
# link-only stub (not runnable for graphics). The heap limit is Chrome's Memory64 maximum (16 GiB), not 4 GiB.
# SIGNATURE_CONVERSIONS: the page/boot code calls these exports with Number pointers, as on wasm32.
if [ "${SWG_WASM64:-0}" = 1 ]; then
  [ -n "${GRAPHICS_STUB:-}" ] || [ -n "${TERRAIN_SET:-}" ] || {
    echo "build-app: stopped: no graphics set. Run npm run build:web, or set TERRAIN_SET to the output of build-graphics-set.sh." >&2
    exit 2
  }
  [ -d "${SWG_SET:-$M/build/current64}" ] || { echo "build-app: stopped: no published archive set (${SWG_SET:-build/current64}); run build-all.sh first" >&2; exit 2; }
  SET=$(readlink -f ${SWG_SET:-$M/build/current64}); OUT=${SWG_APP_OUT:-$M/app/build64/app}; WEB=${SWG_APP_WEB:-$M/app/web64}   # SWG_SET=<sets64 dir>: link a given set (with its tree as SWG_SRC_TREE)
  FFP=$M/third_party/prefix-ffmpeg8-w64; MAXMEM=16GB
  W64LINK="-sSIGNATURE_CONVERSIONS=swg_archive_add:_pp_,swg_painting_set_v1:_p_,swg_presentation_set_v1:__p_,swg_resources_set_v1:__p_,swg_admission_set_v1:_p_,swg_win32_set_command_line:_p,swg_win32_set_identity:_ppp,swg_win32_pump_diag:p"
fi
# The page owns the shared WebGL2 context. The renderer uses a typed
# command queue and keeps the application on its existing pthread.
canvas_transfer='-sOFFSCREENCANVASES_TO_PTHREAD=#draw'
gpu_exports=
case ${SWG_SHARED_GPU:-0} in
  0) ;;
  1)
    [[ ${SWG_WASM64:-0} = 1 && ${SWG_JSPI:-1} = 1 && ${SWG_GL_NUMBERS:-on} = on &&
       -z ${GRAPHICS_STUB:-} && -z ${HELPER_LIBS:-} && -z ${DUP_OK:-} ]] ||
      { echo "shared GPU needs the threaded wasm64 renderer, JSPI and standard GL numbering" >&2; exit 2; }
    OUT=${SWG_APP_OUT:-$M/app/build64/app-multi}
    WEB=${SWG_APP_WEB:-$M/app/web64-multi}
    [[ $(realpath -m "$WEB") != "$(realpath -m "$M/../native-app")" &&
       $(realpath -m "$WEB") != "$(realpath -m "$M/app/web64")" &&
       $(realpath -m "$OUT") != "$(realpath -m "$M/app/build64/app")" ]] ||
      { echo "shared GPU needs its own output directories" >&2; exit 2; }
    SWG_RELEASE_STRINGS_GATE=1
    # Keep the SDK's proxy-main -1 sentinel branch. page-canvas.py empties
    # the list there, leaving #draw under the page's control.
    canvas_transfer='-sOFFSCREENCANVASES_TO_PTHREAD=SWG_SHARED_GPU_PAGE_ONLY'
    gpu_exports=,_swg_shared_gpu_abi ;;
  *) echo "expected SWG_SHARED_GPU=0 or 1" >&2; exit 2 ;;
esac
mkdir -p $OUT/obj $WEB
export TMPDIR=$OUT/tmp; mkdir -p $TMPDIR

A=$R/game/client/application/SwgClient
AI=$(cd $A/build/win32 && for d in $(cat includePaths.rsp); do p=$(realpath -m $d); [[ $p == */src/win32 ]] && p=${p%win32}linux; [[ $p == *stlport* ]] && continue; [ -d $p ] && echo -n "-I$p "; done; true)
APPINC="-I$M/app/include $AI -I$A/src/shared -I$A/src/win32 -I$R/nextgen"

srcs="$A/src/win32/WinMain.cpp $A/src/win32/ClientMain.cpp $A/src/win32/FirstSwgClient.cpp"
srcs="$srcs $M/app/src/WinMainStartup.cpp $M/app/src/WasmPainting.cpp $M/app/src/WasmResources.cpp $M/app/src/WasmAdmission.cpp"
[ -f $R/wasm/glue/SwgGlueNumbers.cpp ] && srcs="$srcs $R/wasm/glue/SwgGlueNumbers.cpp"   # plain numbers instead of BigInts for the busiest calls
# Everything else comes from the published set. clientDirectInput is taken
# from the set once it is published there, else from build/lib (build-all.sh).
DI_LIB=$SET/clientDirectInput.a; [ -e $DI_LIB ] || DI_LIB=$SWG_BLD/lib/clientDirectInput.a
srcs="$srcs ${EXTRA_OBJ_SOURCES:-}"
# SWG_JSPI (default 1; 0 = off): the game may pause once a picture (picture shown straight from the game's thread, wasm/frame). Needs the
# renderer built with the same value (graphics/webgl/build.sh: -DSWG_DIRECT_PRESENT). The pre-js keeps the same file loading in browsers that cannot pause.
JSPI_LINK=""
if [ "${SWG_JSPI:-1}" = 1 ]; then
  srcs="$srcs $R/wasm/frame/FrameYield.cpp"
  JSPI_LINK="-sJSPI=1 --js-library $R/wasm/frame/library_swg_frame.js --pre-js $R/wasm/frame/swg_frame_pre.js"
fi

objs=""
for f in $srcs; do
  o=$OUT/obj/$(echo ${f#$R/} | tr / _).o
  objs="$objs $o"
  inc="-include $R/wasm/win32/include/win32api/WasmCrtNames.h $APPINC $INC"
  case "$f" in
    "$M/app/src/WasmPainting.cpp"|"$M/app/src/WasmResources.cpp") inc="$inc -I$FFP/include" ;;
    "$M/app/src/WasmAdmission.cpp") inc="-I$R/external/3rd/library/zlib-1.2.3 $inc -I$FFP/include" ;;
  esac
  if [ ! -e $o ] || [ $f -nt $o ] || [ "${REBUILD:-0}" = 1 ]; then
    echo "cc ${f#$R/}"
    em++ $CXXFLAGS -O2 -DNDEBUG $inc -c $f -o $o
  fi
done

# The graphics and terrain set, its WebGL and shader helper archives, and our visibility library (build-visibility.sh).
HELPER_LIBS=${HELPER_LIBS:-"$T/screen1/libswg_webgl.a $T/shader1/libswg_shader.a $T/visibility/libswgvisibility.a"}
GFX_LIBS="$T/clientGraphics.a $T/clientTerrain.a $T/sharedTerrain.a $T/clientTextureRenderer.a $T/clientParticle.a $HELPER_LIBS"
[ -n "${GRAPHICS_STUB:-}" ] && GFX_LIBS="$GRAPHICS_STUB"
libs="$SET/*.a $DI_LIB $GFX_LIBS \
 $(for l in avformat avcodec swscale swresample avutil; do echo -n "$FFP/lib/lib$l.a "; done)"
# Native SwgClient has no /STACK: 1 MiB for the main thread (STACK_SIZE is the proxied
# main's stack) and for CreateThread(0) threads. Threads the client starts: proxied main,
# File (FileStreamerThread), AsynchronousLoader, Clock recalibration, miniaudio's job
# thread(s); ffmpeg keeps thread_count 1. The pool prewarms them; the pool is not strict,
# so any further thread still gets a worker (never a failed pthread_create).
# Audio: clientAudio's GameAudio renders through an AudioWorklet (Web Audio exists only on the browser main thread,
# and main runs on a pthread); -sAUDIO_WORKLET/-sWASM_WORKERS add the worklet runtime (NOTES-audio.md).

echo "link -> $WEB/SwgClient.mjs (set $(basename $SET), ${GRAPHICS_STUB:+GRAPHICS STUB $GRAPHICS_STUB (not runnable for graphics), }terrain set $(basename $T))"
SWG_RESOLVE_LINK_FLAGS='-sERROR_ON_UNDEFINED_SYMBOLS=0 -sWARN_ON_UNDEFINED_SYMBOLS=1 -Wl,--unresolved-symbols=ignore-all'
if [ "${SWG_WASM64:-0}" = 1 ] && [ "${SWG_RELEASE_STRINGS_GATE:-0}" = 1 ]; then
  SWG_RESOLVE_LINK_FLAGS='-sERROR_ON_UNDEFINED_SYMBOLS=1 -sWARN_ON_UNDEFINED_SYMBOLS=1'
fi
em++ $LDFLAGS -O2 $objs -Wl,--start-group $libs -Wl,--end-group \
  -Wl,-Map=$OUT/link.map,--error-limit=0 ${DUP_OK:+-Wl,--allow-multiple-definition} \
  $SWG_RESOLVE_LINK_FLAGS \
  -sMIN_WEBGL_VERSION=2 -sMAX_WEBGL_VERSION=2 -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 \
  -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=256MB -sMAXIMUM_MEMORY=$MAXMEM $W64LINK $SWG_CRT_WRAP \
  -sMODULARIZE=1 -sEXPORT_NAME=SwgClient -sENVIRONMENT=web,worker \
  -sPROXY_TO_PTHREAD=1 -sPTHREAD_POOL_SIZE=${SWG_THREAD_POOL:-23} -sPTHREAD_POOL_SIZE_STRICT=0 -sALLOW_BLOCKING_ON_MAIN_THREAD=0 -sINVOKE_RUN=0 \
  ${SWG_APP_LINK:--sAUDIO_WORKLET=1 -sWASM_WORKERS=1 -Wl,--undefined=swg_gameaudio_webaudio} \
  -sOFFSCREENCANVAS_SUPPORT=1 -Wl,--undefined=swg_imm32_get_proc ${PROFILING_FUNCS:+--profiling-funcs} "$canvas_transfer" -sEXIT_RUNTIME=1 \
  -sFORCE_FILESYSTEM=1 -lidbfs.js $JSPI_LINK \
  --js-library $R/wasm/win32/js/library_swg_win32.js \
  --js-library $R/engine/client/library/clientDirectInput/src/linux/library_swg_dinput.js \
  --js-library $R/wasm/winsock/library_swg_winsock.js \
  $([ -f $R/wasm/webgl/library_swg_webgl_views.js ] && echo "--js-library $R/wasm/webgl/library_swg_webgl_views.js") \
  $(for l in $R/wasm/glue/library_swg_*.js; do [ -f $l ] && echo "--js-library $l"; done; true) \
  -sEXPORTED_RUNTIME_METHODS=FS,IDBFS,callMain,HEAPU8,PThread \
  -sEXPORTED_FUNCTIONS=_main,_malloc,_free,_swg_win32_set_command_line,_swg_win32_set_identity,_swg_archive_add,_swg_archive_seal,_swg_archive_count,_swg_win32_pump_diag,_swg_palette_set_v1,_swg_palette_status_v1,_swg_hud_set_v1,_swg_hud_status_v1,_swg_typography_set_v1,_swg_typography_status_v1,_swg_painting_set_v1,_swg_painting_status_v1,_swg_presentation_set_v1,_swg_presentation_status_v1,_swg_resources_set_v1,_swg_resources_status_v1,_swg_presentation_revision_v1,_swg_resources_revision_v1,_swg_admission_set_v1,_swg_admission_status_v1$gpu_exports \
  -o $WEB/SwgClient.mjs 2> $OUT/link.log || { tail -40 $OUT/link.log; exit 1; }
# Graphics objects are numbered per kind, not all with one counter (number-gl-objects.py says why). SWG_GL_NUMBERS=off leaves the link as it is.
python3 -I "$M/app/number-gl-objects.py" "$WEB/SwgClient.mjs" "${SWG_GL_NUMBERS:-on}"
if [[ -n $gpu_exports ]]; then
  python3 -I "$M/app/page-canvas.py" "$WEB/SwgClient.mjs"
elif grep -qF _swg_shared_gpu_abi "$WEB/SwgClient.mjs"; then
  echo "build-app: shared GPU renderer in ordinary Classic link" >&2
  exit 2
fi
# always rewritten; zero undefined symbols is success (grep exits 1 on no match)
{ grep -o "undefined symbol: .*" $OUT/link.log || true; } | sed 's/ (referenced by.*//' | sort -u > $OUT/undefined.txt
echo "undefined symbols: $(wc -l < $OUT/undefined.txt)"
ls -la $WEB/SwgClient.mjs $WEB/SwgClient.wasm
# Release byte-scan gate (wasm64): strings the owner ruled out (Rori lab / portrait preview). Record-only until the
# release-cut patch is in the frozen tree; SWG_RELEASE_STRINGS_GATE=1 makes it blocking.
if [ "${SWG_WASM64:-0}" = 1 ]; then
  SWG_RELEASE_LINK_ARCHIVES=${SWG_RELEASE_LINK_ARCHIVES:-$(echo $libs)} $M/app/check-release-strings.sh $WEB/SwgClient.wasm | tee $OUT/release-strings.txt || { [ "${SWG_RELEASE_STRINGS_GATE:-0}" = 1 ] && { echo "release strings gate failed"; exit 1; }; true; }
fi
