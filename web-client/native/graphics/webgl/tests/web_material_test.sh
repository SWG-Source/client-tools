#!/usr/bin/env bash
# Host-only shader test. No game files, display server or hardware GPU.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
cd "$scratch"
# Test the production linker body on the host. Leave out its wasm64 target
# guard, and supply the monotonic clock in web_material_test.cpp.
sed -n '/^#include "SwgProgram.h"/,$p' "$root/program/SwgProgram.cpp" > linker.cpp
"${CXX:-c++}" -std=gnu++14 -pthread -DSWG_CLASSIC_ONLY \
  -I"$root/translator" -I"$root/program" -I"$root/draw" \
  -I"$root/../../source/engine/client/library/clientGraphics/include/public" \
  "$root/tests/web_material_test.cpp" linker.cpp "$root/translator/Pixel.cpp" "$root/translator/Vertex.cpp" \
  -lEGL -lGLESv2 -o test
export EGL_PLATFORM=surfaceless LIBGL_ALWAYS_SOFTWARE=1 GALLIUM_DRIVER=llvmpipe
export LP_NUM_THREADS=1 MESA_SHADER_CACHE_DISABLE=true
if [[ -r /usr/share/glvnd/egl_vendor.d/50_mesa.json ]]; then
  export __EGL_VENDOR_LIBRARY_FILENAMES=/usr/share/glvnd/egl_vendor.d/50_mesa.json
fi
./test
if command -v glslangValidator >/dev/null; then
  for stage in stock local world water; do
    glslangValidator -l "$stage.vert" "$stage.frag"
  done
fi
