#!/usr/bin/env bash
# pad_arrival_test.sh: R2-INP-07. Builds pad_arrival_test.cpp as wasm64 against the tree's DirectInput.cpp,
# dinput_web.cpp, input JS libraries, Win32User.cpp and Win32Kernel.cpp (SWG_SRC_TREE; default the live src), with the test DOM
# and the mocked pads. Output: $OUT/pad_arrival_test.out. Exit 0 = pass.
set -u
M=${SWG_PORT_ROOT}; H=$(cd "$(dirname "$0")"; pwd)
T=$(readlink -f ${SWG_SRC_TREE:-$M/src}); OUT=${OUT:-$M/logs/wasm64-tests}; O=$OUT/pad_arrival_test.build; mkdir -p $O; LOG=$OUT/pad_arrival_test.out
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1; export SWG_WASM64=1 SWG_SRC_TREE=$T
P=$T/engine/client/library/clientDirectInput; L=$T/engine/shared/library/sharedFoundation/src/linux; B=$(readlink -f ${LIBDIR:-$M/build/current64})
C=$T/engine/client/library/clientUserInterface/src/shared/core/CuiPreferences.cpp
{ sed -n '/int  *ms_pilotMouseMode = /,/^#endif/p' $C | awk '/ms_pilotMouseMode = /{print;next} /^#if/{on=1} /^$/{if(!on)exit} on{print} /^#endif/{exit}'
  echo 'void CuiPreferences::refreshValues ()'; echo '{'; sed -n '/^void CuiPreferences::refreshValues/,/^}/p' $C | sed -n '/if there is no joystick/,$p'
  for f in getPilotMouseMode getPilotMouseModeAutomatic; do sed -n "/^CuiPreferences::PilotMouseMode CuiPreferences::$f()/,/^}/p" $C; done
  sed -n '/^void CuiPreferences::setPilotMouseMode/,/^}/p' $C; } > $O/pilot_mode.inc
rm -rf $O/sf && mkdir -p $O/sf && (cd $O/sf && llvm-ar x $B/sharedFoundation.a && rm -f *__Win32User.o *__Win32Kernel.o && llvm-ar rcs ../sf.a *.o)
# the rest of clientDirectInput (the force feedback classes); the tested files and the config come from the tree and the test
rm -rf $O/di && mkdir -p $O/di && (cd $O/di && llvm-ar x $B/clientDirectInput.a && rm -f *DirectInput.o *dinput_web.o && llvm-ar rcs ../di.a *.o)
source $M/flags.sh
LIBS="-Wl,--start-group $O/sf.a $B/sharedMemoryManager.a $B/sharedDebug.a $B/sharedSynchronization.a $B/sharedThread.a $B/sharedLog.a $B/sharedFile.a $B/fileInterface.a $O/di.a $B/sharedCompression.a $B/zlib.a $B/sharedUtility.a -Wl,--end-group"
{ if em++ $CXXFLAGS -I$T/external/3rd/library/directx9/include -I$L -I$P/src/linux -I$P/include/public -I$P/src/win32 -I$O $(lib_inc clientDirectInput client) $INC -O2 -sPROXY_TO_PTHREAD=1 \
   -sENVIRONMENT=node,worker -sEXIT_RUNTIME=1 -sDEFAULT_LIBRARY_FUNCS_TO_INCLUDE=\$UTF8ToString --pre-js $P/test/test_pre.js --pre-js $M/app/tests/joystick_pre.js \
   --js-library $P/src/linux/library_swg_dinput.js --js-library $T/wasm/win32/js/library_swg_win32.js \
   $H/pad_arrival_test.cpp $P/src/linux/DirectInput.cpp $P/src/linux/dinput_web.cpp $P/test/test_graphics_stubs.cpp $L/Win32User.cpp $L/Win32Kernel.cpp -Wl,--wrap=GetKeyboardLayoutNameA $LIBS $LDFLAGS -o $O/pad.js > $O/build.log 2>&1
  then timeout 120 node $O/pad.js 2>&1; rc=$?; [ $rc -le 1 ] || echo "FAIL pad_arrival_test: ended with rc=$rc"
  else grep -m12 "error" $O/build.log; echo "pad_arrival_test: 1 checks, 1 failures (build)"; fi; } > $LOG
grep "^FAIL\|error" $LOG | head -30; tail -1 $LOG; grep -q "^pad_arrival_test: .* 0 failures" $LOG
