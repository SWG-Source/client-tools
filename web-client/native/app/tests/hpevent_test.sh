#!/usr/bin/env bash
# hpevent_test.sh: hardpoint of "hpevent_" animation events (shared patch
# proposed/native-shared/hpevent-hardpoint-name). Judges the frozen tree's GameAnimationMessageCallback.cpp. Exit 0 = pass.
set -u
M=${SWG_PORT_ROOT}
T=$(readlink -f ${SWG_SRC_TREE:-$M/src}); L=$(readlink -f ${LIBDIR:-$M/build/current64}); H=$M/app/tests
CPP=${HPEVENT_CPP:-$T/engine/client/library/clientGame/src/shared/animation/GameAnimationMessageCallback.cpp}
OUT=${OUT:-$M/logs/wasm64-tests}; mkdir -p $OUT; O=$OUT/hpevent_test.build; rm -rf $O; mkdir -p $O; LOG=$OUT/hpevent_test.out
export SWG_WASM64=1 SWG_SRC_TREE=$T
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source $M/flags.sh
S=""; for a in $L/shared*.a $L/{fileInterface,zlib,archive,libxml2,unicode,localization}.a; do [ -f $a ] && S="$S $a"; done
{
  echo "# tree=$(basename $T) set=$L"
  # playEvent is the test's own; the rest of clientGame is not linked and never reached.
  if em++ $CXXFLAGS -DHPEVENT_CPP="\"$CPP\"" $(lib_inc clientGame client) $INC $H/hpevent_test.cpp -o $O/t.js -O2 -sENVIRONMENT=node,worker -sEXIT_RUNTIME=1 \
     -sPROXY_TO_PTHREAD=1 -sALLOW_MEMORY_GROWTH=1 -sERROR_ON_UNDEFINED_SYMBOLS=0 --js-library $R/wasm/win32/js/library_swg_win32.js -Wl,--start-group $S -Wl,--end-group $LDFLAGS $SWG_CRT_WRAP $SWG_USERFS_LINK > $O/build.log 2>&1; then
    timeout 60 node $O/t.js 2>&1; f=$?
  else echo "FAIL build: $(grep -m3 -E 'error' $O/build.log | cut -c1-300)"; echo "hpevent_test: FAILED"; f=1; fi
} > $LOG
tail -1 $LOG; exit $f
