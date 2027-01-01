#!/usr/bin/env bash
# userfs_flush_retry_test.sh: node check of SWGUSERFS queue/flushState retry in the tree's (SWG_SRC_TREE, else platform/)
# library_swg_userfs.js. Output: $OUT/userfs_flush_retry_test.out (default logs/wasm64-tests). Exit 0 = pass. CPU-light.
set -u
M=${SWG_PORT_ROOT}
JS=${SWG_SRC_TREE:+$SWG_SRC_TREE/wasm/userfs/library_swg_userfs.js}; JS=${JS:-$M/platform/wasm/userfs/library_swg_userfs.js}
OUT=${OUT:-$M/logs/wasm64-tests}; mkdir -p $OUT
{ echo "# library=$JS sha256=$(sha256sum $JS | cut -c1-16)"; node $M/app/tests/userfs_flush_retry_test.mjs $JS; } > $OUT/userfs_flush_retry_test.out 2>&1; rc=$?
tail -1 $OUT/userfs_flush_retry_test.out; exit $rc
