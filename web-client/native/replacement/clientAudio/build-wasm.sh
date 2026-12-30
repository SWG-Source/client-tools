#!/usr/bin/env bash
# Build build/lib/clientAudio.a for wasm with Heron's miniaudio replacement:
#   the 19 clientAudio units (build.sh, STLport, -DSWG_MINIAUDIO) + GameAudio.cpp with miniaudio 0.11.23
#   compiled outside STLport (libc++), as Heron's vcxproj does. The final archive replaces the old one only on success.
#   -DSWG_WEB_AUDIO_WORKLET: AudioWorklet device when the game runs on a pthread; the app links -sAUDIO_WORKLET=1 -sWASM_WORKERS=1.
set -euo pipefail
M=${SWG_PORT_ROOT}
MA=$M/third_party/miniaudio-0.11.23
GA=$M/platform/engine/client/library/clientAudio/src/win32/GameAudio.cpp
echo "7e4f3f13c8fe66df2080ac3dd12a89193e3c2463cb7f067c798abd7331cd8ee6  $MA/miniaudio.h" | sha256sum -c --quiet
cd $M
EXTRA="-DSWG_MINIAUDIO" ./build.sh clientAudio client
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source $M/flags.sh   # SWG_BLD / SWG_W64FLAGS (wasm64 when SWG_WASM64=1)
GA=$R/engine/client/library/clientAudio/src/win32/GameAudio.cpp   # integrator: the frozen tree's copy when SWG_SRC_TREE is set
[ -e $R/.proposed ] && B=$SWG_BLD-proposed || B=$SWG_BLD   # integrator 22 Dec: the tree marks a proposed build, as in build.sh (was $M/.proposed, never set)
O=$B/obj/client/clientAudio; A=$B/lib/clientAudio.a; T=$A.tmp.$$
trap 'rm -f "$T"' EXIT
em++ -std=gnu++17 -O2 -DNDEBUG -pthread -fwasm-exceptions -msimd128 $SWG_W64FLAGS -DSWG_MINIAUDIO -DSWG_WEB_AUDIO_WORKLET -Wno-deprecated-pragma -I$MA -c $GA -o $O/GameAudio_miniaudio.o
# Opt-in AudioWorklet calls (own member; pulled in only by -Wl,--undefined=swg_gameaudio_webaudio, see GameAudioWebAudio.h)
em++ -std=gnu++17 -O2 -DNDEBUG -pthread -fwasm-exceptions -msimd128 $SWG_W64FLAGS -I$(dirname $GA) -I$M/replacement/clientAudio/src/engine/client/library/clientAudio/src/win32 -c $([ -f $(dirname $GA)/GameAudioWebAudio.cpp ] && echo $(dirname $GA) || echo $M/replacement/clientAudio/src/engine/client/library/clientAudio/src/win32)/GameAudioWebAudio.cpp -o $O/GameAudio_webaudio.o
cp $A $T
emar rcs $T $O/GameAudio_miniaudio.o $O/GameAudio_webaudio.o
n=$(emar t $T | wc -l); hooks=$(emnm $T 2>/dev/null | grep -c " T swg_movie_audio_" || true)
want=5; grep -q "swg_movie_audio_sync" $GA && want=6   # integrator 22 Dec: AUDIO2 R2-AV-02/06 adds swg_movie_audio_sync
[ "$n" -eq 21 ] && [ "$hooks" -eq $want ] || { echo "unexpected archive: objects=$n movie hooks=$hooks"; exit 1; }
mv -f $T $A
WA=$([ -f $(dirname $GA)/GameAudioWebAudio.cpp ] && echo $(dirname $GA) || echo $M/replacement/clientAudio/src/engine/client/library/clientAudio/src/win32)/GameAudioWebAudio.cpp
SWG_RECORD_FLAGS="-std=gnu++17 -O2 -DNDEBUG -pthread -fwasm-exceptions -msimd128 $SWG_W64FLAGS (see lines 19-21)" bash $M/record-src.sh clientAudio.a $(lib_files clientAudio client) $GA $(dirname $GA)/GameAudio.h $WA   # integrator 22 Dec
echo "clientAudio.a objects=$n movie_hooks=$hooks sha256=$(sha256sum $A | cut -d' ' -f1)"
