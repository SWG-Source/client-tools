#!/usr/bin/env bash
# quest_timer_test.sh: R2-W32-07.
# 1. The frozen tree's SwgCuiQuestHelper.cpp must convert timeLeft through 64 bits (native: cvttss2si r64, low 32 bits).
# 2. Under wasm64 the 64-bit cast must match native for every expired/remaining value tested, and the old cast must not
#    (the test's own red check, so a toolchain that happened to agree would be noticed). Exit 0 = pass.
set -u
M=${SWG_PORT_ROOT}
T=$(readlink -f ${SWG_SRC_TREE:-$M/src}); H=$(cd "$(dirname "$0")" && pwd)
F=$T/game/client/library/swgClientUserInterface/src/shared/page/SwgCuiQuestHelper.cpp
OUT=${OUT:-$M/logs/wasm64-tests}; mkdir -p $OUT; O=$OUT/quest_timer_test.build; rm -rf $O; mkdir -p $O; LOG=$OUT/quest_timer_test.out
export SWG_WASM64=1 SWG_SRC_TREE=$T
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source $M/flags.sh
{
  echo "# tree=$(basename $T)"; f=0
  if grep -q 'static_cast<unsigned int>(static_cast<__int64>(data.timeLeft))' "$F"; then echo "ok   tree converts timeLeft through 64 bits"
  else echo "FAIL tree still casts timeLeft straight to unsigned (R2-W32-07)"; f=1; fi
  if em++ -O2 -sMEMORY64=1 -sENVIRONMENT=node -sEXIT_RUNTIME=1 $H/quest_timer_test.cpp -o $O/t.js > $O/build.log 2>&1; then
    timeout 120 node $O/t.js || f=1
    if timeout 120 node $O/t.js old > $O/old.log 2>&1; then echo "FAIL old cast also matches native (test cannot see the bug)"; f=1
    else echo "ok   old cast differs from native on $(sed -n 's/.*checks, \([0-9]*\) failures.*/\1/p' $O/old.log) values (expected red side)"; fi
  else echo "FAIL build: $(grep -m3 error $O/build.log | cut -c1-300)"; f=1; fi
  [ $f = 0 ] && echo "quest_timer_test: PASS" || echo "quest_timer_test: FAILED"
} > $LOG 2>&1
tail -1 $LOG; [ $f = 0 ] 2>/dev/null; grep -q "quest_timer_test: PASS" $LOG
