#!/usr/bin/env bash
# crt_snprintf_msvc_test.sh: build/run crt_snprintf_msvc_test as wasm64 like run-wasm64.sh, with the
# WasmCrtSnprintf.{h,cpp} of the tree (STAGED=<folder>: a copy that is not in the tree yet). Then -fsyntax-only compiles every native-origin SWG TU that calls
# snprintf/vsnprintf with the mapping forced in, so the macro cannot break a call site. Run through heavy-run.
set -u
M=${SWG_PORT_ROOT}
ST=${STAGED-}
export SWG_WASM64=1
if [ -z "${SWG_SRC_TREE:-}" ]; then
  _t=$(sed -n 's/^tree=//p' "$(readlink -f ${LIBDIR:-$M/build/current64})/BUILDINFO" 2>/dev/null)
  [ -n "$_t" ] && export SWG_SRC_TREE=$M/.src-trees/$_t
fi
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source $M/flags.sh
L=${LIBDIR:-$M/build/current64}; OUT=${OUT:-$M/logs/wasm64-tests}; mkdir -p $OUT
SI=""; SRC=""
[ -n "$ST" ] && { SI="-I$ST/wasm/win32/include"; SRC=$ST/engine/shared/library/sharedFoundation/src/linux/WasmCrtSnprintf.cpp; }
LIBS="$L/sharedFoundation.a $L/sharedMemoryManager.a $L/sharedDebug.a $L/sharedSynchronization.a $L/sharedThread.a $L/sharedLog.a $L/sharedFile.a $L/fileInterface.a $L/sharedCompression.a $L/zlib.a $L/sharedFoundation.a"
LINK="-O2 -sENVIRONMENT=node,worker -sEXIT_RUNTIME=1 -sPROXY_TO_PTHREAD=1 -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 --js-library $R/wasm/win32/js/library_swg_win32.js -Wl,--start-group $LIBS -Wl,--end-group $LDFLAGS $SWG_CRT_WRAP $SWG_USERFS_LINK"
n=crt_snprintf_msvc_test; T=$M/app/tests
em++ $CXXFLAGS $SI $INC $T/$n.cpp $T/$n.c99.cpp $SRC -o $OUT/$n.js $LINK 2> $OUT/$n.build.log || { grep -m5 error $OUT/$n.build.log; echo "$n=BUILD-FAIL"; exit 1; }
(
  echo "# tree=$(basename ${SWG_SRC_TREE:-live}) lib=$(readlink -f $L) staged=${ST:-installed}"
  timeout 300 node $OUT/$n.js; rc=$?
  # call-site compile check: native-origin TUs (those in the Classic source tree) that call snprintf/vsnprintf
  bad=0; cnt=0
  H=$ST/wasm/win32/include/win32api/WasmCrtSnprintf.h; [ -n "$ST" ] || H=$R/wasm/win32/include/win32api/WasmCrtSnprintf.h
  for f in $(grep -rlE --include=*.cpp '(^|[^_a-zA-Z])v?snprintf *\(' $R/engine $R/game); do
    rel=${f#$R/}; [ -f "$M/source/$rel" ] || continue
    lib=$(echo $rel | sed -nE 's#^engine/([a-z]+)/library/([^/]+)/.*#\2 \1#p; s#^game/([a-z]+)/library/([^/]+)/.*#\2 game-\1#p')
    [ -n "$lib" ] || continue; set -- $lib
    cnt=$((cnt+1))
    # src/win32 originals are compiled through their src/linux forwarder (build.sh lib_files)
    case $rel in */src/win32/*) fw=$(dirname $(dirname $f))/linux/$(basename $f); [ -f $fw ] && grep -q "win32/$(basename $f)" $fw && f=$fw;; esac
    ex=""; [ "$1" = clientAudio ] && ex=-DSWG_MINIAUDIO   # replacement/clientAudio/build-wasm.sh
    if em++ $CXXFLAGS $ex $(lib_inc $1 $2) $INC -include $H -fsyntax-only $f 2> $OUT/$n.sites.err; then :; else bad=$((bad+1)); echo "SITE-FAIL $rel"; head -3 $OUT/$n.sites.err; fi
  done
  echo "call sites: $cnt native-origin TUs compiled with the mapping, $bad failures"
  [ $bad -eq 0 ] || echo "crt_snprintf_msvc_test: call-site compile FAILED"
  exit $rc
) > $OUT/$n.out 2>&1
rc=$?; tail -3 $OUT/$n.out; grep -q 'SITE-FAIL' $OUT/$n.out && exit 1; exit $rc
