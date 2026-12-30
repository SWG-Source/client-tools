#!/usr/bin/env bash
# Speaker configurations on the main-thread ScriptProcessor device path (#ifdef __EMSCRIPTEN__ branch of
# GameAudio::start) built as wasm64 under node with tests/silent_webaudio.js (fake destination maxChannelCount), plus
# the host x64 null-device path. Writes logs/wasm64-tests/audio_speaker_device_test.out.
set -uo pipefail
M=${SWG_PORT_ROOT}
MA=$M/third_party/miniaudio-0.11.23
# Source: the frozen tree when SWG_SRC_TREE is set (flywheel/prove.sh, run-wasm64.sh), else the live replacement.
W=${SWG_SRC_TREE:+$SWG_SRC_TREE/engine/client/library/clientAudio/src/win32}; W=${W:-$M/replacement/clientAudio/src/engine/client/library/clientAudio/src/win32}
T=$M/replacement/clientAudio/tests
O=${OUT:-$M/logs/wasm64-tests}/audio_speaker_device_test.build; LOG=${OUT:-$M/logs/wasm64-tests}/audio_speaker_device_test.out; mkdir -p $O
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
g++ -std=c++17 -O2 -DSWG_GAMEAUDIO_NULL_DEVICE -DMA_ENABLE_ONLY_SPECIFIC_BACKENDS -DMA_ENABLE_NULL -I$MA -I$W $W/GameAudio.cpp $T/speaker_device_test.cpp \
  -lpthread -ldl -lm -o $O/host > $O/build.log 2>&1 || { cat $O/build.log; exit 2; }
em++ -sMEMORY64=1 -std=c++17 -O2 -pthread -I$MA -I$W $W/GameAudio.cpp $T/speaker_device_test.cpp --pre-js $T/silent_webaudio.js \
  -sSTACK_SIZE=1048576 -sEXIT_RUNTIME=1 -sALLOW_MEMORY_GROWTH=1 -Wno-pthreads-mem-growth -Wno-deprecated -o $O/wasm64.js >> $O/build.log 2>&1 || { tail $O/build.log; exit 2; }
$O/host > $O/host.txt; h=$?; node $O/wasm64.js > $O/wasm64.txt 2>&1; w=$?
n=$(cat $O/host.txt $O/wasm64.txt | grep -c -E '^.{28} (ok|FAIL):'); f=$(cat $O/host.txt $O/wasm64.txt | grep -c -E '^.{28} FAIL')
{ echo "== host x64 (null device)"; cat $O/host.txt; echo "== wasm64 (node, ScriptProcessor path)"; cat $O/wasm64.txt
  [ $h = 0 ] && [ $w = 0 ] || f=$((f+1)); echo "audio_speaker_device_test: $n checks, $f failures"; } > $LOG
tail -1 $LOG; [ $f = 0 ]
