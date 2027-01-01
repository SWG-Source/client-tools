#!/usr/bin/env bash
# screenshot_capture_test.sh: proof for GU-26 (screenshot key, Options screenshot
# type) and GU-27 (ScreenShot360/Panorama/EnvironmentMapGenerator), which all reach Gl_api::screenShot.
# Judges a graphics draw/ directory (GFX_DRAW; default the GFX-RENDER archive source, where pipeline ports merge):
#  A. static (2): Api.inc routes screenShot to Capture::screenShot (no "host capture required" stub) and WebGL.cpp
#     includes Capture.inc.
#  B. runtime: draw/Capture.inc built -DSWG_CAPTURE_STANDALONE for wasm64 with the graphics build's tree flags
#     (STLport), run in node (NODERAWFS); capture_check.py compares TGA bytes with native x64 WriteTga.cpp, BMP
#     pixels with the source, JPEG quant tables/sampling/fidelity with libjpeg, and native's error semantics.
# The readback glue (lockBack on the preserved backbuffer) needs a WebGL context and is not covered here.
# Output: $OUT/screenshot_capture_test.out ("screenshot_capture_test: N checks, F failures"). Exit 0 = pass.
set -u
M=${SWG_PORT_ROOT}
G=$(readlink -f ${GFX_DRAW:-$M/graphics/gfx-claude-render/src/draw}); H=$M/app/tests/screenshot_capture
OUT=${OUT:-$M/logs/wasm64-tests}; mkdir -p $OUT; O=$OUT/screenshot_capture_test.build; rm -rf $O; mkdir -p $O/screenshots
LOG=$OUT/screenshot_capture_test.out
export SWG_SRC_TREE=$M/.src-trees/wasm64-20261221-132927 SWG_WASM64=1 LC_ALL=C   # the graphics archives' build tree
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source $SWG_SRC_TREE/FLAGS.sh
NW=${SWG_UPSTREAM_SRC:-$M/source}/engine/client/application/Direct3d9/src/shared/WriteTga.cpp
n=0; f=0
{
  echo "# tree=$(basename ${SWG_SRC_TREE_STAMP:-$SWG_SRC_TREE}) set=${LIBDIR:-graphics} draw=$G"
  n=$((n+1)); if grep -q 'a.screenShot=Capture::screenShot;' $G/Api.inc && ! grep -q 'host capture required' $G/Api.inc; then echo "ok   static Api.inc screenShot -> Capture::screenShot"
  else f=$((f+1)); echo "FAIL static Api.inc screenShot: $(grep -m1 -o 'a.screenShot=[^;]*;' $G/Api.inc | cut -c1-160)"; fi
  n=$((n+1)); if grep -q '^#include "Capture.inc"' $G/WebGL.cpp && [ -f $G/Capture.inc ]; then echo "ok   static WebGL.cpp includes Capture.inc (sha256 $(sha256sum < $G/Capture.inc | cut -c1-12))"
  else f=$((f+1)); echo "FAIL static WebGL.cpp/Capture.inc missing"; fi
  if em++ $CXXFLAGS -O2 -DSWG_CAPTURE_STANDALONE -I$G -I$H $INC $H/capture_main.cpp $NW -include $H/FirstDirect3d9.h -o $O/t.js \
       -sENVIRONMENT=node -sNODERAWFS=1 -sEXIT_RUNTIME=1 -sALLOW_MEMORY_GROWTH=1 $LDFLAGS > $O/build.log 2>&1; then
    (cd $O && timeout 300 node t.js > run.out 2>&1); e=$?
    python3 -I $H/capture_check.py $O > $O/check.out 2>&1
    grep -E '^(ok|FAIL) ' $O/check.out
    c=$(sed -n 's/^capture_runtime: \([0-9]*\) checks, \([0-9]*\) failures$/\1 \2/p' $O/check.out)
    if [ -n "$c" ] && [ $e = 0 ]; then n=$((n+${c% *})); f=$((f+${c#* })); else n=$((n+1)); f=$((f+1)); echo "FAIL runtime rc=$e: $(tail -2 $O/check.out $O/run.out | tr '\n' ' ' | cut -c1-200)"; fi
  else n=$((n+1)); f=$((f+1)); echo "FAIL runtime build: $(grep -m1 -E 'error' $O/build.log | sed "s|$M/||" | cut -c1-200)"; fi
  echo "screenshot_capture_test: $n checks, $f failures"
} > $LOG
tail -1 $LOG; [ $f = 0 ]
