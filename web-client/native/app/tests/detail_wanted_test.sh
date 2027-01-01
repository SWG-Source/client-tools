#!/usr/bin/env bash
# Compare queued detail levels with a linear nearest-first queue.
set -euo pipefail
H=$(cd "$(dirname "$0")" && pwd)
M=${SWG_PORT_ROOT:-$(cd "$H/../.." && pwd)}
T=${SWG_SRC_TREE:-$M/src}
[ -d "$T/engine" ] || T=$M/source
O=$(mktemp -d)
trap 'rm -rf "$O"' EXIT
"${CXX:-g++}" -std=gnu++14 -O2 -I"$T/engine/client/library/clientObject/src/shared/appearance" "$H/detail_wanted_test.cpp" -o "$O/test"
"$O/test"
