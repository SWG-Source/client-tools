#!/usr/bin/env bash
# E5-419: GameAudio output resampler row bounds, and non-finite 3D geometry silent as in Miles (wasm64 under node, plus host x64). Source: SWG_SRC_TREE's
# clientAudio when set, else the live replacement. Writes logs/wasm64-tests/audio_resampler_phase_test.out.
set -uo pipefail
M=${SWG_PORT_ROOT}
MA=$M/third_party/miniaudio-0.11.23
W=${SWG_SRC_TREE:+$SWG_SRC_TREE/engine/client/library/clientAudio/src/win32}; W=${W:-$M/replacement/clientAudio/src/engine/client/library/clientAudio/src/win32}
T=$M/app/tests; O=${OUT:-$M/logs/wasm64-tests}/audio_resampler_phase_test.build; LOG=${OUT:-$M/logs/wasm64-tests}/audio_resampler_phase_test.out; mkdir -p $O
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
g++ -std=c++17 -O2 -DSWG_GAMEAUDIO_NULL_DEVICE -DMA_ENABLE_ONLY_SPECIFIC_BACKENDS -DMA_ENABLE_NULL -I$MA -I$W $T/audio_resampler_phase_test.cpp \
  -lpthread -ldl -lm -o $O/host > $O/build.log 2>&1 || { tail $O/build.log; exit 2; }
em++ -sMEMORY64=1 -std=c++17 -O2 -pthread -I$MA -I$W $T/audio_resampler_phase_test.cpp --pre-js $M/replacement/clientAudio/tests/silent_webaudio.js \
  -sSTACK_SIZE=1048576 -sEXIT_RUNTIME=1 -sALLOW_MEMORY_GROWTH=1 -Wno-pthreads-mem-growth -Wno-deprecated -Wno-deprecated-pragma -o $O/wasm64.js >> $O/build.log 2>&1 || { tail $O/build.log; exit 2; }
$O/host > $O/host.txt 2>&1; h=$?; node $O/wasm64.js > $O/wasm64.txt 2>&1; w=$?
# Non-finite 3D geometry (E5-419 pan/speaker hunks): GameAudio must match Miles (silent), host x64 and wasm64.
R=$M/replacement/clientAudio/tests; MS=$R/mileslab/scenes_nonfinite.txt
g++ -std=c++17 -O2 -DSWG_GAMEAUDIO_NULL_DEVICE -DMA_ENABLE_ONLY_SPECIFIC_BACKENDS -DMA_ENABLE_NULL -I$MA -I$W $W/GameAudio.cpp $R/parity_render.cpp \
  -lpthread -ldl -lm -o $O/render >> $O/build.log 2>&1 || { tail $O/build.log; exit 2; }
em++ -sMEMORY64=1 -std=c++17 -O2 -pthread -msimd128 -I$MA -I$W $W/GameAudio.cpp $R/parity_render.cpp --pre-js $R/silent_webaudio.js \
  -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 -sNODERAWFS=1 -sEXIT_RUNTIME=1 -sALLOW_MEMORY_GROWTH=1 \
  -Wno-pthreads-mem-growth -Wno-deprecated-pragma -Wno-deprecated -o $O/render64.js >> $O/build.log 2>&1 || { tail $O/build.log; exit 2; }
rm -rf $O/nf-host $O/nf-wasm64; mkdir -p $O/nf-host $O/nf-wasm64
(cd $O && ./render $MS nf-host > /dev/null 2>&1 && node render64.js $MS nf-wasm64 > /dev/null 2>&1)
python3 -I $T/audio_nonfinite_check.py $R/mileslab/nonfinite-miles-20261221.txt $O/nf-host $O/nf-wasm64 > $O/nonfinite.txt 2>&1; nf=$?
[ $nf = 0 ] || h=1
n=$(grep -h "checks, " $O/host.txt $O/wasm64.txt $O/nonfinite.txt | awk '{s+=$2} END {print s+0}'); f=$(grep -h "checks, " $O/host.txt $O/wasm64.txt $O/nonfinite.txt | awk '{s+=$4} END {print s+0}')
[ $h = 0 ] && [ $w = 0 ] || f=$((f+1))
{ echo "source $(sha256sum $W/GameAudio.cpp | cut -c1-16)"; echo "== host x64"; cat $O/host.txt; echo "== wasm64 (node)"; cat $O/wasm64.txt; echo "== non-finite geometry vs Miles"; cat $O/nonfinite.txt
  echo "audio_resampler_phase_test: $n checks, $f failures"; } > $LOG
tail -n 1 $LOG; [ $f = 0 ]
