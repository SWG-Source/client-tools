#!/usr/bin/env bash
# Exercise the actual input branches against a headless page and command queue.
# SWG_WASM64=1 selects em++ and Node. Otherwise use the host C++ compiler.
set -eo pipefail
H=$(cd "$(dirname "$0")" && pwd)
M=${SWG_PORT_ROOT:-$(cd "$H/../.." && pwd)}
T=${SWG_SRC_TREE:-$M/source}
U=$T/external/3rd/library/ui/src
B=$(mktemp -d)
trap 'rm -rf "$B"' EXIT
if [[ -n ${OUT:-} ]]; then
  mkdir -p "$OUT"
  exec > >(tee "$OUT/cui_input_test.out") 2>&1
fi
python3 - "$B" "$T/engine/client/library/clientUserInterface/src/shared/core/CuiIoWin.cpp" "$U/win32" <<'PY'
from pathlib import Path
import sys
out, io_file, ui = map(Path, sys.argv[1:])
io = io_file.read_text()
manager = (ui / "UIManager.cpp").read_text()

def section(source, start, end):
    i = source.index(start)
    return source[i:source.index(end, i)] + "\n"

def method(source, name):
    return section(source, name, "\n}") + "}\n"

(out / "reset.inc").write_text(section(io, "case IOET_WindowOpen:", "case IOET_KeyDown:"))
(out / "dispatch.inc").write_text(section(io, "bool shouldResetInput = false;", "updateMouseLookState("))
(out / "context.inc").write_text(section(manager, "if (mContextInfo.update (Ticks))", "\n\t\telse\n"))
(out / "methods.inc").write_text(
    method((ui / "UIMessage.cpp").read_text(), "UIMessage::UIMessage ()") +
    method(io, "void CuiIoWin::setMouseLookState(") +
    "".join(method(manager, name) for name in (
        "bool UIManager::ContextInfo::update", "void UIManager::ContextInfo::reset",
        "void UIManager::DrawCursor", "void UIManager::ClearMouseDownControl",
        "void UIManager::AbortDragAndDrop", "void UIManager::CancelMouseInput")))
PY
args=(-std=c++17 -fno-operator-names -O2 -UNDEBUG -I"$B" -I"$U/win32" -I"$U/shared" "$H/cui_input_test.cpp")
if [[ ${SWG_WASM64:-0} = 1 ]]; then
  if [[ -n ${EMSDK:-} ]]; then source "$EMSDK/emsdk_env.sh" >/dev/null 2>&1; fi
  em++ "${args[@]}" -m64 -sENVIRONMENT=node -sEXIT_RUNTIME=1 -o "$B/test.js"
  node "$B/test.js"
else
  "${CXX:-c++}" "${args[@]}" -o "$B/test"
  "$B/test"
fi
