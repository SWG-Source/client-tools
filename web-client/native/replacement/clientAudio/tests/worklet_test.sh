#!/usr/bin/env bash
# Build worklet_device_test as the shipped client links (main on a pthread, AudioWorklet device) and run it in
# muted headless chromium-automation.   tests/worklet_test.sh <outdir> [seconds] [spec]
# SWG_WASM64=1: Memory64 build (the shipping target).
# Also checks the opt-in: the same archive linked strictly WITHOUT the worklet flags must link and report no device.
set -euo pipefail
M=${SWG_PORT_ROOT}
MA=$M/third_party/miniaudio-0.11.23
W=$M/replacement/clientAudio/src/engine/client/library/clientAudio/src/win32
T=$M/replacement/clientAudio/tests
O=$1; mkdir -p "$O" "$O/plain"
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
W64=""; [ "${SWG_WASM64:-0}" = 1 ] && W64="-sMEMORY64=1"
CF="$W64 -std=gnu++17 -O2 -pthread -fwasm-exceptions -msimd128 -DSWG_MINIAUDIO -DSWG_WEB_AUDIO_WORKLET -Wno-deprecated-pragma -I$MA -I$W"
em++ $CF -c $W/GameAudio.cpp -o $O/GameAudio.o
em++ $CF -c $W/GameAudioWebAudio.cpp -o $O/GameAudioWebAudio.o
em++ $CF -c $T/worklet_device_test.cpp -o $O/test.o
rm -f $O/ga.a; emar rcs $O/ga.a $O/GameAudio.o $O/GameAudioWebAudio.o
COMMON="$W64 -O2 -pthread -fwasm-exceptions -sPROXY_TO_PTHREAD=1 -sALLOW_BLOCKING_ON_MAIN_THREAD=0 -sMODULARIZE=1 -sEXPORT_NAME=WorkletTest \
  -sENVIRONMENT=web,worker -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=64MB \
  -sEXIT_RUNTIME=1 -Wno-pthreads-mem-growth"
em++ $O/test.o $O/ga.a $COMMON -sAUDIO_WORKLET=1 -sWASM_WORKERS=1 -Wl,--undefined=swg_gameaudio_webaudio -o $O/worklet_test.mjs
em++ $O/test.o $O/ga.a $COMMON -sERROR_ON_UNDEFINED_SYMBOLS=1 -o $O/plain/worklet_test.mjs
echo "plain link (no worklet flags, strict): ok; worklet symbols in its JS: $(grep -c emscripten_create_audio_context $O/plain/worklet_test.mjs || true)"
node $T/worklet_device_test.mjs $O $O/result.json "${2:-12}" "${3:-2}"
