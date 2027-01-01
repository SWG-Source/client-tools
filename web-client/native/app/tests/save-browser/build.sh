#!/usr/bin/env bash
# build.sh (R2-FILES-01): the browser build of save_checkpoint_test (needs save_checkpoint_test.sh's objects in $1). Then: node drive.mjs
set -eo pipefail
export SWG_WASM64=1; source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1; source ${SWG_PORT_ROOT}/flags.sh
D=$(cd "$(dirname "$0")" && pwd); L=${LIBDIR:-$M/build/current64}; O=$1; export TMPDIR=$O
LIBS="$L/sharedFoundation.a $L/sharedMemoryManager.a $L/sharedDebug.a $L/sharedSynchronization.a $L/sharedThread.a $L/sharedLog.a $L/sharedFile.a $L/fileInterface.a $L/sharedCompression.a $L/zlib.a $L/sharedFoundation.a"
em++ $CXXFLAGS $INC -O2 $M/app/tests/save_checkpoint_test.cpp $O/Win32User.o $O/WasmCrtPath.o -o $D/out/save_checkpoint_test.js \
  -sENVIRONMENT=web,worker -sEXIT_RUNTIME=1 -sPROXY_TO_PTHREAD=1 -sALLOW_BLOCKING_ON_MAIN_THREAD=0 -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 \
  --js-library $R/wasm/win32/js/library_swg_win32.js $SWG_USERFS_LINK -sFORCE_FILESYSTEM=1 -sEXPORTED_RUNTIME_METHODS=FS,addRunDependency,removeRunDependency \
  -Wl,--start-group $LIBS -Wl,--end-group $SWG_CRT_WRAP $LDFLAGS
cp $D/index.html $D/out/
