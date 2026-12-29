#!/usr/bin/env bash
# Build and run the DirectInput emulation tests under node:
#   st: single-threaded;  mt: -pthread -sPROXY_TO_PTHREAD (events produced on the
#   main thread, consumed on the game pthread). Links the real win32 layer
#   (Win32User.cpp, Win32Kernel.cpp, library_swg_win32.js) so cursor, clip,
#   pointer-lock and focus sharing are tested against it. Output: $OUT.
set -u
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
M=${SWG_PORT_ROOT}
R=$M/src
P=$M/platform/engine/client/library/clientDirectInput
L=$R/engine/shared/library/sharedFoundation/src/linux
OUT=${OUT:-$M/logs/clientDirectInput-test}; mkdir -p "$OUT"
INC="-I$R/wasm/include -I$R/wasm/win32/include -I$R/engine/shared/library/sharedFoundation/include/public -I$L -I$M/platform/external/3rd/library/directx9/include -I$P/src/linux"
SRC="$P/test/dinput_test.cpp $P/src/linux/dinput_web.cpp $P/test/test_graphics_stubs.cpp $L/Win32User.cpp $L/Win32Kernel.cpp"
COMMON="-std=gnu++14 -O2 -fms-extensions -DLINUX=1 -DPLATFORM_LINUX=1 -DPLATFORM_WASM=1 $INC --js-library $P/src/linux/library_swg_dinput.js --js-library $M/platform/wasm/win32/js/library_swg_win32.js --pre-js $P/test/test_pre.js -sENVIRONMENT=node,worker -sDEFAULT_LIBRARY_FUNCS_TO_INCLUDE=\$UTF8ToString -sEXIT_RUNTIME=1"
rc=0
em++ $COMMON $SRC -o $OUT/dinput_test_st.js > $OUT/build_st.log 2>&1 && node $OUT/dinput_test_st.js || { rc=1; grep -m20 error: $OUT/build_st.log; }
em++ $COMMON -pthread -sPROXY_TO_PTHREAD=1 $SRC -o $OUT/dinput_test_mt.js > $OUT/build_mt.log 2>&1 && timeout 120 node $OUT/dinput_test_mt.js || { rc=1; grep -m20 error: $OUT/build_mt.log; }
exit $rc
