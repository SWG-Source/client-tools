#!/usr/bin/env bash
# Run the Demand.inc lifecycle regression with a host C++14 compiler.
set -euo pipefail
tests=$(cd "$(dirname "$0")" && pwd)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
for shared in 0 1; do
  "${CXX:-c++}" -std=c++14 -DSWG_SHARED_GPU="$shared" "$tests/demand_lifetime_test.cpp" -o "$scratch/demand"
  "$scratch/demand"
done
