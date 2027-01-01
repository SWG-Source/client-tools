#!/usr/bin/env bash
# Build and run the native-wchar_t test in node (shared-libs worker). Links build/lib unicode.a and
# sharedFoundation.a (WasmWide 16-bit wide CRT) plus the rebuilt STLport; writes a link map and runs
# app/check-wide-link.sh on it.
set -uo pipefail
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source ${SWG_PORT_ROOT}/flags.sh
T=$R/wasm/wchar/test; OUT=${OUT:-$M/logs/wchar-test}; mkdir -p "$OUT"; W=${LIBDIR:-$M/build/lib}
em++ $CXXFLAGS -O2 $INC -sENVIRONMENT=node,worker -sEXIT_RUNTIME=1 -sPROXY_TO_PTHREAD=1 -sSTACK_SIZE=1048576 \
  $T/wchar_test.cpp $R/wasm/winsock/test/test_user32_stubs.cpp -o $OUT/wchar_test.js \
  $W/unicode.a $W/sharedFoundation.a $W/sharedMemoryManager.a $W/sharedDebug.a $W/sharedSynchronization.a $W/sharedThread.a \
  $W/sharedLog.a $LDFLAGS -Wl,-Map=$OUT/wchar_test.map 2>$OUT/build.err || { grep -v 'warning: -pthread' $OUT/build.err | head -30; exit 1; }
rc=0
node $OUT/wchar_test.js || rc=1
$M/app/check-wide-link.sh $OUT/wchar_test.map || rc=1
exit $rc
