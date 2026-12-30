#!/usr/bin/env bash
# crt_float_msvc_test.sh: R2-W32-02. PATCHED=<platform dir> links the staged
# WasmCrtFormat.cpp/WasmWide.cpp ahead of LIBDIR's archives; unset = the archives as they are. Exit 0 = pass.
set -u
M=${SWG_PORT_ROOT}; H=$(dirname "$(readlink -f "$0")")
L=$(readlink -f ${LIBDIR:-$M/build/current64}); export SWG_WASM64=1
[ -n "${SWG_SRC_TREE:-}" ] || export SWG_SRC_TREE=$M/.src-trees/$(sed -n 's/^tree=//p' $L/BUILDINFO)
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1; source $M/flags.sh
OUT=${OUT:-$M/logs/wasm64-tests}; mkdir -p $OUT; X=""
F=engine/shared/library/sharedFoundation/src/linux
[ -n "${PATCHED:-}" ] && X="-I$R/$F $PATCHED/$F/WasmCrtFormat.cpp $PATCHED/$F/WasmWide.cpp"
LIBS="$L/sharedFoundation.a $L/sharedMemoryManager.a $L/sharedDebug.a $L/sharedSynchronization.a $L/sharedThread.a $L/sharedLog.a $L/sharedFile.a $L/fileInterface.a $L/sharedCompression.a $L/zlib.a $L/sharedFoundation.a"
em++ $CXXFLAGS $INC -O2 $H/${TEST:-crt_float_msvc_test}.cpp $X -o $OUT/crt_float_msvc_test.js --embed-file $H/crt_float_msvc_native.tsv@/native.tsv \
  -sENVIRONMENT=node,worker -sEXIT_RUNTIME=1 -sPROXY_TO_PTHREAD=1 -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 \
  --js-library $R/wasm/win32/js/library_swg_win32.js -Wl,--start-group $LIBS -Wl,--end-group $LDFLAGS $SWG_CRT_WRAP $SWG_USERFS_LINK > $OUT/crt_float_msvc_test.build.log 2>&1 \
  || { grep -m8 -E "error" $OUT/crt_float_msvc_test.build.log; echo "crt_float_msvc_test=BUILD-FAIL"; exit 1; }
timeout 300 node $OUT/crt_float_msvc_test.js > $OUT/crt_float_msvc_test.out 2>&1; rc=$?
tail -5 $OUT/crt_float_msvc_test.out; exit $rc
