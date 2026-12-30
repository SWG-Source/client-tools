#!/bin/bash
# run.sh: needs no game and no browser. What the depth grid hides is checked with exact rays; a deliberately broken grid must fail
# the same test. CASES=60000 by default.
set -eo pipefail; D=$(cd "$(dirname "$0")/.." && pwd); o=$(mktemp -d); trap 'rm -r "$o"' EXIT; F="-O2 -std=c++17 -w -include array -I$D/include -I$D/src"
g++ $F $D/tests/gaps.cpp $D/src/SwgVisibility.cpp -o $o/gaps; $o/gaps ${CASES:-60000}
g++ $F -DSWG_VIS_BROKEN_GRID $D/tests/gaps.cpp $D/src/SwgVisibility.cpp -o $o/broken
if $o/broken ${CASES:-60000} > $o/log; then echo "FAIL: the broken grid passed"; exit 1; fi; echo "PASS: the broken grid is caught"
g++ $F $D/tests/porch.cpp $D/src/SwgVisibility.cpp -o $o/porch; $o/porch
g++ $F -DSWG_VIS_OWN_HULL_HIDES $D/tests/porch.cpp $D/src/SwgVisibility.cpp -o $o/porchBad
if $o/porchBad > $o/log; then echo "FAIL: a hull that hides its own porch passed"; exit 1; fi; echo "PASS: a hull that hides its own porch is caught"
A="-DSWG_VIS_ASKED=asked -include $D/tests/asked.h"
g++ $F $A $D/tests/arrivals.cpp $D/src/SwgVisibility.cpp -o $o/arrivals; $o/arrivals
g++ $F $A -DSWG_VIS_FORGET_NOBODY $D/tests/arrivals.cpp $D/src/SwgVisibility.cpp -o $o/forget
if $o/forget > $o/log; then echo "FAIL: houses that come and go unnoticed passed"; exit 1; fi; echo "PASS: houses that come and go unnoticed are caught"
g++ $F -DSWG_VIS_SIGHT_ALWAYS $D/tests/porch.cpp $D/src/SwgVisibility.cpp -o $o/sight
if $o/sight > $o/log; then echo "FAIL: everything in plain sight passed"; exit 1; fi; echo "PASS: everything in plain sight is caught"
