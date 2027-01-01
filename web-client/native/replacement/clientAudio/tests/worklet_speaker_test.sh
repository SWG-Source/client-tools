#!/usr/bin/env bash
# Build worklet_speaker_test as the shipped client links (wasm64 Memory64, main on a pthread, AudioWorklet device)
# and run it in muted headless chromium-automation.   tests/worklet_speaker_test.sh <outdir> <log>
set -euo pipefail
M=${SWG_PORT_ROOT}
MA=$M/third_party/miniaudio-0.11.23
W=${SWG_SRC_TREE:+$SWG_SRC_TREE/engine/client/library/clientAudio/src/win32}; W=${W:-$M/replacement/clientAudio/src/engine/client/library/clientAudio/src/win32}
T=$M/replacement/clientAudio/tests
O=$1; LOG=$2; mkdir -p "$O"
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
CF="-sMEMORY64=1 -std=gnu++17 -O2 -pthread -fwasm-exceptions -msimd128 -DSWG_MINIAUDIO -DSWG_WEB_AUDIO_WORKLET -Wno-deprecated-pragma -I$MA -I$W"
em++ $CF -c $W/GameAudio.cpp -o $O/GameAudio.o
# GameAudioWebAudio.cpp joined platform/ after freeze 115844; older trees take it from replacement/ (as build-wasm.sh does).
WA=$W/GameAudioWebAudio.cpp; [ -f $WA ] || WA=$M/replacement/clientAudio/src/engine/client/library/clientAudio/src/win32/GameAudioWebAudio.cpp
em++ $CF -c $WA -o $O/GameAudioWebAudio.o
em++ $CF -c $T/worklet_speaker_test.cpp -o $O/test.o
rm -f $O/ga.a; emar rcs $O/ga.a $O/GameAudio.o $O/GameAudioWebAudio.o
em++ $O/test.o $O/ga.a -sMEMORY64=1 -O2 -pthread -fwasm-exceptions -sPROXY_TO_PTHREAD=1 -sALLOW_BLOCKING_ON_MAIN_THREAD=0 -sMODULARIZE=1 \
  -sEXPORT_NAME=WorkletSpeaker -sENVIRONMENT=web,worker -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 -sALLOW_MEMORY_GROWTH=1 \
  -sINITIAL_MEMORY=64MB -sEXIT_RUNTIME=1 -Wno-pthreads-mem-growth -Wno-deprecated \
  -sAUDIO_WORKLET=1 -sWASM_WORKERS=1 -Wl,--undefined=swg_gameaudio_webaudio -o $O/worklet_speaker.mjs
node $T/worklet_speaker_test.mjs $O "$LOG"
