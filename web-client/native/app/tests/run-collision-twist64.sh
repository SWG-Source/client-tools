#!/usr/bin/env bash
# run-collision-twist64.sh: collision_twist_test as wasm64 under node. CollisionUtils.cpp is
# compiled from the tree under test (SWG_SRC_TREE, else live src) with sharedCollision's include dirs and linked ahead
# of LIBDIR's archives. Output: $OUT/collision_twist_test.out (default logs/wasm64-tests/collision_twist). Exit 0 = pass.
set -u
export SWG_WASM64=${SWG_WASM64:-1}
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source ${SWG_PORT_ROOT}/flags.sh
L=${LIBDIR:-$M/build/current64}; OUT=${OUT:-$M/logs/wasm64-tests/collision_twist}; mkdir -p $OUT; export TMPDIR=$OUT
SRC=${COLLISION_SRC:-$R/engine/shared/library/sharedCollision/src/shared/core/CollisionUtils.cpp}
CI="$(lib_inc sharedCollision shared) -I$R/engine/shared/library/sharedCollision/src/shared/core"
em++ $CXXFLAGS $INC $CI -O2 -c $SRC -o $OUT/CollisionUtils.o 2> $OUT/CollisionUtils.build.log || { grep -m10 error $OUT/CollisionUtils.build.log; exit 2; }
em++ $CXXFLAGS $INC -O2 -c $M/app/tests/collision_twist_test.cpp -o $OUT/collision_twist_test.o 2> $OUT/test.build.log || { grep -m10 error $OUT/test.build.log; exit 2; }
LIBS="$L/sharedCollision.a $L/sharedMath.a $L/sharedFoundation.a $L/sharedMemoryManager.a $L/sharedDebug.a $L/sharedSynchronization.a $L/sharedThread.a $L/sharedLog.a $L/sharedFile.a $L/fileInterface.a $L/sharedCompression.a $L/zlib.a $L/sharedFoundation.a"
em++ -O2 $OUT/collision_twist_test.o $OUT/CollisionUtils.o -sENVIRONMENT=node,worker -sEXIT_RUNTIME=1 -sPROXY_TO_PTHREAD=1 -sALLOW_MEMORY_GROWTH=1 \
  -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 --js-library $R/wasm/win32/js/library_swg_win32.js $SWG_USERFS_LINK \
  -Wl,--start-group $LIBS -Wl,--end-group $LDFLAGS $SWG_CRT_WRAP -o $OUT/collision_twist_test.js 2> $OUT/link.log || { grep -m20 "error" $OUT/link.log; exit 2; }
grep -c "faster_normalize\|_mm_sqrt" <(em++ $CXXFLAGS $INC $CI -E $SRC 2>/dev/null) > $OUT/preprocessed-native-branch.txt
timeout 600 node $OUT/collision_twist_test.js > $OUT/collision_twist_test.out 2>&1; rc=$?
tail -4 $OUT/collision_twist_test.out; echo "collision_twist_test rc=$rc ($L, $SRC)"; exit $rc
