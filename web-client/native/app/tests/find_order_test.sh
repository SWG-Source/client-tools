#!/usr/bin/env bash
# find_order_test.sh: flywheel runner for FILES-26 (FindFirstFile NTFS name order, READONLY attribute, access time in Win32Kernel.cpp).
# Builds the FROZEN tree's sources (SWG_SRC_TREE) with LIBDIR's archives via the proposal's runner; writes $OUT/find_order_test.out.
set -u
M=${SWG_PORT_ROOT}
TR=$(readlink -f ${SWG_SRC_TREE:-$M/src}); D=${OUT:-$M/logs/wasm64-tests}; mkdir -p $D/find_order_test.build
KERNEL_SRC=$TR/engine/shared/library/sharedFoundation/src/linux/Win32Kernel.cpp OUT=$D/find_order_test.build bash ${SWG_PORT_ROOT}/proposed/files/files-26-findorder/run-find-order64.sh > $D/find_order_test.build/run.log 2>&1; rc=$?
{ echo "# tree=$(basename $TR) set=${LIBDIR:-$M/build/current64}"; cat $D/find_order_test.build/find_order_test.out 2>/dev/null || echo "find_order_test: BUILD FAIL (rc=$rc)"; } > $D/find_order_test.out
[ $rc = 0 ] && grep -q "^find_order_test: [0-9]* checks, 0 failures" $D/find_order_test.out
