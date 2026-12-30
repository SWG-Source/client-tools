#!/usr/bin/env bash
# AV-23 (stereo retry) + R2-AV-03 (no movies without an audio driver, as native PipeBinkVideo.cpp): runs the tree's real Audio.cpp
# SWG_MINIAUDIO open block, getMilesDigitalDriver and the FFmpeg BinkVideo install against recording stubs (wasm64 under
# node, plus host x64). Source: SWG_SRC_TREE when set, else master/platform. Silent: no device. Writes
# logs/wasm64-tests/audio_device_fallback_test.out.
set -uo pipefail
M=${SWG_PORT_ROOT}
SRC=${SWG_SRC_TREE:-$M/platform}
A=$SRC/engine/client/library/clientAudio/src/win32/Audio.cpp; B=$SRC/engine/client/library/clientGraphics/src/Bink/BinkVideo.cpp
[ -n "${AUDIO2_DIR:-}" ] && A=$AUDIO2_DIR/Audio.cpp B=$AUDIO2_DIR/Bink/BinkVideo.cpp
T=$(cd "$(dirname "$0")" && pwd)/audio_device_fallback_test; N=audio_device_fallback_test; O=${OUT:-$M/logs/wasm64-tests}/$N.build; LOG=${OUT:-$M/logs/wasm64-tests}/$N.out; mkdir -p $O
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
python3 -I "$T/extract.py" "$A" "$B" "$O" || { echo "extract failed"; exit 2; }
g++ -std=c++17 -O1 -I$O $T/main.cpp -o $O/host > $O/build.log 2>&1 || { tail $O/build.log; exit 2; }
em++ -sMEMORY64=1 -std=c++17 -O1 -I$O $T/main.cpp -sEXIT_RUNTIME=1 -sNODERAWFS=1 -o $O/wasm64.js >> $O/build.log 2>&1 || { tail $O/build.log; exit 2; }
$O/host $O/native.txt > $O/host.txt 2>&1; h=$?; node $O/wasm64.js $O/native.txt > $O/wasm64.txt 2>&1; w=$?
n=$(grep -h "checks, " $O/host.txt $O/wasm64.txt | awk '{s+=$2} END {print s+0}'); f=$(grep -h "checks, " $O/host.txt $O/wasm64.txt | awk '{s+=$4} END {print s+0}')
[ $h = 0 ] && [ $w = 0 ] || f=$((f+1))
{ echo "Audio.cpp $(sha256sum $A | cut -c1-16) BinkVideo.cpp $(sha256sum $B | cut -c1-16)"; echo "== host x64"; cat $O/host.txt; echo "== wasm64 (node)"; cat $O/wasm64.txt
  echo "$N: $n checks, $f failures"; } > $LOG
tail -n 1 $LOG; [ $f = 0 ]
