#!/usr/bin/env bash
# Build and run Heron's audiotest (ported) against the replacement GameAudio on both targets.
#   tests/run.sh <outdir> [game folder]   (game folder optional: archive decode pass)
# Host: miniaudio null backend only; no audio device is opened. Wasm: node + silent Web Audio stand-in.
set -uo pipefail
M=${SWG_PORT_ROOT}
MA=$M/third_party/miniaudio-0.11.23
W=$M/replacement/clientAudio/src/engine/client/library/clientAudio/src/win32
T=$M/replacement/clientAudio/tests
O=$1; G=${2:-}; mkdir -p "$O"; cd "$O"
echo "miniaudio: $(sha256sum $MA/miniaudio.h | cut -c1-16)"
g++ -std=c++17 -O2 -DSWG_GAMEAUDIO_NULL_DEVICE -DMA_ENABLE_ONLY_SPECIFIC_BACKENDS -DMA_ENABLE_NULL \
  -I$MA -I$W $W/GameAudio.cpp $T/audiotest_port.cpp -lpthread -ldl -lm -o audiotest_host || exit 1
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
em++ -std=c++17 -O2 -pthread -I$MA -I$W $W/GameAudio.cpp $T/audiotest_port.cpp --pre-js $T/silent_webaudio.js \
  -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 -sNODERAWFS=1 -sEXIT_RUNTIME=1 -sALLOW_MEMORY_GROWTH=1 -Wno-pthreads-mem-growth -Wno-deprecated-pragma -o audiotest_wasm.js || exit 1
g++ -std=c++17 -O2 -DSWG_MOVIE_AUDIO_HOOKS -DSWG_GAMEAUDIO_NULL_DEVICE -DMA_ENABLE_ONLY_SPECIFIC_BACKENDS -DMA_ENABLE_NULL \
  -I$MA -I$W $W/GameAudio.cpp $T/movie_audio_test.cpp -lpthread -lm -o movie_host || exit 1
em++ -std=c++17 -O2 -pthread -I$MA -I$W $W/GameAudio.cpp $T/movie_audio_test.cpp -sSTACK_SIZE=1048576 -sEXIT_RUNTIME=1 \
  -sALLOW_MEMORY_GROWTH=1 -Wno-pthreads-mem-growth -Wno-deprecated-pragma -o movie_wasm.js || exit 1
feed() { if [ -n "$G" ]; then python3 -I $T/feed_archive_audio.py "$G"; else printf "\0\0\0\0"; fi; }
rc=0
echo "=== host (null backend)"; feed | ./audiotest_host; s=$?; echo "exit=$s"; [ $s = 0 ] || rc=1
echo "=== wasm (node)"; feed | node audiotest_wasm.js; s=$?; echo "exit=$s"; [ $s = 0 ] || rc=1
echo "=== movie audio host"; ./movie_host; s=$?; echo "exit=$s"; [ $s = 0 ] || rc=1
echo "=== movie audio wasm (node)"; node movie_wasm.js; s=$?; echo "exit=$s"; [ $s = 0 ] || rc=1
exit $rc
