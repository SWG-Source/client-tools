#!/usr/bin/env bash
# run-osfile-userfs-scan64.sh: osfile_userfs_scan_test as wasm64 under node, the same link as run-wasm64.sh plus the
# writable-folder pieces (OsFile.cpp from OSFILE_SRC, library_swg_userfs.js from USERFS_JS) and a pre-js that
# attaches the folder like the page. LIBDIR as in run-wasm64.sh. Exit 0 = pass. Output: logs/wasm64-tests/userfs.
set -u
export SWG_WASM64=${SWG_WASM64:-1}
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source ${SWG_PORT_ROOT}/flags.sh
L=${LIBDIR:-$M/build/current64}; OUT=${OUT:-$M/logs/wasm64-tests/osfile_userfs_scan}; mkdir -p $OUT
T=$M/app/tests
SRC=${OSFILE_SRC:-$R/engine/shared/library/sharedFile/src/linux/OsFile.cpp}
JS=${USERFS_JS:-$R/wasm/userfs/library_swg_userfs.js}
LIBS="$L/sharedFoundation.a $L/sharedMemoryManager.a $L/sharedDebug.a $L/sharedSynchronization.a $L/sharedThread.a $L/sharedLog.a $L/sharedFile.a $L/fileInterface.a $L/sharedCompression.a $L/zlib.a $L/sharedFoundation.a"
export TMPDIR=$OUT
em++ $CXXFLAGS $INC -I$(dirname $SRC) -O2 -c $SRC -o $OUT/OsFile.o 2> $OUT/OsFile.build.log || { cat $OUT/OsFile.build.log; exit 2; }
em++ $CXXFLAGS $INC -I$(dirname $SRC) -O2 -c $T/osfile_userfs_scan_test.cpp -o $OUT/osfile_userfs_scan_test.o 2> $OUT/osfile_userfs_scan_test.build.log || { grep -m10 error $OUT/osfile_userfs_scan_test.build.log; exit 2; }
em++ -O2 $OUT/osfile_userfs_scan_test.o $OUT/OsFile.o -sENVIRONMENT=node,worker -sEXIT_RUNTIME=1 -sPROXY_TO_PTHREAD=1 -sALLOW_MEMORY_GROWTH=1 \
  -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 -sFORCE_FILESYSTEM=1 \
  --js-library ${WIN32_JS:-$R/wasm/win32/js/library_swg_win32.js} --js-library $JS "-sDEFAULT_LIBRARY_FUNCS_TO_INCLUDE=\$SWGUSERFS" \
  -sEXPORTED_RUNTIME_METHODS=FS --pre-js $T/userfs_pre.js \
  -Wl,--start-group $LIBS -Wl,--end-group $LDFLAGS -Wl,--wrap=opendir -o $OUT/osfile_userfs_scan_test.js 2> $OUT/link.log || { grep -m20 "error" $OUT/link.log; exit 2; }
timeout 300 node $OUT/osfile_userfs_scan_test.js > $OUT/osfile_userfs_scan_test.out 2>&1; rc=$?
tail -5 $OUT/osfile_userfs_scan_test.out; grep FAIL $OUT/osfile_userfs_scan_test.out | head -20
echo "osfile_userfs_scan_test rc=$rc ($L)"; exit $rc
