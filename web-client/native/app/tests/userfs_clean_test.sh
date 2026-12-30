#!/usr/bin/env bash
# userfs_clean_test.sh: Node checks for path cleanup and profile restore in the tree's (SWG_SRC_TREE, else platform/)
# library_swg_userfs.js. Output: $OUT/userfs_clean_test.out (default logs/wasm64-tests). Exit 0 = pass. CPU-light.
set -u
M=${SWG_PORT_ROOT}
JS=${SWG_SRC_TREE:+$SWG_SRC_TREE/wasm/userfs/library_swg_userfs.js}; JS=${JS:-$M/platform/wasm/userfs/library_swg_userfs.js}
OUT=${OUT:-$M/logs/wasm64-tests}; mkdir -p $OUT
{ echo "# library=$JS sha256=$(sha256sum "$JS" | cut -c1-16)"
  node "$M/app/tests/userfs_launch_test.mjs" "$JS" && node "$M/app/tests/userfs_clean_test.mjs" "$JS"
} > $OUT/userfs_clean_test.out 2>&1; rc=$?
tail -1 $OUT/userfs_clean_test.out; exit $rc
