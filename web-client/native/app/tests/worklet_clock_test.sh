#!/usr/bin/env bash
# CLOCK lane: sound runs at 1.00x real time (within 1%) on the real AudioWorklet device, wasm64, in muted headless
# chromium-automation: before and after unlock, at 4 to 144 frames/s, across a game-thread stall, for a movie, and after
# the browser suspends the device again. Source: SWG_SRC_TREE's clientAudio when set, else the live one; or GAMEAUDIO_DIR.
# Writes logs/wasm64-tests/worklet_clock_test.out.
set -uo pipefail
M=${SWG_PORT_ROOT}
MA=$M/third_party/miniaudio-0.11.23; T=$(cd "$(dirname "$0")" && pwd); N=worklet_clock_test
D=${SWG_SRC_TREE:+$SWG_SRC_TREE/engine/client/library/clientAudio/src/win32}; D=${D:-$M/platform/engine/client/library/clientAudio/src/win32}
W=${GAMEAUDIO_DIR:-$D}
O=${OUT:-$M/logs/wasm64-tests}/$N.build; LOG=${OUT:-$M/logs/wasm64-tests}/$N.out; mkdir -p $O
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
CF="-sMEMORY64=1 -O2 -pthread -fwasm-exceptions -msimd128"
em++ $CF -std=gnu++17 -DSWG_MINIAUDIO -DSWG_WEB_AUDIO_WORKLET -Wno-deprecated-pragma -I$MA -I$W -I$D $T/$N.cpp $D/GameAudioWebAudio.cpp \
  -sPROXY_TO_PTHREAD=1 -sALLOW_BLOCKING_ON_MAIN_THREAD=0 -sMODULARIZE=1 -sEXPORT_NAME=WorkletTest -sENVIRONMENT=web,worker \
  -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=64MB -sEXIT_RUNTIME=1 \
  -Wno-pthreads-mem-growth -sAUDIO_WORKLET=1 -sWASM_WORKERS=1 -Wl,--undefined=swg_gameaudio_webaudio \
  -o $O/worklet_test.mjs > $O/build.log 2>&1 || { tail $O/build.log; exit 2; }
{ echo "source $(sha256sum $W/GameAudio.cpp | cut -c1-16)"; node $T/$N.mjs $O $O/result.json 2>&1; } > $LOG
cat $LOG
grep -q "RESULT $N: 11 checks, 0 failures" $LOG && grep -q 'contexts \["suspended","running","suspended"\]' $LOG
