#!/usr/bin/env bash
# AV-06/AV-07: a suspended browser device must not freeze voices, EOS or movie PCM (wasm64 under node, plus host x64).
# Source: SWG_SRC_TREE's clientAudio when set, else the live replacement. Silent: offline mixer, no device.
# Writes logs/wasm64-tests/audio_suspended_clock_test.out.
set -uo pipefail
M=${SWG_PORT_ROOT}
MA=$M/third_party/miniaudio-0.11.23
W=${SWG_SRC_TREE:+$SWG_SRC_TREE/engine/client/library/clientAudio/src/win32}; W=${W:-$M/replacement/clientAudio/src/engine/client/library/clientAudio/src/win32}
T=$M/app/tests; N=audio_suspended_clock_test; O=${OUT:-$M/logs/wasm64-tests}/$N.build; LOG=${OUT:-$M/logs/wasm64-tests}/$N.out; mkdir -p $O
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
g++ -std=c++17 -O2 -DSWG_GAMEAUDIO_NULL_DEVICE -DSWG_MOVIE_AUDIO_HOOKS -DMA_ENABLE_ONLY_SPECIFIC_BACKENDS -DMA_ENABLE_NULL -I$MA -I$W $T/$N.cpp \
  -lpthread -ldl -lm -o $O/host > $O/build.log 2>&1 || { tail $O/build.log; exit 2; }
em++ -sMEMORY64=1 -std=c++17 -O2 -pthread -I$MA -I$W $T/$N.cpp --pre-js $M/replacement/clientAudio/tests/silent_webaudio.js \
  -sSTACK_SIZE=1048576 -sNODERAWFS=1 -sEXIT_RUNTIME=1 -sALLOW_MEMORY_GROWTH=1 -Wno-pthreads-mem-growth -Wno-deprecated -Wno-deprecated-pragma -o $O/wasm64.js >> $O/build.log 2>&1 || { tail $O/build.log; exit 2; }
$O/host > $O/host.txt 2>&1; h=$?; node $O/wasm64.js > $O/wasm64.txt 2>&1; w=$?
n=$(grep -h "checks, " $O/host.txt $O/wasm64.txt | awk '{s+=$2} END {print s+0}'); f=$(grep -h "checks, " $O/host.txt $O/wasm64.txt | awk '{s+=$4} END {print s+0}')
[ $h = 0 ] && [ $w = 0 ] || f=$((f+1))
{ echo "source $(sha256sum $W/GameAudio.cpp | cut -c1-16)"; echo "== host x64"; cat $O/host.txt; echo "== wasm64 (node)"; cat $O/wasm64.txt
  echo "$N: $n checks, $f failures"; } > $LOG
tail -n 1 $LOG; [ $f = 0 ]
