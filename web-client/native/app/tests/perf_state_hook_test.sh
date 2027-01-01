#!/usr/bin/env bash
# perf_state_hook_test.sh: gate for the PERF-REC game-state hook in Game.cpp (census rows
# div-branch-build-plumbing-956c7b324ce5, div-branch-wasm-only-3f20cc164aea, div-patch-wasm-gated-31fe6efe47a2).
# Reads Game.cpp from $SWG_SRC_TREE, extracts the weak swg_perf_state declaration and the __EMSCRIPTEN__ hook block
# from Game::runGameLoopOnce verbatim, and runs that block natively against fakes plus the real counter-block writer
# (PerfBlock.inc beside this script): loading, moving, planet and speed must come out as the page reads them.
# A second build without the writer checks the weak reference stays null and the hook does nothing.
# Exit 0 = pass. Last line: "perf_state_hook_test: N checks, K failures".
set -u
# integrator 22 Dec (coordinator): run-wasm64.sh counts PASS only with a non-empty $OUT/perf_state_hook_test.out; when OUT is set, rerun
# this script with its whole output in that file, print it too, and keep the exit code.
if [ -n "${OUT:-}" ] && [ -z "${_SWG_OUTFILE:-}" ]; then mkdir -p "$OUT"; _SWG_OUTFILE=1 bash "$0" "$@" > "$OUT/perf_state_hook_test.out" 2>&1; rc=$?; cat "$OUT/perf_state_hook_test.out"; exit $rc; fi
M=${SWG_PORT_ROOT}
H=$(cd "$(dirname "$0")" && pwd)
T=$(readlink -f "${SWG_SRC_TREE:-$M/src}")
CPP=$T/engine/client/library/clientGame/src/shared/core/Game.cpp
OUT=${OUT:-$M/logs/wasm64-tests}; O=$OUT/perf_state_hook_test.build; rm -rf "$O"; mkdir -p "$O"
CXX=${CXX:-g++}
n=0; f=0
echo "# tree=$(basename "$T")"
if [ ! -f "$CPP" ]; then
  echo "NOT OK  Game.cpp missing: $CPP"; echo "perf_state_hook_test: 1 checks, 1 failures"; exit 1
fi
r=$(python3 -I "$H/extract_hook.py" "$CPP" "$O"); rc=$?
echo "$r"; n=$((n + $(grep -c '' <<<"$r"))); f=$((f + $(grep -c '^NOT OK' <<<"$r")))
if [ $rc -eq 0 ]; then
  cp "$H/PerfBlock.inc" "$H/perf_state_hook_test.cpp" "$O/"
  for w in 1 0; do
    if $CXX -std=c++17 -O1 -Wall -Wno-unused-function -DHAVE_WRITER=$w -I"$O" "$O/perf_state_hook_test.cpp" -o "$O/t$w" > "$O/build$w.log" 2>&1; then
      r=$(timeout 30 "$O/t$w"); rc=$?
      echo "$r" | sed '$d'
      last=$(tail -1 <<<"$r")
      c=$(sed -nE 's/.*: ([0-9]+) checks, ([0-9]+) failures$/\1/p' <<<"$last"); b=$(sed -nE 's/.*: ([0-9]+) checks, ([0-9]+) failures$/\2/p' <<<"$last")
      [ -n "$c" ] || { c=1; b=1; echo "NOT OK  run (writer=$w) ended without a summary (exit $rc)"; }
      [ $rc -eq 0 ] || [ "$b" -gt 0 ] || { b=1; echo "NOT OK  run (writer=$w) exit $rc"; }
      n=$((n + c)); f=$((f + b))
    else
      n=$((n + 1)); f=$((f + 1)); echo "NOT OK  build (writer=$w): $(grep -m3 'error' "$O/build$w.log" | cut -c1-300)"
    fi
  done
fi
echo "perf_state_hook_test: $n checks, $f failures"
[ $f -eq 0 ]
