#!/usr/bin/env bash
# Run on a host with a C++14 compiler. Also validate the generated GLSL if glslang is installed.
set -euo pipefail
tests=$(cd "$(dirname "$0")" && pwd)
translator=$tests/../translator
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
cd "$scratch"
"${CXX:-c++}" -std=gnu++14 -pthread -DSWG_CLASSIC_ONLY -I"$translator" \
  "$tests/classic_vertex_test.cpp" "$translator/Pixel.cpp" "$translator/Vertex.cpp" -o test-vertex
./test-vertex
cmp assembly.vert cached.vert
if command -v glslangValidator >/dev/null; then
  glslangValidator assembly.vert hlsl.vert
fi
echo "WebGL vertex translation passed"
