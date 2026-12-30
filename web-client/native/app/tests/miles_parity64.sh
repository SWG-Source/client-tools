#!/usr/bin/env bash
# GameAudio (clientAudio's replacement for Miles/mss32 + the dev facade) against the game's own mss32.dll
# captures (tests/mileslab, Wine, audio to file; nothing played): 2D/3D/reverb scenes and every speaker configuration,
# rendered on host x64 and wasm64 (node), renders bit-identical, then miles_parity.py tolerances.
# Writes logs/wasm64-tests/miles_parity64.log.
set -uo pipefail
M=${SWG_PORT_ROOT}
MA=$M/third_party/miniaudio-0.11.23
W=$M/replacement/clientAudio/src/engine/client/library/clientAudio/src/win32
T=$M/replacement/clientAudio/tests; C=$T/mileslab/captures-20261221
O=$M/logs/wasm64-tests/miles_parity64.build; LOG=$M/logs/wasm64-tests/miles_parity64.log
rm -rf $O; mkdir -p $O/host $O/host-mc $O/wasm64 $O/wasm64-mc; cd $O
echo "7e4f3f13c8fe66df2080ac3dd12a89193e3c2463cb7f067c798abd7331cd8ee6  $MA/miniaudio.h" | sha256sum -c --quiet || exit 2
g++ -std=c++17 -O2 -DSWG_GAMEAUDIO_NULL_DEVICE -DMA_ENABLE_ONLY_SPECIFIC_BACKENDS -DMA_ENABLE_NULL -I$MA -I$W $W/GameAudio.cpp $T/parity_render.cpp \
  -lpthread -ldl -lm -o parity_render > build.log 2>&1 || exit 2
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
em++ -sMEMORY64=1 -std=c++17 -O2 -pthread -msimd128 -I$MA -I$W $W/GameAudio.cpp $T/parity_render.cpp --pre-js $T/silent_webaudio.js \
  -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 -sNODERAWFS=1 -sEXIT_RUNTIME=1 -sALLOW_MEMORY_GROWTH=1 \
  -Wno-pthreads-mem-growth -Wno-deprecated-pragma -Wno-deprecated -o parity_render64.js >> build.log 2>&1 || exit 2
fails=0
./parity_render $T/mileslab/scenes.txt host > /dev/null && ./parity_render $T/mileslab/scenes_mc.txt host-mc > /dev/null || fails=$((fails+1))
node parity_render64.js $T/mileslab/scenes.txt wasm64 > /dev/null && node parity_render64.js $T/mileslab/scenes_mc.txt wasm64-mc > /dev/null || fails=$((fails+1))
n=0; d=0; for f in host/*.wav host-mc/*.wav; do n=$((n+1)); cmp -s $f wasm64${f#host} || d=$((d+1)); done
python3 -I $T/miles_parity.py $C host --json parity.json > parity.txt 2>&1 || fails=$((fails+1))
python3 -I $T/miles_parity.py --mc $T/mileslab/scenes_mc.txt $C-mc/scenes host-mc --json parity-mc.json > parity-mc.txt 2>&1 || fails=$((fails+1))
[ $n -gt 0 ] && [ $d = 0 ] || fails=$((fails+1))
{ echo "host x64 vs wasm64: $n renders, $d differ"
  echo "scenes vs mss32.dll captures: $(tail -n 1 parity.txt)"
  echo "speaker configurations vs mss32.dll captures: $(tail -n 1 parity-mc.txt)"
  echo "miles_parity64: 5 checks, $fails failures"; } > $LOG
cat $LOG; [ $fails = 0 ]
