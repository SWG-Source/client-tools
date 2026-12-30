#!/usr/bin/env bash
# AV-09: looping movies wrap like Bink (no output reset, continuous timeline). wasm64 under node.
# Source: SWG_SRC_TREE's clientGraphics/src/Bink when set, else master/platform. Movie: the shortest sku0 row of
# replacement/tests/rows-sku0.txt, read in place. Silent (recording sink). Writes logs/wasm64-tests/audio_movie_loop_test.out.
set -uo pipefail
M=${SWG_PORT_ROOT}
SRC=${SWG_SRC_TREE:-$M/platform}; BK=$SRC/engine/client/library/clientGraphics/src/Bink
FF=$M/third_party/prefix-ffmpeg8-w64; FL="$FF/lib/libavformat.a $FF/lib/libavcodec.a $FF/lib/libswscale.a $FF/lib/libswresample.a $FF/lib/libavutil.a"
N=audio_movie_loop_test; O=${OUT:-$M/logs/wasm64-tests}/$N.build; LOG=${OUT:-$M/logs/wasm64-tests}/$N.out; mkdir -p $O
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
ROW=$(sort -k3,3n $M/replacement/tests/rows-sku0.txt | head -1)
em++ -sMEMORY64=1 -std=c++17 -O2 -pthread -I$BK -I$FF/include $M/app/tests/$N.cpp $BK/MovieDecoder.cpp $BK/MovieAudioStream.cpp $FL \
  -sEXIT_RUNTIME=1 -sNODERAWFS=1 -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=1048576 -Wno-pthreads-mem-growth -o $O/wasm64.js > $O/build.log 2>&1 || { tail $O/build.log; exit 2; }
set -- $ROW
node $O/wasm64.js $1 $2 $3 > $O/wasm64.txt 2>&1; w=$?
n=$(grep -h "checks, " $O/wasm64.txt | awk '{s+=$2} END {print s+0}'); f=$(grep -h "checks, " $O/wasm64.txt | awk '{s+=$4} END {print s+0}')
[ $w = 0 ] || f=$((f+1))
{ echo "MoviePlayer.cpp $(sha256sum $BK/MoviePlayer.cpp | cut -c1-16) movie $4"; echo "== wasm64 (node)"; cat $O/wasm64.txt; echo "$N: $n checks, $f failures"; } > $LOG
tail -n 1 $LOG; [ $f = 0 ]
