#!/usr/bin/env bash
# run-engine-tests.sh [name...]: build the r3_*_test.cpp programs (floating point, locks, reports) as wasm64 with the
# client's flags and archives, the same link line as run-wasm64.sh, and run them under node.
# LIBDIR defaults to build/current64. Logs: logs/wasm64-tests/<name>.{out,build.log}. Exit 0 = all pass.
set -u
export SWG_WASM64=1
M0=${SWG_PORT_ROOT}
L=${LIBDIR:-$M0/build/current64}
export SWG_SRC_TREE=${SWG_SRC_TREE:-$M0/.src-trees/$(sed -n 's/^tree=//p' $L/BUILDINFO)}
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source ${SWG_PORT_ROOT}/flags.sh
OUT=${OUT:-$M/logs/wasm64-tests}; mkdir -p $OUT; T=$M/app/tests
LIBS="$L/sharedFoundation.a $L/sharedMemoryManager.a $L/sharedDebug.a $L/sharedSynchronization.a $L/sharedThread.a $L/sharedLog.a $L/sharedFile.a $L/fileInterface.a $L/sharedCompression.a $L/zlib.a $L/archive.a $L/sharedRegex.a $L/sharedMath.a $L/sharedFoundation.a"
LINK="-O2 -sENVIRONMENT=node,worker -sEXIT_RUNTIME=1 -sPROXY_TO_PTHREAD=1 -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 --js-library $R/wasm/win32/js/library_swg_win32.js -Wl,--start-group $LIBS -Wl,--end-group $LDFLAGS"
names=("$@"); [ ${#names[@]} -eq 0 ] && names=($(cd $T && ls r3_*_test.cpp | sed 's/\.cpp$//'))
rc=0; summary=""
for n in "${names[@]}"; do
  extra=$(sed -n 's|^// R3-LINK: ||p' $T/$n.cpp)
  if em++ $CXXFLAGS $INC -I$R/engine/shared/library/sharedRegex/include/public $T/$n.cpp -o $OUT/$n.js $LINK $extra 2> $OUT/$n.build.log; then
    if timeout 300 node $OUT/$n.js > $OUT/$n.out 2>&1; then summary="$summary $n=PASS"; else summary="$summary $n=FAIL"; rc=1; fi
  else summary="$summary $n=BUILD-FAIL"; rc=1; grep -m5 error $OUT/$n.build.log; fi
done
echo "engine wasm64 tests ($L):$summary"; exit $rc
