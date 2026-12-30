#!/usr/bin/env bash
# focus_ime_test.sh: SWG_SRC_TREE=<tree> OUT=<dir> [WIN32USER=<cpp>] [WIN32JS=<js>] bash focus_ime_test.sh   (through heavy-run)
# WIN32USER / WIN32JS replace the tree's file, to test a patch before it is in a tree.
set -u
M=${SWG_PORT_ROOT}
D=$(dirname "$(readlink -f "$0")"); T=$(readlink -f ${SWG_SRC_TREE:-$M/src}); OUT=${OUT:-$M/logs/wasm64-tests}; O=$OUT/focus_ime_test.build; mkdir -p $O
PRE=$M/app/tests/input_lane_pre.js
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
L=$T/engine/shared/library/sharedFoundation/src/linux; P=$T/engine/client/library/clientDirectInput
export SWG_WASM64=1 SWG_SRC_TREE=$T
B=$(readlink -f ${LIBDIR:-$M/build/current64})
rm -rf $O/sf && mkdir -p $O/sf && (cd $O/sf && llvm-ar x $B/sharedFoundation.a && rm -f *__Win32User.o *__Win32Kernel.o && llvm-ar rcs ../sf.a *.o)
LIBS="-Wl,--start-group $O/sf.a $B/sharedMemoryManager.a $B/sharedDebug.a $B/sharedSynchronization.a $B/sharedThread.a $B/sharedLog.a $B/sharedFile.a $B/fileInterface.a -Wl,--end-group"
source $M/flags.sh
em++ $CXXFLAGS -I$T/external/3rd/library/directx9/include -I$L -I$P/src/linux $INC -O2 -sPROXY_TO_PTHREAD=1 \
 --js-library $P/src/linux/library_swg_dinput.js --js-library ${WIN32JS:-$T/wasm/win32/js/library_swg_win32.js} -sENVIRONMENT=node,worker \
 -sDEFAULT_LIBRARY_FUNCS_TO_INCLUDE=\$UTF8ToString,\$SWGWIN32 -sEXIT_RUNTIME=1 --pre-js $PRE $D/focus_ime_test.cpp \
 $P/src/linux/dinput_web.cpp $P/test/test_graphics_stubs.cpp ${WIN32USER:-$L/Win32User.cpp} $L/Win32Kernel.cpp $LIBS $LDFLAGS -o $O/t.js > $O/build.log 2>&1 \
 || { echo "focus_ime_test BUILD FAILED"; grep -m8 error $O/build.log; exit 1; }
timeout 60 node $O/t.js > $OUT/focus_ime_test.out 2>&1; rc=$?
cat $OUT/focus_ime_test.out; exit $rc
