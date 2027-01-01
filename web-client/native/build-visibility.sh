#!/bin/bash
# build-visibility.sh OUT.a : compiles sdk-replacements/visibility (one file) with the engine's own flags.
set -eo pipefail; cd "$(dirname "$0")"; OUT=$(realpath -m "$1"); source "${EMSDK:-$HOME/emsdk}/emsdk_env.sh" >/dev/null 2>&1; export SWG_WASM64=1; source ./flags.sh; mkdir -p "$(dirname "$OUT")"
D=$R/sdk-replacements/visibility; [ -d "$D/include" ] || D=$PWD/sdk-replacements/visibility; o=$(mktemp -d); trap 'rm -r "$o"' EXIT
em++ $CXXFLAGS -O2 -DDPVS=SwgVis -I$D/include -I$D/src $(lib_inc clientGraphics client | tr ' ' '\n' | grep -v /3rd/library/dpvs | tr '\n' ' ') $INC -c $D/src/SwgVisibility.cpp -o $o/SwgVisibility.o
rm -f "$OUT"; emar rcsD "$OUT" $o/SwgVisibility.o; llvm-nm --defined-only "$OUT" 2>/dev/null | grep -c SwgVis || true
