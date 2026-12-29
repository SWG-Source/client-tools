#!/usr/bin/env bash
# varargs_nonpod_test.sh: flywheel runner for the shared native+browser non-POD
# varargs fix (proposed/win32-align/varargs/varargs-nonpod.patch ca7b49c2, upstream client-tools b695767e6; landed by
# Claude for Codex (paused) per the owner; native copy proposed/native-shared/varargs-nonpod/). Judges the FROZEN tree
# (SWG_SRC_TREE) and LIBDIR's archives:
#  A. runtime (4 checks): the Tell, unknown-cluster and missing-waypoint statements, copied verbatim from the tree by
#     varargs_nonpod_gen.sh, run in node; an unpatched tree traps (RuntimeError: unreachable) on tell/login/planetmap.
#  B. compile (12 checks): each TU the patch touches is compiled -fsyntax-only with the tree's wasm64 flags for its
#     library plus -Werror=non-pod-varargs, so all 17 sites (GU-01..17) are covered, not only the three in A.
# Output: $OUT/varargs_nonpod_test.out ("varargs_nonpod_test: N checks, F failures"). Exit 0 = pass.
set -u
M=${SWG_PORT_ROOT}
T=$(readlink -f ${SWG_SRC_TREE:-$M/src}); L=$(readlink -f ${LIBDIR:-$M/build/current64})
OUT=${OUT:-$M/logs/wasm64-tests}; mkdir -p $OUT; O=$OUT/varargs_nonpod_test.build; rm -rf $O; mkdir -p $O
LOG=$OUT/varargs_nonpod_test.out; H=$M/app/tests
export SWG_WASM64=1 SWG_SRC_TREE=$T
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source $M/flags.sh
LIBS="$L/sharedFoundation.a $L/sharedMemoryManager.a $L/sharedDebug.a $L/sharedSynchronization.a $L/sharedThread.a $L/sharedLog.a $L/sharedFile.a $L/fileInterface.a $L/sharedCompression.a $L/zlib.a $L/archive.a $L/sharedRegex.a $L/sharedFoundation.a"
LINK="-O2 -sENVIRONMENT=node,worker -sEXIT_RUNTIME=1 -sPROXY_TO_PTHREAD=1 -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 --js-library $R/wasm/win32/js/library_swg_win32.js -Wl,--start-group $LIBS -Wl,--end-group $LDFLAGS $SWG_CRT_WRAP $SWG_USERFS_LINK"
# lib:group:path of every TU the patch touches
TUS="clientGame:client:engine/client/library/clientGame/src/shared/object/ClientObject.cpp
clientGame:client:engine/client/library/clientGame/src/shared/objectTemplate/ClientDataFile_DestructionSequence.cpp
clientGame:client:engine/client/library/clientGame/src/shared/space/ShipComponentPowerEffectsManagerClient.cpp
clientGame:client:engine/client/library/clientGame/src/shared/synchronizedUi/ClientInstallationSynchronizedUi.cpp
clientUserInterface:client:engine/client/library/clientUserInterface/src/shared/core/CuiChatRoomManager.cpp
clientUserInterface:client:engine/client/library/clientUserInterface/src/shared/core/CuiLoginManager.cpp
clientUserInterface:client:engine/client/library/clientUserInterface/src/shared/page/CuiHueObject.cpp
swgClientUserInterface:game-client:game/client/library/swgClientUserInterface/src/shared/page/SwgCuiGroup.cpp
swgClientUserInterface:game-client:game/client/library/swgClientUserInterface/src/shared/page/SwgCuiPlanetMap.cpp
swgClientUserInterface:game-client:game/client/library/swgClientUserInterface/src/shared/page/SwgCuiQuestBuilder.cpp
swgClientUserInterface:game-client:game/client/library/swgClientUserInterface/src/shared/page/SwgCuiSpaceMiningSale.cpp
swgClientUserInterface:game-client:game/client/library/swgClientUserInterface/src/shared/parser/SwgCuiCommandParserMount.cpp"
n=0; f=0
{
  echo "# tree=$(basename $T) set=$L"
  if bash $H/varargs_nonpod_gen.sh $T $O/inc > $O/gen.log 2>&1 && \
     em++ $CXXFLAGS $INC -I$O/inc $H/varargs_nonpod_test.cpp -o $O/t.js $LINK > $O/build.log 2>&1; then
    for c in tell-surname tell login planetmap; do n=$((n+1))
      timeout 120 node $O/t.js $c > $O/run.$c.out 2>&1; e=$?
      if [ $e = 0 ] && grep -q '^ok ' $O/run.$c.out && ! grep -q 'RuntimeError' $O/run.$c.out; then echo "ok runtime $c: $(grep -m1 '^ok ' $O/run.$c.out)"
      else f=$((f+1)); echo "FAIL runtime $c rc=$e: $(grep -m1 -E 'RuntimeError|^FAIL' $O/run.$c.out | cut -c1-200)"; fi
    done
  else n=$((n+4)); f=$((f+4)); echo "FAIL runtime: gen/build failed: $(grep -m2 -E 'error|gen:' $O/gen.log $O/build.log | cut -c1-200)"; fi
  while IFS=: read -r lib grp p; do n=$((n+1)); k=$(basename $p .cpp)
    if em++ $CXXFLAGS -DSWG_MINIAUDIO -Werror=non-pod-varargs -fsyntax-only $(lib_inc $lib $grp | tr '\n' ' ') $INC $T/$p > $O/tu.$k.log 2>&1; then
      echo "ok compile $p: no non-POD varargs (sha256 $(sha256sum < $T/$p | cut -c1-12))"
    else f=$((f+1)); echo "FAIL compile $p: $(grep -c 'non-pod-varargs' $O/tu.$k.log) non-POD varargs error(s); $(grep -m1 ' error: ' $O/tu.$k.log | sed "s|$T/||" | cut -c1-200)"; fi
  done <<< "$TUS"
  echo "varargs_nonpod_test: $n checks, $f failures"
} > $LOG
tail -1 $LOG; [ $f = 0 ]
