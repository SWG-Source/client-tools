#!/usr/bin/env bash
# Speaker configurations on the shipped browser device (wasm64, AudioWorklet, main on a pthread), in muted
# headless chromium-automation. Runs replacement/clientAudio/tests/worklet_speaker_test.sh and writes
# logs/wasm64-tests/worklet_speaker_test.log. Compiles GameAudio from TREE (default: master/src).
set -uo pipefail
M=${SWG_PORT_ROOT}
TREE=${TREE:-$(readlink -f $M/src)}
W=$TREE/engine/client/library/clientAudio/src/win32
LOG=$M/logs/wasm64-tests/worklet_speaker_test.log; O=$M/logs/wasm64-tests/worklet_speaker_test.build
mkdir -p $O
SWG_SRC_TREE=$TREE $M/replacement/clientAudio/tests/worklet_speaker_test.sh $O $O/run.log > $O/build.log 2>&1; rc=$?
{ echo "tree $(basename $TREE)"
  for f in GameAudio.cpp GameAudio.h GameAudioWebAudio.cpp GameAudioMilesSpeakers.h; do echo "source $f $(sha256sum $W/$f 2>/dev/null | cut -c1-16 || echo absent)"; done
  cat $O/run.log 2>/dev/null || tail -20 $O/build.log; } > $LOG
cat $LOG | tail -3; exit $rc
