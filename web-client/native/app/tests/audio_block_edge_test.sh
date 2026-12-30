#!/usr/bin/env bash
# R2-AV-01: pitched voices must not click at GameAudio's 512-frame
# decode-block edges or at a loop wrap. Renders the mileslab dopR scene (Doppler-pitched 1 kHz tone) and two 2D
# tones at rate 19328 through the tree's GameAudio (host x64, offline mixer, nothing played) and compares the
# residual-after-tone-fit with the committed mss32.dll capture (mileslab/captures-20261221/dopR.wav).
# Source: SWG_SRC_TREE's clientAudio when set, else the live replacement. Writes logs/wasm64-tests/audio_block_edge_test.out.
set -uo pipefail
M=${SWG_PORT_ROOT}
MA=$M/third_party/miniaudio-0.11.23
W=${SWG_SRC_TREE:+$SWG_SRC_TREE/engine/client/library/clientAudio/src/win32}; W=${W:-$M/replacement/clientAudio/src/engine/client/library/clientAudio/src/win32}
T=$M/app/tests; R=$M/replacement/clientAudio/tests; N=audio_block_edge_test
O=${OUT:-$M/logs/wasm64-tests}/$N.build; LOG=${OUT:-$M/logs/wasm64-tests}/$N.out; rm -rf $O; mkdir -p $O/r
F="-std=c++17 -O2 -DSWG_GAMEAUDIO_NULL_DEVICE -DMA_ENABLE_ONLY_SPECIFIC_BACKENDS -DMA_ENABLE_NULL -I$MA -I$W"
g++ $F -c $W/GameAudio.cpp -o $O/GameAudio.o > $O/build.log 2>&1 &&
g++ $F $O/GameAudio.o $R/parity_render.cpp -lpthread -ldl -lm -o $O/parity_render >> $O/build.log 2>&1 &&
g++ $F $O/GameAudio.o $T/$N.cpp -lpthread -ldl -lm -o $O/$N >> $O/build.log 2>&1 || { tail $O/build.log; exit 2; }
grep "^dopR " $R/mileslab/scenes.txt > $O/scenes.txt
{ $O/parity_render $O/scenes.txt $O/r && $O/$N $O/r; } > $O/run.txt 2>&1 || { cat $O/run.txt; echo "$N: render failed" > $LOG; exit 1; }
python3 -I $T/audio_block_edge_meter.py $R $R/mileslab/captures-20261221/dopR.wav $O/r/dopR.wav $O/r/pitched.wav $O/r/loop.wav > $LOG 2>&1; rc=$?
cat $LOG; exit $rc
