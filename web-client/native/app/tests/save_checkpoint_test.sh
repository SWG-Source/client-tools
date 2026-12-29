#!/usr/bin/env bash
# save_checkpoint_test.sh: see save_checkpoint_test.cpp and save_checkpoint_app_test.cpp. Tree under test:
# SWG_SRC_TREE (else live src). LIBDIR as run-wasm64.sh. Output $OUT/save_checkpoint_test.out. Exit 0 = pass.
set -u
export SWG_WASM64=1; source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source ${SWG_PORT_ROOT}/flags.sh
L=${LIBDIR:-$M/build/current64}; OUT=${OUT:-$M/logs/wasm64-tests/save_checkpoint}; mkdir -p $OUT; export TMPDIR=$OUT
T=$(cd "$(dirname "$0")" && pwd); F=$R/engine/shared/library/sharedFoundation/src/linux; o=$OUT/save_checkpoint_test.out; rm -f $OUT/idb.bin $o
LIBS="$L/sharedFoundation.a $L/sharedMemoryManager.a $L/sharedDebug.a $L/sharedSynchronization.a $L/sharedThread.a $L/sharedLog.a $L/sharedFile.a $L/fileInterface.a $L/sharedCompression.a $L/zlib.a $L/sharedFoundation.a"
CU=engine/client/library/clientUserInterface/src/shared/core
{ em++ $CXXFLAGS $INC -O2 -c $F/Win32User.cpp -o $OUT/Win32User.o && em++ $CXXFLAGS $INC -O2 -c $F/WasmCrtPath.cpp -o $OUT/WasmCrtPath.o &&
em++ $CXXFLAGS $INC -O2 $T/save_checkpoint_test.cpp $OUT/Win32User.o $OUT/WasmCrtPath.o -o $OUT/save_checkpoint_test.js \
  -sENVIRONMENT=node,worker -sEXIT_RUNTIME=1 -sPROXY_TO_PTHREAD=1 -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 -sERROR_ON_UNDEFINED_SYMBOLS=0 \
  --js-library $R/wasm/win32/js/library_swg_win32.js $SWG_USERFS_LINK -sFORCE_FILESYSTEM=1 --pre-js $T/win32input_dom.js --pre-js $T/save_checkpoint_pre.js \
  -Wl,--start-group $LIBS -Wl,--end-group $SWG_CRT_WRAP $LDFLAGS; } 2> $OUT/build.log || { grep -m10 error $OUT/build.log; echo "BUILD FAIL" > $o; exit 2; }
{ echo "# tree=$(basename $(readlink -f $R)) set=$L"
  SWG_IDB_FILE=$OUT/idb.bin timeout 60 node $OUT/save_checkpoint_test.js play; r1=$?
  SWG_IDB_FILE=$OUT/idb.bin timeout 60 node $OUT/save_checkpoint_test.js read 7; r2=$?
  # The client's side: SaveCheckpoint.cpp itself against recording stubs, and the two snapshot functions of the tree.
  for c in CuiSettings CuiChatHistory; do sed -n '/R2-FILES-01, browser only/,/^#endif/{/^#endif/!p}' $R/$CU/$c.cpp > $OUT/snapshot_$c.inc; done
  em++ -O1 -std=gnu++14 -I$OUT -I$T/save_checkpoint_stubs $T/save_checkpoint_app_test.cpp -o $OUT/app.js -sENVIRONMENT=node 2> $OUT/app.build.log && timeout 60 node $OUT/app.js; r3=$?
  # In-session reload with the tree's real CuiChatHistory.cpp / CuiSettings.cpp, and the store's failure cases (both from the UB lane's review).
  emcc $CFLAGS -O2 -c $T/save_checkpoint_race.c -o $OUT/race.o 2> $OUT/race.build.log && em++ -O2 $OUT/race.o -o $OUT/race.js $LDFLAGS -sENVIRONMENT=node,worker -sALLOW_MEMORY_GROWTH=1 $SWG_USERFS_LINK -sFORCE_FILESYSTEM=1 --pre-js $T/save_checkpoint_race_pre.js 2>> $OUT/race.build.log && timeout 60 node $OUT/race.js; r4=$?
  SWG_SRC_TREE=$R LIBDIR=$L OUT=$OUT/reload bash $T/save_checkpoint_reload.sh; r5=$?
  echo "save_checkpoint_test: play rc=$r1 read rc=$r2 app rc=$r3 race rc=$r4 reload rc=$r5"; } > $o 2>&1
grep -v "^ok" $o | tail -30; [ $r1 = 0 ] && [ $r2 = 0 ] && [ $r3 = 0 ] && [ $r4 = 0 ] && [ $r5 = 0 ]
