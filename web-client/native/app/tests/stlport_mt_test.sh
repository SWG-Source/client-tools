#!/usr/bin/env bash
# stlport_mt_test.sh: build and run stlport_mt_test.cpp as wasm64 exactly like run-wasm64.sh's run()
# (frozen tree of build/current64 or SWG_SRC_TREE/LIBDIR, PROXY_TO_PTHREAD, same libs). Run it through heavy-run.
# Output: logs/wasm64-tests/stlport_mt_test.{out,build.log}. Exit 0 = pass.
set -u
M=${SWG_PORT_ROOT}
export SWG_WASM64=1
if [ -z "${SWG_SRC_TREE:-}" ]; then
  _t=$(sed -n 's/^tree=//p' "$(readlink -f ${LIBDIR:-$M/build/current64})/BUILDINFO" 2>/dev/null)
  [ -n "$_t" ] && export SWG_SRC_TREE=$M/.src-trees/$_t
fi
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source $M/flags.sh
L=${LIBDIR:-$M/build/current64}; OUT=${OUT:-$M/logs/wasm64-tests}; mkdir -p $OUT
LIBS="$L/sharedFoundation.a $L/sharedMemoryManager.a $L/sharedDebug.a $L/sharedSynchronization.a $L/sharedThread.a $L/sharedLog.a $L/sharedFile.a $L/fileInterface.a $L/sharedCompression.a $L/zlib.a $L/sharedFoundation.a"
LINK="-O2 -sENVIRONMENT=node,worker -sEXIT_RUNTIME=1 -sPROXY_TO_PTHREAD=1 -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 --js-library $R/wasm/win32/js/library_swg_win32.js -Wl,--start-group $LIBS -Wl,--end-group $LDFLAGS $SWG_CRT_WRAP $SWG_USERFS_LINK"
n=stlport_mt_test
em++ $CXXFLAGS $INC $M/app/tests/$n.cpp -o $OUT/$n.js $LINK 2> $OUT/$n.build.log || { grep -m5 error $OUT/$n.build.log; echo "$n=BUILD-FAIL"; exit 1; }
{ echo "# tree=$(basename ${SWG_SRC_TREE:-live}) lib=$(readlink -f $L) stlport=$SWG_STLPORT_LIB"; timeout 300 node $OUT/$n.js; } > $OUT/$n.out 2>&1
rc=$?; tail -1 $OUT/$n.out; exit $rc
