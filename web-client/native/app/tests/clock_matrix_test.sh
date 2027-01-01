#!/usr/bin/env bash
# clock_matrix_test.sh: the input clock matrices (planet/input-resume185, board
# 19:43 boot-origin.patch) as a flywheel runner, so the event-clock fix stays locked. Builds clock_matrix_test/mapping.cpp
# (GetTickCount vs swg_win32_tick_at(emscripten_get_now()) over 32 reads, rc 1 on any disagreement beyond 16 ms) with
# run-wasm64.sh's own flags and link against LIBDIR + the tree (SWG_SRC_TREE), then runs it under node with
#   pulses.cjs: COUNT {0,1,7,8} x PHASE {3,4,5}           (12 repeated-pause patterns)
#   stall.cjs:  PAUSE_AT {1..6} x PAUSE_MS {0,7,31.25,62.5,125} (30 single-pause cases)
# Every case is one check (rc 0 and a STAMP line). Red on 185855 (pulses 3/12, stall 3/30), green with boot-origin.
# Output: $OUT/clock_matrix_test.out ("clock_matrix_test: 42 checks, F failures"). Exit 0 = pass.
set -u
M=${SWG_PORT_ROOT}; D=$M/app/tests/clock_matrix_test
OUT=${OUT:-$M/logs/wasm64-tests}; mkdir -p $OUT; LOG=$OUT/clock_matrix_test.out
export SWG_WASM64=1
source <(sed -n '1,/^rc=0; summary=""/p' $M/app/tests/run-wasm64.sh)   # CXXFLAGS/INC/TINC/LINK/LIBS, run(); L=LIBDIR, R=tree
em++ $CXXFLAGS $INC $TINC $D/mapping.cpp -o $OUT/clock_matrix_mapping.js $LINK > $OUT/clock_matrix_test.build.log 2>&1 \
  || { echo "clock_matrix_test: BUILD FAIL" | tee $LOG; grep -m8 error $OUT/clock_matrix_test.build.log; exit 2; }
n=0; f=0
{ echo "# tree=$(basename ${R:-?}) set=$L"
  for c in 0 1 7 8; do for ph in 3 4 5; do n=$((n+1)); r=0
    o=$(PHASE=$ph COUNT=$c timeout 10 node --require $D/pulses.cjs $OUT/clock_matrix_mapping.js 2>&1) || r=$?
    s=$(echo "$o" | grep -m1 '^STAMP'); [ $r = 0 ] && [ -n "$s" ] && echo "ok pulses count=$c phase=$ph $s" || { f=$((f+1)); echo "FAIL pulses count=$c phase=$ph rc=$r ${s:-no STAMP}"; }
  done; done
  for p in 1 2 3 4 5 6; do for st in 0 7 31.25 62.5 125; do n=$((n+1)); r=0
    o=$(PAUSE_AT=$p PAUSE_MS=$st timeout 10 node --require $D/stall.cjs $OUT/clock_matrix_mapping.js 2>&1) || r=$?
    s=$(echo "$o" | grep -m1 '^STAMP'); [ $r = 0 ] && [ -n "$s" ] && echo "ok stall pause_at=$p step=$st $s" || { f=$((f+1)); echo "FAIL stall pause_at=$p step=$st rc=$r ${s:-no STAMP}"; }
  done; done
  echo "clock_matrix_test: $n checks, $f failures"; } > $LOG
tail -1 $LOG; [ $f = 0 ]
