#!/usr/bin/env bash
# save_checkpoint_reload.sh: SWG_SRC_TREE and LIBDIR = tree and set under test, OUT = output folder. Exit 0 = pass.
set -u
export SWG_WASM64=1; source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source ${SWG_PORT_ROOT}/flags.sh
[ -n "${USERFS_JS:-}" ] && SWG_USERFS_LINK="--js-library $USERFS_JS -sDEFAULT_LIBRARY_FUNCS_TO_INCLUDE=\$SWGUSERFS"   # a candidate file over an older tree
L=$LIBDIR; H=$(cd $(dirname $0) && pwd); mkdir -p $OUT; export TMPDIR=$OUT
CU=$R/engine/client/library/clientUserInterface/src/shared/core
X=""; for d in $R/external/3rd/library/ui/{include,src/shared/core} $R/external/ours/library/*/{include,include/public,include/private,src/shared}; do [ -d $d ] && X="$X -I$d"; done
LIBS="-Wl,--start-group"; for a in sharedFoundation sharedMemoryManager sharedDebug sharedSynchronization sharedThread sharedLog sharedFile fileInterface sharedCompression zlib unicode ui archive; do [ -e $L/$a.a ] && LIBS="$LIBS $L/$a.a"; done; LIBS="$LIBS -Wl,--end-group"
bad=0
for c in CuiChatHistory CuiSettings; do
  em++ $CXXFLAGS $INC $X -O1 "-DTU=\"$CU/$c.cpp\"" -DCLS=$c -DCKPT=swgBrowserCheckpoint$c $H/save_checkpoint_reload.cpp -o $OUT/$c.js -sENVIRONMENT=node,worker -sEXIT_RUNTIME=1 \
    -sPROXY_TO_PTHREAD=1 -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 -sERROR_ON_UNDEFINED_SYMBOLS=0 \
    --js-library $R/wasm/win32/js/library_swg_win32.js $SWG_USERFS_LINK -sFORCE_FILESYSTEM=1 --pre-js $M/app/tests/save_checkpoint_pre.js $LIBS $SWG_CRT_WRAP $LDFLAGS > $OUT/$c.log 2>&1 || { echo "BUILD FAIL $c"; grep -m8 error $OUT/$c.log; bad=2; continue; }
  run() { timeout 40 node $OUT/$c.js "$@" 2>&1 | grep -E "^(ok|FAIL)|rror" | sed "s/^/$c /"; [ ${PIPESTATUS[0]} = 0 ] || bad=1; }
  export SWG_IDB_FILE=$OUT/idb.$c
  rm -f "$SWG_IDB_FILE"; run native;     run read "last session"
  rm -f "$SWG_IDB_FILE"; run checkpoint; run read "this session"
  rm -f "$SWG_IDB_FILE"; run resave;     run read "last session"
done
exit $bad
