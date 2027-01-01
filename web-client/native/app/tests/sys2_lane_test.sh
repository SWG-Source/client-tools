#!/usr/bin/env bash
# sys2_lane_test.sh: red/green proofs for the SYS2 Win32 rows (W32-05/10/11/21/23/
# 34/35/36/38, logs/code-deficiency/ALL.tsv). Builds sys2_lane_test.cpp as wasm64 (MEMORY64, PROXY_TO_PTHREAD)
# against the TREE's own Win32User.cpp, Win32Kernel.cpp, Win32Registry.cpp and library_swg_win32.js (SWG_SRC_TREE;
# default the live src), with the fake DOM win32input_dom.js. lstat is wrapped to count path syscalls (W32-11).
# Output: $OUT/sys2_lane_test.out. Exit 0 = pass.
set -u
M=${SWG_PORT_ROOT}
T=$(readlink -f ${SWG_SRC_TREE:-$M/src}); OUT=${OUT:-$M/logs/wasm64-tests}; mkdir -p $OUT
LOG=$OUT/sys2_lane_test.out; O=$OUT/sys2_lane_test.build; mkdir -p $O
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
L=$T/engine/shared/library/sharedFoundation/src/linux
SRC="$L/Win32User.cpp $L/Win32Kernel.cpp $L/Win32Registry.cpp"
export SWG_WASM64=1 SWG_SRC_TREE=$T
B=$(readlink -f ${LIBDIR:-$M/build/current64})
# the set's sharedFoundation without the three members the tree supplies (keeps the 2-byte wide CRT, WasmCrt, ...)
rm -rf $O/sf && mkdir -p $O/sf && (cd $O/sf && llvm-ar x $B/sharedFoundation.a && rm -f *__Win32User.o *__Win32Kernel.o *__Win32Registry.o && llvm-ar rcs ../sf.a *.o)
LIBS="-Wl,--start-group $O/sf.a $B/sharedMemoryManager.a $B/sharedDebug.a $B/sharedSynchronization.a $B/sharedThread.a $B/sharedLog.a $B/sharedFile.a $B/fileInterface.a -Wl,--end-group"
source $M/flags.sh
COMMON="$CXXFLAGS -I$L $INC -O2 -sPROXY_TO_PTHREAD=1 -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 \
 --js-library $T/wasm/win32/js/library_swg_win32.js -sENVIRONMENT=node,worker -sDEFAULT_LIBRARY_FUNCS_TO_INCLUDE=\$UTF8ToString \
 -sEXIT_RUNTIME=1 -Wl,--wrap=lstat $LIBS $LDFLAGS $SWG_CRT_WRAP $SWG_USERFS_LINK"
{ echo "# tree=$(basename $T) set=$B sha256(Win32User.cpp)=$(sha256sum < $L/Win32User.cpp | cut -c1-12) sha256(Win32Kernel.cpp)=$(sha256sum < $L/Win32Kernel.cpp | cut -c1-12) sha256(Win32Registry.cpp)=$(sha256sum < $L/Win32Registry.cpp | cut -c1-12) sha256(library_swg_win32.js)=$(sha256sum < $T/wasm/win32/js/library_swg_win32.js | cut -c1-12)"
  if em++ $COMMON $M/app/tests/sys2_lane_test.cpp $SRC -o $O/sys2.js > $O/build.log 2>&1; then
    timeout 180 node $O/sys2.js > $O/run.log 2>&1; rc=$?
    cat $O/run.log
    grep -q '^sys2_lane_test: [0-9]* checks, [0-9]* failures$' $O/run.log || echo "sys2_lane_test: 1 checks, 1 failures (rc=$rc, no summary)"
  else echo "FAIL sys2_lane_test BUILD"; grep -m8 error $O/build.log; echo "sys2_lane_test: 1 checks, 1 failures"; fi; } > $LOG
tail -1 $LOG; grep -q '^sys2_lane_test: [0-9]* checks, 0 failures$' $LOG
