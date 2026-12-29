#!/usr/bin/env bash
# Build udp_real.js (wasm round trip over the real gateway relay). Run: node run_real.mjs udp_real.js drop <n>
set -u
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source ${SWG_PORT_ROOT}/flags.sh
here=$(cd "$(dirname "$0")" && pwd); L=${LIBDIR:-$M/build/current}; W=$M/build/lib
em++ -std=gnu++14 $WASMFLAGS -fms-extensions -Wno-everything $STLP -O2 -sENVIRONMENT=node,worker -sEXIT_RUNTIME=1 -sPROXY_TO_PTHREAD=1 -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=1048576 \
  -I$R/wasm/include -I$R/wasm/win32/include -I$R/engine/shared/library/sharedFoundation/include/public -I$R/external/3rd/library/udplibrary -DWIN32 \
  $here/udp_real.cpp $M/platform/wasm/winsock/test/test_user32_stubs.cpp -o $here/udp_real.js --js-library $R/wasm/winsock/library_swg_winsock.js --pre-js $here/real_pre.js \
  $W/udplibrary.a $W/wasmWinsock.a $L/sharedFoundation.a $L/sharedMemoryManager.a $L/sharedDebug.a $L/sharedSynchronization.a $L/sharedFoundation.a $L/sharedThread.a $L/sharedLog.a $LDFLAGS 2>$here/link.err || { grep -v warning $here/link.err | head; exit 1; }
echo built $here/udp_real.js
