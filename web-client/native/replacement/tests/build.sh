#!/usr/bin/env bash
# Heron's movie player (replacement/clientGraphics/src/Bink) + movietest, built for wasm (node) and host.
#   build.sh [wasm|host|all]
# Movie* files are compiled like Heron's swgmovie.lib: outside STLport (plain C++17 with the
# toolchain's own STL), against FFmpeg 8.1.4 built with Heron's component list.
# Outputs: master/build/movie/{wasm,host}/{movietest,moviehash}[.js] and build/lib/libswgmovie.a (wasm).
set -euo pipefail
M=${SWG_PORT_ROOT}
BK=$M/replacement/clientGraphics/src/Bink; T=$M/replacement/tests
FF=$M/third_party/prefix-ffmpeg8
HOSTFF=${HOSTFF:-${TMPDIR:-/tmp}/host-ffmpeg8/prefix}
SRC="$BK/MovieDecoder.cpp $BK/MoviePlayer.cpp $BK/MovieAudioStream.cpp"
# movietest.cpp is Heron's file; only MSVC's _fseeki64 is mapped to POSIX fseeko.
PORT="-D_fseeki64=fseeko"
wasm() {
  source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
  # wasm64 (SWG_WASM64=1): -sMEMORY64=1, FFmpeg from prefix-ffmpeg8-w64, archive into build64/lib.
  local O=$M/build/movie/wasm L=$M/build/lib W64=""
  if [ "${SWG_WASM64:-0}" = 1 ]; then O=$M/build/movie/wasm64; L=$M/build64/lib; FF=$M/third_party/prefix-ffmpeg8-w64; W64="-sMEMORY64=1"; fi
  mkdir -p $O $L
  local CF="-std=c++17 -O2 -pthread $W64 -I$BK -I$FF/include"
  local objs=""
  for f in $SRC; do em++ $CF -c $f -o $O/$(basename $f .cpp).o; objs="$objs $O/$(basename $f .cpp).o"; done
  rm -f $L/libswgmovie.a; emar rcs $L/libswgmovie.a $objs
  local FL="$FF/lib/libavformat.a $FF/lib/libavcodec.a $FF/lib/libswscale.a $FF/lib/libswresample.a $FF/lib/libavutil.a"
  local LF="-pthread -O2 -sINITIAL_MEMORY=256MB -sALLOW_MEMORY_GROWTH=1 -Wno-pthreads-mem-growth -sNODERAWFS=1 -sEXIT_RUNTIME=1"
  em++ $CF $PORT $T/movietest.cpp $T/movie_audio_null.cpp $L/libswgmovie.a $FL $LF -o $O/movietest.js
  em++ $CF $T/moviehash.cpp $L/libswgmovie.a $FL $LF -o $O/moviehash.js
  echo "wasm: $L/libswgmovie.a $O/movietest.js $O/moviehash.js"
}
host() {
  local O=$M/build/movie/host; mkdir -p $O
  local CF="-std=c++17 -O2 -pthread -I$BK -I$HOSTFF/include"
  local FL="$HOSTFF/lib/libavformat.a $HOSTFF/lib/libavcodec.a $HOSTFF/lib/libswscale.a $HOSTFF/lib/libswresample.a $HOSTFF/lib/libavutil.a -lm"
  g++ $CF $PORT $T/movietest.cpp $T/movie_audio_null.cpp $SRC $FL -o $O/movietest
  g++ $CF $T/moviehash.cpp $SRC $FL -o $O/moviehash
  echo "host: $O/movietest $O/moviehash"
}
case ${1:-all} in wasm) wasm;; host) host;; all) wasm; host;; esac
