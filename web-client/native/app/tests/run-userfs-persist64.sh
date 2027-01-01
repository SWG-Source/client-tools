#!/usr/bin/env bash
# run-userfs-persist64.sh: userfs_persist_test as wasm64 under node with an in-memory
# IndexedDB (userfs_persist_pre.js). USERFS_JS = library under test (default the tree's). Exit 0 = pass.
set -u
export SWG_WASM64=${SWG_WASM64:-1}
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source ${SWG_PORT_ROOT}/flags.sh
OUT=${OUT:-$M/logs/wasm64-tests/userfs_persist}; mkdir -p $OUT
T=$M/app/tests
JS=${USERFS_JS:-$R/wasm/userfs/library_swg_userfs.js}
L=${LIBDIR:-$M/build/current64}
export TMPDIR=$OUT
em++ $CXXFLAGS $INC -O2 -c $T/userfs_persist_test.cpp -o $OUT/t.o 2> $OUT/test.build.log || { grep -m10 error $OUT/test.build.log; exit 2; }
SRC=${OSFILE_SRC:-$R/engine/shared/library/sharedFile/src/linux/OsFile.cpp}
em++ $CXXFLAGS $INC -I$(dirname $SRC) -O2 -c $SRC -o $OUT/OsFile.o 2> $OUT/OsFile.build.log || { grep -m10 error $OUT/OsFile.build.log; exit 2; }
LIBS="$L/sharedFoundation.a $L/sharedMemoryManager.a $L/sharedDebug.a $L/sharedSynchronization.a $L/sharedThread.a $L/sharedLog.a $L/sharedFile.a $L/fileInterface.a $L/sharedCompression.a $L/zlib.a $L/sharedFoundation.a"
em++ -O2 $OUT/t.o $OUT/OsFile.o -sENVIRONMENT=node,worker -sEXIT_RUNTIME=1 -sPROXY_TO_PTHREAD=1 -sALLOW_MEMORY_GROWTH=1 \
  -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 -sFORCE_FILESYSTEM=1 \
  --js-library $JS "-sDEFAULT_LIBRARY_FUNCS_TO_INCLUDE=\$SWGUSERFS" -sEXPORTED_RUNTIME_METHODS=FS \
  --pre-js $T/userfs_persist_pre.js -Wl,--start-group $LIBS -Wl,--end-group $LDFLAGS -o $OUT/userfs_persist_test.js 2> $OUT/link.log || { grep -m20 "error" $OUT/link.log; exit 2; }
timeout 300 node $OUT/userfs_persist_test.js > $OUT/userfs_persist_test.out 2>&1; rc=$?
tail -8 $OUT/userfs_persist_test.out; echo "userfs_persist_test rc=$rc ($JS)"; exit $rc
