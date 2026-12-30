#!/usr/bin/env bash
# winsock_select_reuse_test.sh: links app/tests/winsock_select_reuse_test.cpp
# against LIBDIR's winsock.a (WasmWinsock.o) + the tree's library_swg_winsock.js and test_user32_stubs.cpp, runs it
# under node. Output: $OUT/winsock_select_reuse_test.out. Exit 0 = pass. Called by run-wasm64.sh (script list).
set -u
M=${SWG_PORT_ROOT}
export SWG_WASM64=1; source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1; source $M/flags.sh
L=${LIBDIR:-$(readlink -f $M/build/current64)}; OUT=${OUT:-$M/logs/wasm64-tests}; mkdir -p $OUT
B=${SWG_SRC_TREE:-$M/platform}; W=$(mktemp -d)
TINC="-I$R/wasm/include -I$R/wasm/win32/include -I$R/engine/shared/library/sharedFoundation/include/public"
O="$OUT/winsock_select_reuse_test.out"
{
em++ -std=gnu++14 $WASMFLAGS -fms-extensions -Wno-everything $STLP -O2 $TINC -DWIN32 -c $M/app/tests/winsock_select_reuse_test.cpp -o $W/w.o &&
em++ -std=gnu++14 $WASMFLAGS -fms-extensions -Wno-everything $STLP -O2 $TINC -c $B/wasm/winsock/test/test_user32_stubs.cpp -o $W/u.o &&
em++ -O2 $W/w.o $W/u.o -o $W/w.js --js-library $B/wasm/winsock/library_swg_winsock.js -sDEFAULT_LIBRARY_FUNCS_TO_INCLUDE='$UTF8ToString' \
  -sENVIRONMENT=node,worker -sEXIT_RUNTIME=1 -sPROXY_TO_PTHREAD=1 -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=1048576 \
  $L/wasmWinsock.a $L/sharedFoundation.a $L/sharedMemoryManager.a $L/sharedDebug.a $L/sharedSynchronization.a $L/sharedFoundation.a $L/sharedThread.a $L/sharedLog.a $LDFLAGS
} > $W/build.log 2>&1 || { echo "winsock_select_reuse_test: BUILD FAIL"; grep -m5 error $W/build.log; rm -rf $W; exit 1; }
{ echo "# set=$L tree=$(basename $B)"; timeout 300 node $W/w.js; } > $O 2>&1; rc=$?
tail -1 $O; rm -rf $W; exit $rc
