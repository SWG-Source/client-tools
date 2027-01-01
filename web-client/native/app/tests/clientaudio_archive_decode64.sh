#!/usr/bin/env bash
# Every music/sample/sound .wav/.mp3 in the install's TOCs decodes through GameAudio (the clientAudio
# replacement for Miles + the facade's libsndfile/miles-engine-worker decode), built as wasm64 and run under node
# with the Web Audio stand-in (silent). Heron's audiotest (ported). Writes logs/wasm64-tests/clientaudio_archive_decode64.log.
set -uo pipefail
M=${SWG_PORT_ROOT}
MA=$M/third_party/miniaudio-0.11.23
W=$M/replacement/clientAudio/src/engine/client/library/clientAudio/src/win32
T=$M/replacement/clientAudio/tests
GAME=${GAME:?set GAME to the folder of your game}
O=$M/logs/wasm64-tests/clientaudio_archive_decode64.build; LOG=$M/logs/wasm64-tests/clientaudio_archive_decode64.log; mkdir -p $O
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
em++ -sMEMORY64=1 -std=c++17 -O2 -pthread -I$MA -I$W $W/GameAudio.cpp $T/audiotest_port.cpp --pre-js $T/silent_webaudio.js \
  -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 -sNODERAWFS=1 -sEXIT_RUNTIME=1 -sALLOW_MEMORY_GROWTH=1 \
  -Wno-pthreads-mem-growth -Wno-deprecated-pragma -Wno-deprecated -o $O/audiotest64.js > $O/build.log 2>&1 || { tail $O/build.log; exit 2; }
python3 -I $T/feed_archive_audio.py "$GAME" | node $O/audiotest64.js > $O/run.txt 2>&1; rc=$?
line=$(grep -E "^[0-9]+ archive samples, [0-9]+ decoder failures" $O/run.txt | tail -1)
n=$(echo "$line" | awk '{print $1}'); f=$(echo "$line" | awk '{print $4}')
{ echo "game $GAME"; cat $O/run.txt; [ -n "$n" ] && [ "$n" -gt 0 ] && [ $rc = 0 ] || f=1
  echo "clientaudio_archive_decode64: ${n:-0} checks, ${f:-1} failures"; } > $LOG
tail -4 $LOG; [ "${f:-1}" = 0 ]
