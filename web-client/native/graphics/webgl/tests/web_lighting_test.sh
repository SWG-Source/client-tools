#!/usr/bin/env bash
# Exercise the lighting receiver without opening a client, display or hardware GPU.
set -euo pipefail
base=$(cd "$(dirname "$0")" && pwd)
scratch=$(mktemp -d)
cleanup() {
  if [[ -f "$scratch/test" ]]; then unlink "$scratch/test"; fi
  rmdir "$scratch"
}
trap cleanup EXIT
"${CXX:-c++}" -std=gnu++17 -Wall -Wextra -Werror \
  -I"$base/../../../source/engine/client/library/clientGraphics/include/public" "$base/web_lighting_test.cpp" \
  -o "$scratch/test" -lEGL -lGLESv2
export EGL_PLATFORM=surfaceless LIBGL_ALWAYS_SOFTWARE=1 GALLIUM_DRIVER=llvmpipe
export LP_NUM_THREADS=1 MESA_SHADER_CACHE_DISABLE=true
if [[ -r /usr/share/glvnd/egl_vendor.d/50_mesa.json ]]; then
  export __EGL_VENDOR_LIBRARY_FILENAMES=/usr/share/glvnd/egl_vendor.d/50_mesa.json
fi
"$scratch/test"
