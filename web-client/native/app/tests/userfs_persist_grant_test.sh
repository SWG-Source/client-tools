#!/usr/bin/env bash
# userfs_persist_grant_test.sh: node check of SWGUSERFS persist() re-asking in the tree's
# (SWG_SRC_TREE, else platform/) library_swg_userfs.js. Output: $OUT/userfs_persist_grant_test.out. Exit 0 = pass.
set -u
M=${SWG_PORT_ROOT}
JS=${SWG_SRC_TREE:+$SWG_SRC_TREE/wasm/userfs/library_swg_userfs.js}; JS=${USERFS_JS:-${JS:-$M/platform/wasm/userfs/library_swg_userfs.js}}
OUT=${OUT:-$M/logs/wasm64-tests}; mkdir -p $OUT
{ echo "# library=$JS sha256=$(sha256sum $JS | cut -c1-16)"; node $M/app/tests/userfs_persist_grant_test.mjs $JS; } > $OUT/userfs_persist_grant_test.out 2>&1; rc=$?
tail -1 $OUT/userfs_persist_grant_test.out; exit $rc
