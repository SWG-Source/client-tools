#!/usr/bin/env bash
# Exercise the real selection and firing code without linking the renderer or starting a game.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
port=${SWG_PORT_ROOT:-$(cd "$here/../.." && pwd)}
tree=${SWG_SRC_TREE:-$port/source}
space="$tree/engine/client/library/clientGame/src/shared/space"
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT

# Keep the manager's own initial state and complete methods. The fixture supplies the ship and world.
awk '
    /^[[:space:]]*int (const cs_resetGroup|s_currentGroupByGroupType\[)/ { print }
    /^(void|bool|int) ShipWeaponGroupManager::(getCurrentGroup|updateWeaponGroups|findCurrentGroup|fireCurrentWeaponGroupForShip|fireWeaponGroupForCurrentShip|stopFiringWeaponGroupForCurrentShip)\(/ { body = 1; count++ }
    body { print }
    /^[}]/ { body = 0 }
    END { if (count != 6 || body) exit 1 }
' "$space/ShipWeaponGroupManager.cpp" > "$out/manager.inc"
args=(-std=c++14 -UNDEBUG -I"$out" -I"$space" -I"$tree/engine/shared/library/sharedGame/src/shared/space"
      "$here/ground_pilot_test.cpp")
if [[ ${SWG_WASM64:-0} == 1 ]]; then
    em++ -m64 -O1 -sENVIRONMENT=node "${args[@]}" -o "$out/test.js"
    "${EMSDK_NODE:-node}" "$out/test.js"
else
    "${CXX:-c++}" "${args[@]}" -o "$out/test"
    "$out/test"
fi
