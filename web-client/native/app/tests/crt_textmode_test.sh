#!/usr/bin/env bash
# crt_textmode_test.sh: flywheel runner for FILES-20 (MSVC text-mode CRLF translation in WasmCrtPath.cpp/WasmCrt.cpp).
# Builds the FROZEN tree's sources (SWG_SRC_TREE) with LIBDIR's archives via the proposal's runner; writes $OUT/crt_textmode_test.out.
set -u
M=${SWG_PORT_ROOT}
TR=$(readlink -f ${SWG_SRC_TREE:-$M/src}); D=${OUT:-$M/logs/wasm64-tests}; mkdir -p $D/crt_textmode_test.build
SRC_DIR=$TR/engine/shared/library/sharedFoundation/src/linux OUT=$D/crt_textmode_test.build bash ${SWG_PORT_ROOT}/proposed/files/files-20-textmode/run-crt-textmode64.sh > $D/crt_textmode_test.build/run.log 2>&1; rc=$?
{ echo "# tree=$(basename $TR) set=${LIBDIR:-$M/build/current64}"; cat $D/crt_textmode_test.build/crt_textmode_test.out 2>/dev/null || echo "crt_textmode_test: BUILD FAIL (rc=$rc)"; } > $D/crt_textmode_test.out
[ $rc = 0 ] && grep -q "^crt_textmode_test: [0-9]* checks, 0 failures" $D/crt_textmode_test.out
