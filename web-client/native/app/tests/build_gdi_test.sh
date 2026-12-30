#!/usr/bin/env bash
# Builds and runs gdi_test (Win32Gdi.cpp, staged in platform/wasm/win32/gdi) under node. Exit 0 = pass.
set -euo pipefail
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
M=$(cd "$(dirname "$0")/../.." && pwd)
P=$M/platform
O=$M/app/build/tests
mkdir -p $O
em++ -std=gnu++14 -O1 -pthread -fshort-wchar -Xclang -fno-wchar -include $P/wasm/include/SwgWasmWchar.h \
  -I$P/wasm/include -I$P/wasm/win32/include -I$P/engine/shared/library/sharedFoundation/include/public -I$M/src/engine/shared/library/sharedFoundation/include/public \
  -DLINUX=1 -DPLATFORM_LINUX=1 -DPLATFORM_WASM=1 \
  $P/wasm/win32/gdi/Win32Gdi.cpp $M/app/tests/gdi_test.cpp -sEXIT_RUNTIME=1 -o $O/gdi_test.js
node $O/gdi_test.js
