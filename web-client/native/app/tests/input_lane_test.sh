#!/usr/bin/env bash
# input_lane_test.sh: red/green proofs for the INPUT deficiency rows
# (logs/code-deficiency/input.tsv). Builds input_lane_test.cpp as wasm64 (MEMORY64, -pthread, PROXY_TO_PTHREAD: events
# produced on the main thread, consumed on the game pthread) against the TREE's own Win32User.cpp, Win32Kernel.cpp,
# dinput_web.cpp, library_swg_win32.js and library_swg_dinput.js (SWG_SRC_TREE; default the live src), with the fake
# DOM input_lane_pre.js. Also rebuilds the tree's clientDirectInput/test/dinput_test.cpp the same way (regression).
# Output: $OUT/input_lane_test.out. Exit 0 = pass.
set -u
M=${SWG_PORT_ROOT}
T=$(readlink -f ${SWG_SRC_TREE:-$M/src}); OUT=${OUT:-$M/logs/wasm64-tests}; mkdir -p $OUT
LOG=$OUT/input_lane_test.out; O=$OUT/input_lane_test.build; mkdir -p $O
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
P=$T/engine/client/library/clientDirectInput; L=$T/engine/shared/library/sharedFoundation/src/linux
SRC="$P/src/linux/dinput_web.cpp $P/test/test_graphics_stubs.cpp $L/Win32User.cpp $L/Win32Kernel.cpp"
export SWG_WASM64=1 SWG_SRC_TREE=$T
B=$(readlink -f ${LIBDIR:-$M/build/current64})   # the set's CRT pieces (WasmCrt etc.); the input layers come from the tree
# the set's sharedFoundation without its Win32User/Win32Kernel members (2-byte wide CRT, WasmCrt, ...): the libc wide
# functions assume a 4-byte wchar_t and would halve every -fshort-wchar string
rm -rf $O/sf && mkdir -p $O/sf && (cd $O/sf && llvm-ar x $B/sharedFoundation.a && rm -f *__Win32User.o *__Win32Kernel.o && llvm-ar rcs ../sf.a *.o)
LIBS="-Wl,--start-group $O/sf.a $B/sharedMemoryManager.a $B/sharedDebug.a $B/sharedSynchronization.a $B/sharedThread.a $B/sharedLog.a $B/sharedFile.a $B/fileInterface.a -Wl,--end-group"
source $M/flags.sh   # the client's own wasm64 CXXFLAGS/INC/LDFLAGS (pinned FLAGS.sh of a frozen tree)
COMMON="$CXXFLAGS -I$T/external/3rd/library/directx9/include -I$L -I$P/src/linux $INC -O2 -sPROXY_TO_PTHREAD=1 \
 --js-library $P/src/linux/library_swg_dinput.js --js-library $T/wasm/win32/js/library_swg_win32.js -sENVIRONMENT=node,worker \
 -sDEFAULT_LIBRARY_FUNCS_TO_INCLUDE=\$UTF8ToString -sEXIT_RUNTIME=1 $LIBS $LDFLAGS"
n=0; f=0
{ echo "# tree=$(basename $T) set=$B sha256(Win32User.cpp)=$(sha256sum < $L/Win32User.cpp | cut -c1-12) sha256(dinput_web.cpp)=$(sha256sum < $P/src/linux/dinput_web.cpp | cut -c1-12) sha256(library_swg_dinput.js)=$(sha256sum < $P/src/linux/library_swg_dinput.js | cut -c1-12) sha256(library_swg_win32.js)=$(sha256sum < $T/wasm/win32/js/library_swg_win32.js | cut -c1-12)"
  if em++ $COMMON --pre-js $M/app/tests/input_lane_pre.js $M/app/tests/input_lane_test.cpp $SRC -o $O/input_lane.js > $O/build.log 2>&1; then
    timeout 120 node $O/input_lane.js > $O/run.log 2>&1; rc=$?
    cat $O/run.log
    s=$(sed -n 's/^input_lane: \([0-9]*\) checks, \([0-9]*\) failures$/\1 \2/p' $O/run.log)
    if [ -n "$s" ]; then n=$((n+${s% *})); f=$((f+${s#* })); else n=$((n+1)); f=$((f+1)); echo "FAIL input_lane rc=$rc (no summary)"; fi
  else n=$((n+1)); f=$((f+1)); echo "FAIL input_lane BUILD"; grep -m8 error $O/build.log; fi
  if em++ $COMMON --pre-js $P/test/test_pre.js $P/test/dinput_test.cpp $SRC -o $O/dinput_test.js > $O/build_dinput.log 2>&1; then
    timeout 120 node $O/dinput_test.js > $O/dinput_run.log 2>&1; rc=$?
    grep '^FAIL' $O/dinput_run.log
    n=$((n+1)); if [ $rc = 0 ]; then echo "ok dinput_test regression: $(tail -1 $O/dinput_run.log)"; else f=$((f+1)); echo "FAIL dinput_test regression rc=$rc: $(tail -1 $O/dinput_run.log)"; fi
  else n=$((n+1)); f=$((f+1)); echo "FAIL dinput_test BUILD"; grep -m8 error $O/build_dinput.log; fi
  echo "input_lane_test: $n checks, $f failures"; } > $LOG
tail -1 $LOG; [ $f = 0 ]
