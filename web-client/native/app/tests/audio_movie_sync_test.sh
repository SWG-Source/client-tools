#!/usr/bin/env bash
# R2-AV-02 / R2-AV-06: movie sound returns to the picture's clock (host x64 and wasm64 under node). Silent.
# Source: SWG_SRC_TREE when set, else master/platform; or AUDIO2_DIR (GameAudio.cpp with a Bink/ folder beside it).
set -uo pipefail
M=${SWG_PORT_ROOT}; MA=$M/third_party/miniaudio-0.11.23
T=$(cd "$(dirname "$0")" && pwd); N=audio_movie_sync_test; O=${OUT:-$M/logs/wasm64-tests}/$N.build; LOG=${OUT:-$M/logs/wasm64-tests}/$N.out; mkdir -p $O
L=${SWG_SRC_TREE:-$M/platform}/engine/client/library; W=${AUDIO2_DIR:-$O/src}
if [ -z "${AUDIO2_DIR:-}" ]; then rm -rf $W; mkdir -p $W/Bink; cp $L/clientAudio/src/win32/GameAudio* $W/; cp $L/clientGraphics/src/Bink/* $W/Bink/; fi
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
g++ -std=c++17 -O2 -DSWG_GAMEAUDIO_NULL_DEVICE -DSWG_MOVIE_AUDIO_HOOKS -DMA_ENABLE_ONLY_SPECIFIC_BACKENDS -DMA_ENABLE_NULL -I$MA -I$W $T/$N.cpp -lpthread -ldl -lm -o $O/host > $O/build.log 2>&1 || { tail -20 $O/build.log; exit 2; }
em++ -sMEMORY64=1 -std=c++17 -O2 -pthread -I$MA -I$W $T/$N.cpp --pre-js $M/replacement/clientAudio/tests/silent_webaudio.js -sPTHREAD_POOL_SIZE=2 -sPROXY_TO_PTHREAD=1 \
  -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 -sNODERAWFS=1 -sEXIT_RUNTIME=1 -sALLOW_MEMORY_GROWTH=1 -Wno-pthreads-mem-growth -Wno-deprecated -Wno-deprecated-pragma -o $O/wasm64.js >> $O/build.log 2>&1 || { tail -20 $O/build.log; exit 2; }
$O/host > $O/host.txt 2>&1; h=$?; node $O/wasm64.js > $O/wasm64.txt 2>&1; w=$?
n=$(grep -h "checks, " $O/host.txt $O/wasm64.txt | awk '{s+=$2} END {print s+0}'); f=$(grep -h "checks, " $O/host.txt $O/wasm64.txt | awk '{s+=$4} END {print s+0}')
[ $h = 0 ] && [ $w = 0 ] || [ $f -gt 0 ] || f=1
{ echo "source GameAudio $(sha256sum $W/GameAudio.cpp | cut -c1-16) MoviePlayer $(sha256sum $W/Bink/MoviePlayer.cpp | cut -c1-16)"; echo "== host x64"; cat $O/host.txt; echo "== wasm64 (node)"; cat $O/wasm64.txt
  echo "$N: $n checks, $f failures"; } > $LOG
cat $LOG; [ $f = 0 ]
