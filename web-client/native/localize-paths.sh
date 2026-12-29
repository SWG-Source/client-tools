#!/usr/bin/env bash
# localize-paths.sh <out-dir>: copy this native/ tree to <out-dir> with the path placeholders filled in from the
# environment. Shell scripts and Python already read ${SWG_PORT_ROOT} etc. from the environment at run time; a few
# C++ tests and browser harnesses (.cpp/.mjs/.js) carry the same ${VAR} text inside string literals or #include
# lines, which only this step can resolve. Unset variables are left as they are and listed.
set -euo pipefail
OUT=${1:?usage: localize-paths.sh <out-dir>}; HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
VARS='SWG_PORT_ROOT SWG_NEXTGEN_SRC SWG_NEXTGEN SWG_SOURCE_SRC SWG_LAB EMSDK HOME'
mkdir -p "$OUT"; rsync -a --exclude=.git "$HERE/" "$OUT/"
for v in $VARS; do [ -n "${!v:-}" ] || echo "unset: $v (placeholders left)"; done
grep -rlIZ -E '\$\{(SWG_PORT_ROOT|SWG_NEXTGEN_SRC|SWG_NEXTGEN|SWG_SOURCE_SRC|SWG_LAB|EMSDK|HOME)\}' "$OUT" \
  --include='*.cpp' --include='*.h' --include='*.c' --include='*.mjs' --include='*.js' --include='*.txt' |
while IFS= read -r -d '' f; do
  for v in $VARS; do [ -n "${!v:-}" ] && sed -i "s#\${$v}#${!v}#g" "$f"; done
  echo "localized ${f#"$OUT"/}"
done
