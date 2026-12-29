#!/usr/bin/env bash
# texture_race_test.sh: flywheel runner for the 09d72bdb4 texture reference-race port
# (proposed/win32-align/texture-race, Codex OK 18:47). Same build as that proposal's test/run.sh, but it compiles the
# FROZEN tree's Texture.cpp, TextureList.cpp and TextureFormatInfo.cpp (SWG_SRC_TREE) and links LIBDIR's archives, so it
# judges exactly the tree+set being proven. Runs: TR_RUNS (3) x 1 game thread + TR_RUNS x 4 game threads, plus the
# loader thread, TR_ITER (200000) iterations each; every run is one check (PASS line, no FATAL, no trap).
# A stress test: it does not show that this race caused any crash seen in the real game.
# Output: $OUT/texture_race_test.out ("texture_race_test: N checks, F failures"). Exit 0 = pass.
set -u
M=${SWG_PORT_ROOT}
T=$(readlink -f ${SWG_SRC_TREE:-$M/src}); G=$T/engine/client/library/clientGraphics/src/shared
L=$(readlink -f ${LIBDIR:-$M/build/current64}); OUT=${OUT:-$M/logs/wasm64-tests}; mkdir -p $OUT
RUNS=${TR_RUNS:-3}; ITER=${TR_ITER:-200000}; O=$OUT/texture_race_test.build; mkdir -p $O; LOG=$OUT/texture_race_test.out
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
FL=$($M/logs/sdk-burn/tools/flagsfor.sh $T clientGraphics client)
STL=$L/libstlport.a; [ -f $STL ] || STL=$M/stlport/lib64/libstlport.a
LIBS="$L/fileInterface.a $L/sharedFoundation.a $L/sharedSynchronization.a $L/sharedDebug.a $L/sharedThread.a $L/sharedMemoryManager.a $STL"
{
  for f in TextureFormatInfo Texture TextureList; do em++ $FL -O2 -I$G -c $G/$f.cpp -o $O/$f.o || exit 3; done
  em++ $FL -O2 -c $M/app/tests/texture_race_test.cpp -o $O/test.o || exit 3
  em++ -O2 -pthread -fwasm-exceptions -sMEMORY64=1 -sPTHREAD_POOL_SIZE=6 -sINITIAL_MEMORY=268435456 \
    -sERROR_ON_UNDEFINED_SYMBOLS=0 -sENVIRONMENT=node -sEXIT_RUNTIME=1 \
    $O/test.o $O/Texture.o $O/TextureList.o $O/TextureFormatInfo.o $LIBS -o $O/texture_race_test.js || exit 3
} > $OUT/texture_race_test.build.log 2>&1 || { echo "texture_race_test: BUILD FAIL" | tee $LOG; grep -m8 error $OUT/texture_race_test.build.log; exit 2; }
n=0; f=0
{ echo "# tree=$(basename $T) set=$L sha256(Texture.cpp)=$(sha256sum < $G/Texture.cpp | cut -c1-12) sha256(TextureList.cpp)=$(sha256sum < $G/TextureList.cpp | cut -c1-12)"
  for th in 1 4; do for i in $(seq 1 $RUNS); do
    n=$((n+1)); timeout 300 node $O/texture_race_test.js $th $ITER > $O/run-$th-$i.log 2>&1; rc=$?
    if grep -q '^PASS' $O/run-$th-$i.log && ! grep -q 'FATAL\|RuntimeError' $O/run-$th-$i.log; then echo "run threads=$th #$i: $(grep -m1 '^PASS' $O/run-$th-$i.log)"
    else f=$((f+1)); echo "run threads=$th #$i: FAIL rc=$rc $(grep -m1 -E '^FAIL|FATAL|RuntimeError|Error' $O/run-$th-$i.log | cut -c1-200)"; fi
  done; done
  echo "texture_race_test: $n checks, $f failures"; } > $LOG
tail -1 $LOG; [ $f = 0 ]
