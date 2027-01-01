#!/usr/bin/env bash
# run-osfile-errors64.sh: osfile_errors_test as wasm64 under node. Same link as
# run-userfs64.sh (OsFile.cpp from OSFILE_SRC, default the tree's src/linux copy) without the userfs attach pre-js,
# so the folder is node's MEMFS cwd. LIBDIR = archive set (default build/current64). Exit 0 = pass.
# Output: $OUT/osfile_errors_test.out (default logs/wasm64-tests/osfile_errors).
set -u
export SWG_WASM64=${SWG_WASM64:-1}
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source ${SWG_PORT_ROOT}/flags.sh
L=${LIBDIR:-$M/build/current64}; OUT=${OUT:-$M/logs/wasm64-tests/osfile_errors}; mkdir -p $OUT
T=$M/app/tests
SRC=${OSFILE_SRC:-$R/engine/shared/library/sharedFile/src/linux/OsFile.cpp}
JS=${USERFS_JS:-$R/wasm/userfs/library_swg_userfs.js}
LIBS="$L/sharedFoundation.a $L/sharedMemoryManager.a $L/sharedDebug.a $L/sharedSynchronization.a $L/sharedThread.a $L/sharedLog.a $L/sharedFile.a $L/fileInterface.a $L/sharedCompression.a $L/zlib.a $L/sharedFoundation.a"
export TMPDIR=$OUT
FI="-I$R/engine/shared/library/sharedFile/src/shared"
em++ $CXXFLAGS $INC $FI -I$(dirname $SRC) -O2 -c $SRC -o $OUT/OsFile.o 2> $OUT/OsFile.build.log || { grep -m10 error $OUT/OsFile.build.log; exit 2; }
em++ $CXXFLAGS $INC $FI -I$(dirname $SRC) -O2 -c $T/osfile_errors_test.cpp -o $OUT/osfile_errors_test.o 2> $OUT/test.build.log || { grep -m10 error $OUT/test.build.log; exit 2; }
em++ -O2 $OUT/osfile_errors_test.o $OUT/OsFile.o -sENVIRONMENT=node,worker -sEXIT_RUNTIME=1 -sPROXY_TO_PTHREAD=1 -sALLOW_MEMORY_GROWTH=1 \
  -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 -sFORCE_FILESYSTEM=1 \
  --js-library ${WIN32_JS:-$R/wasm/win32/js/library_swg_win32.js} --js-library $JS "-sDEFAULT_LIBRARY_FUNCS_TO_INCLUDE=\$SWGUSERFS" \
  -Wl,--start-group $LIBS -Wl,--end-group $LDFLAGS -o $OUT/osfile_errors_test.js 2> $OUT/link.log || { grep -m20 "error" $OUT/link.log; exit 2; }
timeout 300 node $OUT/osfile_errors_test.js > $OUT/osfile_errors_test.out 2>&1; rc=$?
tail -3 $OUT/osfile_errors_test.out; grep FAIL $OUT/osfile_errors_test.out | head -20
echo "osfile_errors_test rc=$rc ($L, $SRC)"; exit $rc
