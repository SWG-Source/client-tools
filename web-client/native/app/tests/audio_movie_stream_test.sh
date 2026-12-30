#!/usr/bin/env bash
# The wasm movie-audio path (swg_movie_audio_* hooks). GameMovieStream renders on the 22050 Hz bus as a 2D Miles
# sample (AV-10/R2-AV-04: native x64 plays Bink through Miles in miles-host.exe; corrected 21 Dec 23:3x from a waveOut
# premise that is not in the shipped exe). Checks: rate/channel/limit validation, tone level, pause,
# reset, the 128 x 4096-sample queue cap (waveOut buffer count) and mono. Built wasm64, run under node (no device).
# The sync side (the player feeding the hooks) is movie_playback_test. Writes logs/wasm64-tests/audio_movie_stream_test.out.
set -uo pipefail
M=${SWG_PORT_ROOT}
MA=$M/third_party/miniaudio-0.11.23
# Source: the frozen tree when SWG_SRC_TREE is set (flywheel/prove.sh, run-wasm64.sh), else the live replacement.
W=${SWG_SRC_TREE:+$SWG_SRC_TREE/engine/client/library/clientAudio/src/win32}; W=${W:-$M/replacement/clientAudio/src/engine/client/library/clientAudio/src/win32}
T=$M/replacement/clientAudio/tests
O=${OUT:-$M/logs/wasm64-tests}/audio_movie_stream_test.build; LOG=${OUT:-$M/logs/wasm64-tests}/audio_movie_stream_test.out; mkdir -p $O
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
em++ -sMEMORY64=1 -std=c++17 -O2 -pthread -I$MA -I$W $W/GameAudio.cpp $T/movie_audio_test.cpp -sSTACK_SIZE=1048576 -sEXIT_RUNTIME=1 \
  -sALLOW_MEMORY_GROWTH=1 -Wno-pthreads-mem-growth -Wno-deprecated-pragma -Wno-deprecated -o $O/movie64.js > $O/build.log 2>&1 || { tail $O/build.log; exit 2; }
node $O/movie64.js > $O/run.txt 2>&1; rc=$?
n=$(grep -c "CHECK(" $T/movie_audio_test.cpp); f=$(grep -c "^FAIL" $O/run.txt); [ $rc = 0 ] || f=$((f+1))
{ cat $O/run.txt; echo "audio_movie_stream_test: $n checks, $f failures"; } > $LOG
tail -n 3 $LOG; [ $f = 0 ]
