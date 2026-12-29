#!/usr/bin/env bash
# build.sh (worker): persist_probe for the browser (wasm64, PROXY_TO_PTHREAD like the client).
set -eo pipefail
export SWG_WASM64=1
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source ${SWG_PORT_ROOT}/flags.sh
D=$(cd "$(dirname "$0")" && pwd); L=${LIBDIR:-$M/build/current64}; OUT=$D/out; mkdir -p $OUT; export TMPDIR=$OUT
SRC=${OSFILE_SRC:-$R/engine/shared/library/sharedFile/src/linux/OsFile.cpp}; JS=${USERFS_JS:-$R/wasm/userfs/library_swg_userfs.js}
LIBS="$L/sharedFoundation.a $L/sharedMemoryManager.a $L/sharedDebug.a $L/sharedSynchronization.a $L/sharedThread.a $L/sharedLog.a $L/sharedFile.a $L/fileInterface.a $L/sharedCompression.a $L/zlib.a $L/sharedFoundation.a"
em++ $CXXFLAGS $INC -I$(dirname $SRC) -O2 -c $SRC -o $OUT/OsFile.o
em++ $CXXFLAGS $INC -O2 -c $D/persist_probe.cpp -o $OUT/persist_probe.o
em++ -O2 $OUT/persist_probe.o $OUT/OsFile.o -sENVIRONMENT=web,worker -sEXIT_RUNTIME=1 -sPROXY_TO_PTHREAD=1 -sALLOW_MEMORY_GROWTH=1 \
  -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 -sFORCE_FILESYSTEM=1 \
  --js-library ${WIN32_JS:-$R/wasm/win32/js/library_swg_win32.js} --js-library $JS "-sDEFAULT_LIBRARY_FUNCS_TO_INCLUDE=\$SWGUSERFS" \
  -sEXPORTED_RUNTIME_METHODS=FS --pre-js $D/pre.js \
  -Wl,--start-group $LIBS -Wl,--end-group $LDFLAGS -o $OUT/persist_probe.js
cp $D/index.html $OUT/
