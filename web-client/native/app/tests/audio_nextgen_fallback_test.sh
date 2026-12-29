#!/usr/bin/env bash
# Build and run audio_nextgen_fallback_test as wasm64 (flags.sh, SWG_WASM64=1, PROXY_TO_PTHREAD like the client) under
# node. Header-only unit; links the memory manager set the client uses (build/current64, as run-wasm64.sh). Output: logs/wasm64-tests/audio_nextgen_fallback_test.{js,out,build.log}.
set -u
export SWG_WASM64=1
M=${SWG_PORT_ROOT}
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source $M/flags.sh
W=$M/replacement/clientAudio/src/engine/client/library/clientAudio/src/win32
OUT=${OUT:-$M/logs/wasm64-tests}; mkdir -p $OUT; n=audio_nextgen_fallback_test
L=${LIBDIR:-$M/build/current64}
LIBS="$L/sharedFoundation.a $L/sharedMemoryManager.a $L/sharedDebug.a $L/sharedSynchronization.a $L/sharedThread.a $L/sharedLog.a $L/sharedFile.a $L/fileInterface.a $L/sharedCompression.a $L/zlib.a $L/sharedFoundation.a"
em++ $CXXFLAGS -I$W $M/app/tests/$n.cpp -o $OUT/$n.js -O2 -sENVIRONMENT=node,worker -sEXIT_RUNTIME=1 -sPROXY_TO_PTHREAD=1 \
  -sNODERAWFS=1 -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 \
  -Wl,--start-group $LIBS -Wl,--end-group $LDFLAGS $SWG_CRT_WRAP 2> $OUT/$n.build.log || { tail -20 $OUT/$n.build.log; exit 2; }
timeout 120 node $OUT/$n.js > $OUT/$n.out 2>&1; rc=$?
cat $OUT/$n.out; exit $rc
