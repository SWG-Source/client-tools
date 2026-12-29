#!/usr/bin/env bash
# Lay the movie replacement over the wasm source overlay (run after master/overlay.sh).
# Touches only clientGraphics src/Bink/{BinkVideo.*,Movie*} and src/shared/VideoList.cpp.
# The Bink-dir .cpp files that wasm needs (BinkVideo, MovieVideo, VideoBlit) are outside lib_files
# (src/shared, src/linux); compile them with clientGraphics, and link build/lib/libswgmovie.a
# (replacement/tests/build.sh wasm) plus third_party/prefix-ffmpeg8/lib/lib{avformat,avcodec,swscale,swresample,avutil}.a.
set -euo pipefail
M=${SWG_PORT_ROOT}
D=$M/src/engine/client/library/clientGraphics
cd $M/replacement/clientGraphics
find src -type f | while read -r f; do mkdir -p "$D/$(dirname "$f")"; ln -sfn "$PWD/$f" "$D/$f"; done
echo "movie replacement laid over $D"
