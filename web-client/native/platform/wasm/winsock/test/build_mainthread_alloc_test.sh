#!/usr/bin/env bash
# Build and run mainthread_alloc_test (P6/worker) under node, wasm64 by default (SWG_WASM64=0 for wasm32):
#   after  = platform/wasm/winsock (outgoing shared ring)           -> must PASS
#   before = logs/*.before-p6 (proxied send + main-thread _free)    -> must FAIL the main-thread allocator check
# The "before" run is the instrument's own control: it shows the probe sees the main-thread free() it is
# there to catch. Output: $OUT.
set -u
export SWG_WASM64=${SWG_WASM64:-1}
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source ${SWG_PORT_ROOT}/flags.sh
OUT=${OUT:-$M/logs/winsock-mainthread-alloc}; mkdir -p "$OUT"
T=$M/platform/wasm/winsock/test
TINC="-I$R/wasm/include -I$R/wasm/win32/include -I$R/engine/shared/library/sharedFoundation/include/public"
COMMON="$WASMFLAGS -fms-extensions -O2 -sENVIRONMENT=node,worker -sEXIT_RUNTIME=1 -sPROXY_TO_PTHREAD=1 -sALLOW_MEMORY_GROWTH=1 \
  -sINITIAL_MEMORY=256MB -sSTACK_SIZE=1048576 -sPTHREAD_POOL_SIZE=12"
build() { # name winsock.cpp library.js
  em++ -std=gnu++14 $COMMON $STLP $TINC -Wno-everything \
    $T/mainthread_alloc_test.cpp "$2" -o $OUT/$1.js --js-library "$3" --pre-js $T/mainthread_alloc_pre.js \
    -sDEFAULT_LIBRARY_FUNCS_TO_INCLUDE='$UTF8ToString' -pthread -fwasm-exceptions ${SWG_W64FLAGS:-} 2>$OUT/$1.build.log \
    || { echo "BUILD FAILED $1"; grep -v 'warning: -pthread' $OUT/$1.build.log | head -30; return 1; }
}
rc=0
build after  $M/platform/wasm/winsock/WasmWinsock.cpp $M/platform/wasm/winsock/library_swg_winsock.js || exit 1
cp $M/logs/WasmWinsock.cpp.before-p6 $OUT/WasmWinsock.before.cpp; cp $M/logs/library_swg_winsock.js.before-p6 $OUT/library_swg_winsock.before.js
build before $OUT/WasmWinsock.before.cpp $OUT/library_swg_winsock.before.js || exit 1
echo "== after (wasm64=$SWG_WASM64)"; node $OUT/after.js 2>&1 | tee $OUT/after.out; a=${PIPESTATUS[0]}
echo "== before (control)";            node $OUT/before.js 2>&1 | tee $OUT/before.out; b=${PIPESTATUS[0]}
[ $a = 0 ] || { echo "after: FAILED"; rc=1; }
if [ $b != 0 ] && grep -q 'FAIL .*s_mainCalls == 0' $OUT/before.out; then echo "control: the probe caught the main-thread allocator calls"
else echo "control: the probe did NOT catch the pre-change main-thread free"; rc=1; fi
exit $rc
