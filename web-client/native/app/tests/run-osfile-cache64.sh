#!/usr/bin/env bash
# run-osfile-cache64.sh: osfile_cache_test as wasm64 under node, 2 pthreads.
# OsFile.cpp from OSFILE_SRC (default the tree's src/linux copy) built with SWG_ARCHIVE_OFFLINE; the archive reader
# and its pull counter come from osfile_cache_reader.pre.js. LIBDIR = archive set (default build/current64). Exit 0 = pass.
# Output: $OUT/osfile_cache_test.out (default logs/wasm64-tests/osfile_cache).
set -u
export SWG_WASM64=${SWG_WASM64:-1}
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source ${SWG_PORT_ROOT}/flags.sh
L=${LIBDIR:-$M/build/current64}; OUT=${OUT:-$M/logs/wasm64-tests/osfile_cache}; mkdir -p $OUT
T=$M/app/tests; C=$(dirname "$(readlink -f "$0")")
SRC=${OSFILE_SRC:-$R/engine/shared/library/sharedFile/src/linux/OsFile.cpp}
JS=${USERFS_JS:-$R/wasm/userfs/library_swg_userfs.js}
LIBS="$L/sharedFoundation.a $L/sharedMemoryManager.a $L/sharedDebug.a $L/sharedSynchronization.a $L/sharedThread.a $L/sharedLog.a $L/sharedFile.a $L/fileInterface.a $L/sharedCompression.a $L/zlib.a $L/sharedFoundation.a"
export TMPDIR=$OUT
FI="-I$R/engine/shared/library/sharedFile/src/shared"
SAN=${SAN:-}
em++ $CXXFLAGS $INC $FI -I$(dirname $SRC) -O2 $SAN -DSWG_ARCHIVE_OFFLINE -c $SRC -o $OUT/OsFile.o 2> $OUT/OsFile.build.log || { grep -m10 error $OUT/OsFile.build.log; exit 2; }
em++ $CXXFLAGS $INC $FI -I$R/engine/shared/library/sharedFile/src/linux -O2 $SAN -c $C/osfile_cache_test.cpp -o $OUT/osfile_cache_test.o 2> $OUT/test.build.log || { grep -m10 error $OUT/test.build.log; exit 2; }
em++ -O2 $SAN $OUT/osfile_cache_test.o $OUT/OsFile.o -sENVIRONMENT=node,worker -sEXIT_RUNTIME=1 -sPROXY_TO_PTHREAD=1 -sALLOW_MEMORY_GROWTH=1 \
  -sINITIAL_MEMORY=256MB -sPTHREAD_POOL_SIZE=4 -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 -sFORCE_FILESYSTEM=1 \
  --pre-js $C/osfile_cache_reader.pre.js \
  --js-library ${WIN32_JS:-$R/wasm/win32/js/library_swg_win32.js} --js-library $JS "-sDEFAULT_LIBRARY_FUNCS_TO_INCLUDE=\$SWGUSERFS" \
  -Wl,--start-group $LIBS -Wl,--end-group $LDFLAGS -o $OUT/osfile_cache_test.js 2> $OUT/link.log || { grep -m20 "error" $OUT/link.log; exit 2; }
timeout 600 node $OUT/osfile_cache_test.js > $OUT/osfile_cache_test.out 2>&1; rc=$?
grep -v "^FAIL" $OUT/osfile_cache_test.out | tail -6; grep FAIL $OUT/osfile_cache_test.out | head -20
echo "osfile_cache_test rc=$rc ($L, $SRC)"; exit $rc
