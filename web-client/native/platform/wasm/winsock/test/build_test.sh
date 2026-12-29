#!/usr/bin/env bash
# Build and run the Winsock/udplibrary tests under node (-pthread -sPROXY_TO_PTHREAD: the WebSocket side runs
# on the main thread, the Winsock caller on the program pthread, as in the client). Output: $OUT.
set -u
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source ${SWG_PORT_ROOT}/flags.sh
OUT=${OUT:-$M/logs/winsock-test}; mkdir -p "$OUT"
T=$M/platform/wasm/winsock/test
L=${LIBDIR:-$M/build/current}; W=$M/build/lib
TINC="-I$R/wasm/include -I$R/wasm/win32/include -I$R/engine/shared/library/sharedFoundation/include/public -I$R/external/3rd/library/udplibrary"
COMMON="-std=gnu++14 $WASMFLAGS -fms-extensions -Wno-everything $STLP -O2 -sENVIRONMENT=node,worker -sEXIT_RUNTIME=1 -sPROXY_TO_PTHREAD=1 -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=1048576 ${TESTLINK:-}"
rc=0
em++ $COMMON $TINC -DWIN32 ${TESTDEFS:-} $T/winsock_test.cpp $T/test_user32_stubs.cpp -o $OUT/winsock_test.js --js-library $R/wasm/winsock/library_swg_winsock.js \
  --pre-js $T/test_pre.js -sDEFAULT_LIBRARY_FUNCS_TO_INCLUDE='$UTF8ToString' \
  $W/udplibrary.a $W/wasmWinsock.a $L/sharedFoundation.a $L/sharedMemoryManager.a $L/sharedDebug.a $L/sharedSynchronization.a $L/sharedFoundation.a $L/sharedThread.a $L/sharedLog.a $LDFLAGS 2>$OUT/link.err || { cat $OUT/link.err | head -40; exit 1; }
node ${NODEFLAGS:-} $OUT/winsock_test.js || rc=1
# NET-03 (Claude SYS lane): a dropped relay WebSocket is reopened with backoff; the socket survives.
em++ $COMMON $TINC -DWIN32 $T/reconnect_test.cpp $T/test_user32_stubs.cpp -o $OUT/reconnect_test.js --js-library $R/wasm/winsock/library_swg_winsock.js \
  --pre-js $T/reconnect_pre.js -sDEFAULT_LIBRARY_FUNCS_TO_INCLUDE='$UTF8ToString' \
  $W/wasmWinsock.a $L/sharedFoundation.a $L/sharedMemoryManager.a $L/sharedDebug.a $L/sharedSynchronization.a $L/sharedFoundation.a $L/sharedThread.a $L/sharedLog.a $LDFLAGS 2>$OUT/link_reconnect.err || { head -20 $OUT/link_reconnect.err; exit 1; }
node ${NODEFLAGS:-} $OUT/reconnect_test.js || rc=1
# NET-02 (Claude SYS lane): host names resolve through the page's gateway resolver hook.
em++ $COMMON $TINC -DWIN32 $T/resolve_test.cpp $T/test_user32_stubs.cpp -o $OUT/resolve_test.js --js-library $R/wasm/winsock/library_swg_winsock.js \
  --pre-js $T/resolve_pre.js -sDEFAULT_LIBRARY_FUNCS_TO_INCLUDE='$UTF8ToString' \
  $W/wasmWinsock.a $L/sharedFoundation.a $L/sharedMemoryManager.a $L/sharedDebug.a $L/sharedSynchronization.a $L/sharedFoundation.a $L/sharedThread.a $L/sharedLog.a $LDFLAGS 2>$OUT/link_resolve.err || { head -20 $OUT/link_resolve.err; exit 1; }
node ${NODEFLAGS:-} $OUT/resolve_test.js || rc=1
# NET-07/08/09 (Claude SYS2 lane): relay WebSockets on the network Worker; the outgoing ring is the send buffer.
em++ $COMMON $TINC -DWIN32 $T/worker_test.cpp $T/test_user32_stubs.cpp -o $OUT/worker_test.js --js-library $R/wasm/winsock/library_swg_winsock.js \
  --pre-js $T/worker_pre.js -sDEFAULT_LIBRARY_FUNCS_TO_INCLUDE='$UTF8ToString' \
  $W/wasmWinsock.a $L/sharedFoundation.a $L/sharedMemoryManager.a $L/sharedDebug.a $L/sharedSynchronization.a $L/sharedFoundation.a $L/sharedThread.a $L/sharedLog.a $LDFLAGS 2>$OUT/link_worker.err || { head -20 $OUT/link_worker.err; exit 1; }
node ${NODEFLAGS:-} $OUT/worker_test.js || rc=1
# Real gateway relay (lib/udp-relay.js, read-only) + node dgram echo.
em++ $COMMON $TINC $T/relay_test.cpp $T/test_user32_stubs.cpp -o $OUT/relay_test.js --js-library $R/wasm/winsock/library_swg_winsock.js \
  --pre-js $T/relay_pre.js $W/wasmWinsock.a $L/sharedFoundation.a $L/sharedMemoryManager.a $L/sharedDebug.a $L/sharedSynchronization.a \
  $L/sharedFoundation.a $L/sharedThread.a $L/sharedLog.a $LDFLAGS 2>$OUT/link_relay.err || { head -20 $OUT/link_relay.err; exit 1; }
node $T/run_real_relay.mjs $OUT/relay_test.js || rc=1
# TCP honest failure: the unchanged win32 TcpClient through Connection (the remote-debug path).
ENG=$(for a in $L/*.a; do case $(basename $a) in sharedTemplate*|clientAudio.a|libswgmovie.a|libstlport.a|udplibrary.a|wasmWinsock.a) ;; *) echo $a;; esac; done)
em++ $CXXFLAGS -O2 -sENVIRONMENT=node,worker -sEXIT_RUNTIME=1 -sPROXY_TO_PTHREAD=1 -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=1048576 ${TESTLINK:-} \
  $(lib_inc sharedNetwork shared) -I$R/engine/shared/library/sharedNetwork/src/linux $INC $T/tcp_test.cpp $T/test_user32_stubs.cpp -o $OUT/tcp_test.js \
  --js-library $R/wasm/winsock/library_swg_winsock.js $W/udplibrary.a $W/wasmWinsock.a $ENG $LDFLAGS 2>$OUT/link_tcp.err || { grep -v 'warning: -pthread' $OUT/link_tcp.err | head -30; exit 1; }
node $OUT/tcp_test.js || rc=1
exit $rc
