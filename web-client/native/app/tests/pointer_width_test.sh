#!/usr/bin/env bash
# Emscripten + Node with Memory64. No assets, archives or full client build.
set -eo pipefail
if ! command -v em++ >/dev/null && [[ -n ${EMSDK:-} ]]; then
  EMSDK_QUIET=1 source "$EMSDK/emsdk_env.sh" >/dev/null
fi
set -u
here=$(cd "$(dirname "$0")" && pwd)
tree=${SWG_SRC_TREE:-$here/../../source}
paths=$tree/engine/shared/library/sharedPathfinding
graphics=$tree/engine/client/library/clientGraphics/src/shared
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT

# The fixture supplies engine boundaries. Include the real pathfinding headers and
# implementations, and compile the two real sort methods without GPU dependencies.
mkdir -p "$tmp"/{sharedPathfinding,sharedFoundation,sharedMath,sharedFile,sharedDebug}
touch "$tmp"/sharedPathfinding/{FirstSharedPathfinding,PathGraph,PathEdge}.h \
  "$tmp"/sharedFoundation/{ExitChain,MemoryBlockManager,MemoryBlockManagerMacros}.h \
  "$tmp"/sharedMath/Vector.h "$tmp"/sharedFile/Iff.h "$tmp"/sharedDebug/PerformanceTimer.h
sed -n '/^inline int ShaderEffect::getShaderImplementationSortKey *(/,/^}/p' "$graphics/ShaderEffect.h" > "$tmp/sort.inc"
sed -n '/^int StaticShader::getShaderTemplateSortKey *(/,/^}/p' "$graphics/StaticShader.cpp" >> "$tmp/sort.inc"

em++ -std=gnu++14 -O2 -UNDEBUG -m64 -fms-extensions -sENVIRONMENT=node -sEXIT_RUNTIME=1 \
  -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=5GB -I"$tmp" -I"$paths/include/public" \
  -I"$paths/src/shared" -I"$graphics" "$here/pointer_width_test.cpp" -o "$tmp/test.js"
mkdir -p "${OUT:-$tmp}"
log=${OUT:-$tmp}/pointer_width_test.out
node "$tmp/test.js" | tee "$log"
grep -qx 'pointer_width_test: OK' "$log"
