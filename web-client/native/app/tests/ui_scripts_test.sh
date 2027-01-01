#!/usr/bin/env bash
# ui_scripts_test.sh: R2-GU-01/02/03, UILowerString::calculateHashQuick (shared patch
# proposed/native-shared/uilowerstring-hash). LIBDIR's ui.a, headless, in node:
#  unit  hash of 5565 shipped .ui names equals the value the native x64 instructions give (ui_scripts_native_hash.tsv,
#        made by ui_scripts_native_hash.py: SwgClient_r.exe 0x14120e0c0/0x14120e130 under unicorn); attribute order;
#        ScrollExtent after Size; OnShow/OnHide/OnPress/OnSet/OnEnable/OnDisable scripts and an effector run.
#  load  the shipped ui_root.ui with its 47 pages: every event on every widget, frames in between (no crash, no script
#        recursion, no event or frame over 250 ms). Needs UI_DATA and an ui.a without
#        live asserts: native Release has NDEBUG; an ui.a with asserts aborts on a table sort, so load is then skipped.
set -u
M=${SWG_PORT_ROOT}
T=$(readlink -f ${SWG_SRC_TREE:-$M/src}); L=$(readlink -f ${LIBDIR:-$M/build/current64}); H=$M/app/tests
UI_DATA=${UI_DATA:-$M/logs/perf-fanout/ub/ui-data/merged/ui}
OUT=${OUT:-$M/logs/wasm64-tests}; mkdir -p $OUT; O=$OUT/ui_scripts_test.build; rm -rf $O; mkdir -p $O; LOG=$OUT/ui_scripts_test.out
export SWG_WASM64=1 SWG_SRC_TREE=$T
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source $M/flags.sh
S="$L/sharedFoundation.a $L/sharedMemoryManager.a $L/sharedDebug.a $L/sharedSynchronization.a $L/sharedThread.a $L/sharedLog.a $L/sharedFile.a $L/fileInterface.a $L/sharedCompression.a $L/zlib.a $L/archive.a $L/sharedRegex.a $L/unicode.a $L/unicodeArchive.a $L/localization.a $L/sharedMath.a"
f=0
{
  echo "# tree=$(basename $T) set=$L"
  if em++ $CXXFLAGS $(lib_inc ui 3rd | tr '\n' ' ') $INC $H/ui_scripts_test.cpp -o $O/t.js -O2 -sENVIRONMENT=node,worker -sEXIT_RUNTIME=1 \
     -sPROXY_TO_PTHREAD=1 -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=4194304 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 -sFORCE_FILESYSTEM=1 \
     -sEXPORTED_RUNTIME_METHODS=FS --pre-js $H/ui_scripts_pre.js --js-library $R/wasm/win32/js/library_swg_win32.js \
     -Wl,--start-group $L/ui.a $S -Wl,--end-group $LDFLAGS $SWG_CRT_WRAP $SWG_USERFS_LINK > $O/build.log 2>&1; then
    UI_IN=$H/ui_scripts_native_hash.tsv timeout 120 node $O/t.js unit /in/ui_scripts_native_hash.tsv 2>&1; [ ${PIPESTATUS[0]} = 0 ] || f=1
    if emnm $L/ui.a 2>/dev/null | grep -q 'U __assert_fail'; then echo "skip load: this ui.a has live asserts (native Release has none)"
    elif [ ! -f $UI_DATA/ui_root.ui ]; then echo "FAIL load: no shipped UI files at $UI_DATA"; f=1
    else UI_IN=$UI_DATA timeout 300 node $O/t.js load /in/ui 2>&1; [ $? = 0 ] || f=1; fi
  else echo "FAIL build: $(grep -m2 error $O/build.log | cut -c1-200)"; f=1; fi
  echo "ui_scripts_test: $([ $f = 0 ] && echo 'all checks, 0 failures' || echo 'FAILED')"
} > $LOG 2>&1
tail -1 $LOG; exit $f
