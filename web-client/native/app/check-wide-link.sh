#!/usr/bin/env bash
# Fails if a wasm-ld link map (-Wl,-Map=...) pulled any of musl's wide-character
# objects (32-bit wchar_t) out of emscripten's libc: with the native 16-bit
# wchar_t every wide function must come from WasmWide.cpp. (win32 worker)
#   app/check-wide-link.sh <link.map>
set -euo pipefail
map=${1:?usage: check-wide-link.sh <link.map>}
[ -s "$map" ] || { echo "check-wide-link: no link map $map"; exit 2; }
pat='libc[^/ ]*\.a\((wcs[a-z_]*|wmem[a-z]*|wc[a-z]*tomb|mbs[a-z]*|mbr[a-z]*|mbtowc|btowc|wctob|isw[a-z]*|tow[a-z]*|wctype[a-z_]*|wctrans|iswctype|[v]?s?w(printf|scanf)|vfw(printf|scanf)|fw(printf|scanf|ide)|getw[a-z]*|putw[a-z]*|ungetwc|fgetw[a-z]*|fputw[a-z]*|wcwidth|wcswidth|wcsftime|wcstod|wcstol|wcsto[a-z]*|wmemcpy)\.o\)'
hits=$(grep -oE "$pat" "$map" | sort -u || true)
if [ -n "$hits" ]; then
  echo "check-wide-link: musl wide-character objects linked:"; echo "$hits"; exit 1
fi
echo "check-wide-link: no musl wide-character objects in $(basename "$map")"
