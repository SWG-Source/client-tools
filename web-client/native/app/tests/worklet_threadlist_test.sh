#!/usr/bin/env bash
# E5-304 regression (browser, muted chromium-automation): a failed AudioWorklet start (addModule rejected)
# leaves musl's thread list intact after heap reuse, keeps one entry per failed open, and a later open works.
# Compiles GameAudio from TREE (default master/src). Writes logs/wasm64-tests/worklet_threadlist_test.log.
set -uo pipefail
M=${SWG_PORT_ROOT}
TREE=${TREE:-$(readlink -f $M/src)}
LOG=$M/logs/wasm64-tests/worklet_threadlist_test.log; O=$M/logs/wasm64-tests/worklet_threadlist_test.build; mkdir -p $O
SWG_SRC_TREE=$TREE $M/replacement/clientAudio/tests/worklet_threadlist_test.sh $O $O/run.log > $O/build.log 2>&1; rc=$?
{ echo "tree $(basename $TREE) GameAudio.cpp $(sha256sum $TREE/engine/client/library/clientAudio/src/win32/GameAudio.cpp | cut -c1-16)"
  cat $O/run.log 2>/dev/null || tail -20 $O/build.log; } > $LOG
tail -n 1 $LOG; exit $rc
