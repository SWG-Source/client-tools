#!/usr/bin/env bash
# nebula_order_test.sh: UB-02, the seeded draw order of nebula quads (shared patch
# proposed/native-shared/nebula-draw-order). Judges the frozen tree's ClientNebula.cpp against 60 rotations made by the
# native x64 instructions (tolerance 1e-5: the native CRT's cosf/sinf are not emulated). Exit 0 = pass.
set -u
M=${SWG_PORT_ROOT}
T=$(readlink -f ${SWG_SRC_TREE:-$M/src}); L=$(readlink -f ${LIBDIR:-$M/build/current64}); H=$M/app/tests
CPP=${NEBULA_CPP:-$T/engine/client/library/clientGame/src/shared/space/ClientNebula.cpp}
OUT=${OUT:-$M/logs/wasm64-tests}; mkdir -p $OUT; O=$OUT/nebula_order_test.build; rm -rf $O; mkdir -p $O; LOG=$OUT/nebula_order_test.out
export SWG_WASM64=1 SWG_SRC_TREE=$T
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source $M/flags.sh
python3 -I -c 'import sys; print(",".join(str(b) for b in open(sys.argv[1],"rb").read()))' $H/nebula_native.txt > $O/nebula_native.inc
sed -n '/world oriented quads/,/colorOriented/p' $CPP | tr -d '\r' | sed -n '/^\t\t{/,/colorOriented/{/^\t\t{/d;/colorOriented/d;p}' > $O/nebula_rotation.inc
S=""; for a in sharedUtility sharedMath sharedRandom sharedMathArchive sharedFoundation sharedMemoryManager sharedDebug sharedSynchronization sharedThread sharedLog sharedFile fileInterface sharedCompression zlib archive sharedRegex sharedObject sharedXml libxml2 unicode localization; do [ -f $L/$a.a ] && S="$S $L/$a.a"; done
{
  echo "# tree=$(basename $T) set=$L"
  if em++ $CXXFLAGS $(lib_inc clientGame client | tr '\n' ' ') $INC -I$O $H/nebula_order_test.cpp -o $O/t.js -O2 -sENVIRONMENT=node,worker -sEXIT_RUNTIME=1 \
     -sPROXY_TO_PTHREAD=1 -sALLOW_MEMORY_GROWTH=1 --js-library $R/wasm/win32/js/library_swg_win32.js -Wl,--start-group $S -Wl,--end-group $LDFLAGS $SWG_CRT_WRAP $SWG_USERFS_LINK > $O/build.log 2>&1; then
    timeout 60 node $O/t.js 2>&1; f=$?
  else echo "FAIL build: $(grep -m3 -E 'error|undefined' $O/build.log | cut -c1-300)"; echo "nebula_order_test: FAILED"; f=1; fi
} > $LOG
tail -1 $LOG; exit $f
