#!/usr/bin/env bash
# Compile the manager's CPU routines and the actual scene mask without the game or GL.
set -euo pipefail
tests=$(cd "$(dirname "$0")" && pwd)
src="$tests/../../../source/engine"
lib="$src/client/library"
manager="$lib/clientGraphics/src/shared/NextGen/CascadedShadowMapManager"
scene="$lib/clientGame/src/shared/scene/WebShadowCasters.h"
scratch=$(mktemp -d)
cleanup() {
  for path in "$scratch"/{manager.h,normalize.inc,cascades.inc,mask.inc,cascades,fade.inc,eligible.inc,visibility}; do
    if [[ -f "$path" ]]; then unlink "$path"; fi
  done
  rmdir "$scratch"
}
trap cleanup EXIT
sed '/^#include/d' "$manager.h" > "$scratch/manager.h"
sed -n '/^bool Vector::normalize(void)/,/^}/p' "$src/shared/library/sharedMath/src/shared/Vector.cpp" > "$scratch/normalize.inc"
sed -n '/float const kEpsilon =/p; /inline float ngClampFloat/,/void setIdentity4x4/{/void setIdentity4x4/!p;}
  /^CascadedShadowMapManager::Config::Config()/,/^}/p
  /^void CascadedShadowMapManager::computePracticalSplits/,/^void CascadedShadowMapManager::deviceLost/{/::deviceLost/!p;}' \
  "$manager.cpp" > "$scratch/cascades.inc"
sed -n '/typedef CascadedShadowMapManager Maps;/,/inline void collect(/{/inline void collect(/!p;}' "$scene" > "$scratch/mask.inc"
"${CXX:-c++}" -std=c++14 -Wall -Wextra -Werror -I"$scratch" -I"$src/shared/library/sharedMath/include/public" \
  "$tests/web_shadow_cascades_test.cpp" -o "$scratch/cascades"
"$scratch/cascades"

mesh="$lib/clientObject/src/shared/appearance/MeshAppearance"
vis="$tests/../../../platform/sdk-replacements/visibility"
sed -n '/bool.*usesAlphaFade() const/p' "$mesh.h" > "$scratch/fade.inc"
sed -n '/^bool MeshAppearance::canCastWebShadow() const/,/^}/p' "$mesh.cpp" > "$scratch/eligible.inc"
"${CXX:-c++}" -std=c++17 -include array -I"$scratch" -I"$vis/include" -I"$vis/src" \
  "$tests/web_shadow_visibility_test.cpp" "$vis/src/SwgVisibility.cpp" -o "$scratch/visibility"
"$scratch/visibility"
