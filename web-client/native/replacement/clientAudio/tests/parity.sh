#!/usr/bin/env bash
# Miles parity: render tests/mileslab/scenes.txt through GameAudio on host x64 (null backend, offline mix)
# and wasm (node), check the two renders are bit-identical, then compare against the Miles captures.
#   tests/parity.sh <outdir> <miles capture dir> [<miles multichannel capture dir>]
# With the third argument it also renders tests/mileslab/scenes_mc.txt (every speaker configuration) and runs
# miles_parity.py --mc, plus speaker_device_test (device layouts and the Windows fold-down) on host and wasm.
# The Miles captures come from tests/mileslab (the game's own mss32.dll under Wine, audio to a file,
# no host device): see mileslab/sandbox.sh and mileslab/run_scenes.sh. Nothing is played.
set -uo pipefail
M=${SWG_PORT_ROOT}
MA=$M/third_party/miniaudio-0.11.23
W=$M/replacement/clientAudio/src/engine/client/library/clientAudio/src/win32
T=$M/replacement/clientAudio/tests
O=$1; MILES=$2; MC=${3:-}; mkdir -p "$O/host" "$O/wasm" "$O/host-mc" "$O/wasm-mc"; cd "$O"
echo "7e4f3f13c8fe66df2080ac3dd12a89193e3c2463cb7f067c798abd7331cd8ee6  $MA/miniaudio.h" | sha256sum -c --quiet || exit 1
g++ -std=c++17 -O2 -DSWG_GAMEAUDIO_NULL_DEVICE -DMA_ENABLE_ONLY_SPECIFIC_BACKENDS -DMA_ENABLE_NULL \
  -I$MA -I$W $W/GameAudio.cpp $T/parity_render.cpp -lpthread -ldl -lm -o parity_render || exit 1
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
em++ -std=c++17 -O2 -pthread -msimd128 -I$MA -I$W $W/GameAudio.cpp $T/parity_render.cpp --pre-js $T/silent_webaudio.js \
  -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 -sNODERAWFS=1 -sEXIT_RUNTIME=1 -sALLOW_MEMORY_GROWTH=1 \
  -Wno-pthreads-mem-growth -Wno-deprecated-pragma -o parity_render.js || exit 1
./parity_render $T/mileslab/scenes.txt host || exit 1
node parity_render.js $T/mileslab/scenes.txt wasm || exit 1
if [ -n "$MC" ]; then
  ./parity_render $T/mileslab/scenes_mc.txt host-mc || exit 1
  node parity_render.js $T/mileslab/scenes_mc.txt wasm-mc || exit 1
fi
diffs=0
for f in host/*.wav host-mc/*.wav; do [ -e "$f" ] || continue; w=wasm${f#host}; cmp -s "$f" "$w" || { echo "host/wasm differ: $f"; diffs=$((diffs+1)); }; done
echo "host vs wasm: $(ls host/*.wav host-mc/*.wav 2>/dev/null | wc -l) renders, $diffs differ"
python3 -I $T/miles_parity.py "$MILES" host --json parity.json > parity.txt; rc=$?
tail -1 parity.txt
if [ -n "$MC" ]; then
  python3 -I $T/miles_parity.py --mc $T/mileslab/scenes_mc.txt "$MC" host-mc --json parity-mc.json > parity-mc.txt || rc=1
  tail -1 parity-mc.txt
  g++ -std=c++17 -O2 -DSWG_GAMEAUDIO_NULL_DEVICE -DMA_ENABLE_ONLY_SPECIFIC_BACKENDS -DMA_ENABLE_NULL \
    -I$MA -I$W $W/GameAudio.cpp $T/speaker_device_test.cpp -lpthread -ldl -lm -o speaker_device_test || exit 1
  em++ -std=c++17 -O2 -pthread -I$MA -I$W $W/GameAudio.cpp $T/speaker_device_test.cpp --pre-js $T/silent_webaudio.js \
    -sSTACK_SIZE=1048576 -sEXIT_RUNTIME=1 -sALLOW_MEMORY_GROWTH=1 -Wno-pthreads-mem-growth -o speaker_device_test.js || exit 1
  ./speaker_device_test > devices-host.txt || rc=1; tail -1 devices-host.txt
  node speaker_device_test.js > devices-wasm.txt || rc=1; tail -1 devices-wasm.txt
fi
[ $diffs = 0 ] && [ $rc = 0 ]
