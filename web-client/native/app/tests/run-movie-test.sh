#!/usr/bin/env bash
# run-movie-test.sh: build movie_playback_test.cpp as wasm64 with the client's flags, archives and FFmpeg, and run it
# under node. LIBDIR defaults to build/current64. Logs: logs/wasm64-tests/movie_playback_test.{out,build.log}. Exit 0 = pass.
set -u
export SWG_WASM64=1
# Headers and the Win32 JS library come from the frozen tree the set was built from (set BUILDINFO tree=), so the JS
# library matches the archives. Override with SWG_SRC_TREE.
M0=${SWG_PORT_ROOT}
L=${LIBDIR:-$M0/build/current64}
export SWG_SRC_TREE=${SWG_SRC_TREE:-$M0/.src-trees/$(sed -n 's/^tree=//p' $L/BUILDINFO)}
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source ${SWG_PORT_ROOT}/flags.sh
OUT=${OUT:-$M/logs/wasm64-tests}; mkdir -p $OUT; T=$M/app/tests
LIBS="$L/sharedFoundation.a $L/sharedMemoryManager.a $L/sharedDebug.a $L/sharedSynchronization.a $L/sharedThread.a $L/sharedLog.a $L/sharedFile.a $L/fileInterface.a $L/sharedCompression.a $L/zlib.a $L/sharedFoundation.a"
LINK="-O2 -sENVIRONMENT=node,worker -sEXIT_RUNTIME=1 -sPROXY_TO_PTHREAD=1 -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 --js-library $R/wasm/win32/js/library_swg_win32.js"
FF=$M/third_party/prefix-ffmpeg8-w64
FFL="$FF/lib/libavformat.a $FF/lib/libavcodec.a $FF/lib/libswscale.a $FF/lib/libswresample.a $FF/lib/libavutil.a"
n=movie_playback_test
[ -s $M/replacement/tests/rows-sku0.txt ] || { echo "$n: stopped: it plays the 13 movies of your own game, and replacement/tests/rows-sku0.txt, which says where they are, is not in this repository. One line a movie: <archive .tre> <offset in bytes> <size in bytes> <name>; the movies are stored there uncompressed." >&2; exit 2; }
if em++ $CXXFLAGS $INC $T/$n.cpp -I$R/engine/client/library/clientGraphics/src/Bink -sNODERAWFS=1 $L/libswgmovie.a $FFL -o $OUT/$n.js $LINK -Wl,--start-group $LIBS -Wl,--end-group $LDFLAGS 2> $OUT/$n.build.log; then
  if timeout 600 node $OUT/$n.js > $OUT/$n.out 2>&1; then echo "$n=PASS ($L)"; exit 0; fi
  echo "$n=FAIL ($L)"; exit 1
fi
echo "$n=BUILD-FAIL"; grep -m5 error $OUT/$n.build.log; exit 1
