#!/usr/bin/env bash
# Verify the Classic UI callback is registered directly and receives every frame.
set -eu
M=${SWG_PORT_ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}
H=$(cd "$(dirname "$0")" && pwd)
T=${SWG_SRC_TREE:-$M/src}
[ -d "$T/engine" ] || T="$M/source"
OUT=${OUT:-$M/logs/wasm64-tests}
mkdir -p "$OUT"
O=$(mktemp -d)
trap 'rm -r -- "$O"' EXIT
python3 -I - "$T" "$O" <<'PY'
from pathlib import Path
import sys, re
root, out = map(Path, sys.argv[1:])
main = (root / "game/client/application/SwgClient/src/win32/ClientMain.cpp").read_text()
manager = (root / "engine/client/library/clientUserInterface/src/shared/core/CuiManager.cpp").read_text()
calls = re.findall(r"^\s*(CuiManager::setImplementationInstallFunctions\s*\([^;]+\);)", main, re.M)
if len(calls) != 1 or not re.search(r",\s*SwgCuiManager::update\s*\);$", calls[0]):
    sys.exit("Classic must register the UI update directly")
body = manager.split("void CuiManager::update (float elapsedTime)", 1)[1].split("\n}", 1)[0]
dispatch = re.findall(r"if\s*\(ms_implementationUpdateFunction\)\s*\(ms_implementationUpdateFunction\)\s*\(elapsedTime\);", body)
if len(dispatch) != 1:
    sys.exit("Expected one call to the registered UI update")
(out / "registration.inc").write_text(calls[0])
(out / "dispatch.inc").write_text(dispatch[0])
PY
g++ -std=c++14 -O2 -I"$O" "$H/settings_poll_test.cpp" -o "$O/test"
"$O/test" > "$OUT/settings_poll_test.out"
cat "$OUT/settings_poll_test.out"
