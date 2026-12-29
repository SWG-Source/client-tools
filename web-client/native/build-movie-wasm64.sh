#!/usr/bin/env bash
# build-movie-wasm64.sh (integrator, 22 Dec; coordinator after UB found build E shipping D's libswgmovie.a):
# build64/lib/libswgmovie.a from the FROZEN tree's Bink sources (SWG_SRC_TREE), with the recipe of replacement/tests/build.sh
# wasm() for SWG_WASM64=1 (Heron's swgmovie.lib: plain C++17 outside STLport, -O2 -pthread -sMEMORY64=1, FFmpeg 8 w64 headers).
# Before this only replacement/tests/build.sh made the archive, from replacement/, so tree changes never reached the program.
# Bink/ files and where each goes:
#   MovieDecoder.cpp, MoviePlayer.cpp, MovieAudioStream.cpp -> this archive (Heron's swgmovie.lib members; FFmpeg, no STLport)
#   BinkVideo.cpp, MovieVideo.cpp, VideoBlit.cpp            -> clientGraphics.a of the graphics set (Movie_*.o; engine side)
#   MovieAudioWaveOut.cpp  -> not built: Heron's Windows waveOut sink; the browser plays movie sound through clientAudio's
#                             swg_movie_audio_* hooks (GameAudio.cpp) instead
#   BinkDLL.cpp, BinkTreeFileIO.cpp -> not built: the old RAD Bink loader/file IO, replaced by the FFmpeg decoder
#   PipeBinkVideo.cpp      -> not built: only under CLIENT_MILES_DEV_FACADE (dev facade, not in a release)
# Fails if the tree's movie sources call swg_movie_audio_sync but the archive does not reference it.
set -euo pipefail
set +u; M=${SWG_PORT_ROOT}; set -u; M=${M:-$(cd "$(dirname "$0")" && pwd)}
[ "${SWG_WASM64:-0}" = 1 ] || { echo "build-movie-wasm64: wasm64 only"; exit 1; }
source "${EMSDK:-$HOME/emsdk}/emsdk_env.sh" >/dev/null 2>&1
source $M/flags.sh
[ -e $R/.proposed ] && SWG_BLD=$SWG_BLD-proposed   # integrator 22 Dec: a proposed tree builds into build64-proposed, as build.sh does
BK=$R/engine/client/library/clientGraphics/src/Bink; FF=$M/third_party/prefix-ffmpeg8-w64
[ -f $FF/include/libavcodec/avcodec.h ] || { echo "build-movie-wasm64: stopped: FFmpeg 8 for wasm64 is not built ($FF); run SWG_WASM64=1 third_party/build-ffmpeg8.sh first" >&2; exit 1; }
O=$SWG_BLD/obj/movie; L=$SWG_BLD/lib; A=$L/libswgmovie.a; T=$L/.libswgmovie.a.tmp.$$; trap 'rm -f "$T"' EXIT
mkdir -p $O $L; rm -f $O/*.o
CF="-std=c++17 -O2 -DNDEBUG -pthread -sMEMORY64=1 -I$BK -I$FF/include"
objs=""; for f in MovieDecoder MoviePlayer MovieAudioStream; do em++ $CF -c $BK/$f.cpp -o $O/$f.o; objs="$objs $O/$f.o"; done
emar rcs $T $objs
if grep -q swg_movie_audio_sync $BK/MovieAudioStream.cpp; then
  # the hook is weak (AUDIO2): emnm may print U, w or W. MoviePlayer.o must call Movie::syncOutput (the call missing from E).
  emnm $T | grep -qE " [UwW] swg_movie_audio_sync$" || { echo "libswgmovie.a: the tree calls swg_movie_audio_sync but the archive does not"; exit 1; }
  emnm -C $O/MoviePlayer.o | grep -q "U Movie::syncOutput" || { echo "libswgmovie.a: MoviePlayer.o does not call Movie::syncOutput"; exit 1; }
fi
mv -f $T $A
SWG_RECORD_FLAGS="$CF" bash $M/record-src.sh libswgmovie.a $BK/MovieDecoder.cpp $BK/MoviePlayer.cpp $BK/MovieAudioStream.cpp $BK/MovieAudio.h $BK/MovieDecoder.h
echo "libswgmovie.a objects=$(emar t $A | wc -l) sync_refs=$(emnm $A | grep -c swg_movie_audio_sync || true) sha256=$(sha256sum $A | cut -d' ' -f1)"
