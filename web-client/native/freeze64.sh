#!/usr/bin/env bash
# freeze64.sh: freeze the current overlay tree for the wasm64 build. Runs overlay.sh, copies the new tree
# (symlinks kept) to .src-trees/wasm64-<stamp>, replaces every link into the mutable layers (platform/,
# patches/, proposed/) with a real copy, and pins it with .pin-wasm64-<stamp> (overlay.sh never deletes it).
# Upstream links point at the read-only nextgen / SWG Source trees, so the result is frozen.
# Pins master/flags.sh as <tree>/FLAGS.sh (flags.sh then sources it for SWG_SRC_TREE=<tree>).
# Writes FROZEN.sha256 (sha256 of every materialized layer file and FLAGS.sh) and prints the path and its digest.
set -euo pipefail
set +u; M=${SWG_PORT_ROOT}; set -u; M=${M:-$(cd "$(dirname "$0")" && pwd)}; cd $M
# stray-file gate: patch/editor leftovers (*.orig, *.rej, *~) in the mutable layers would be frozen and shipped.
stray=$(find platform patches \( -name '*.orig' -o -name '*.rej' -o -name '*~' \) -print)
[ -z "$stray" ] || { echo "freeze refused: stray patch/editor files under platform/ or patches/ (move them to logs/):"; echo "$stray"; exit 1; }
./overlay.sh >/dev/null
src=$(readlink -f src); stamp=$(date +%Y%m%d-%H%M%S); F=$M/.src-trees/wasm64-$stamp
touch $F.partial 2>/dev/null || true
cp -a "$src" "$F"; touch "$F/.pin-wasm64-$stamp"; rm -f "$F"/.pin-build-all* "$F"/.pin-published* 
( cd "$F" && find . -type l -printf '%p\t%l\n' ) | awk -F'\t' -v m="$M/" 'index($2, m"platform/")==1 || index($2, m"patches/")==1 || index($2, m"proposed/")==1' |
while IFS=$'\t' read -r p t; do cp --remove-destination "$t" "$F/$p"
  l=${t#$M/}; printf '%s\t%s\n' "${p#./}" "${l%%/*}" >> "$F/FROZEN.layers"; done   # each layer file's layer (tu_diff origin)
# SWG_FREEZE_PINS=<file>: lines "<sha256 prefix> <tree path> <source file>": freeze the handed-off version of a file
# whose live layer copy has moved on (the source's sha must start with the prefix; the tree path must exist).
if [ -n "${SWG_FREEZE_PINS:-}" ]; then while read -r h p s; do
  case "$h" in ''|\#*) continue;; esac
  [ -e "$F/$p" ] && [ "$(sha256sum < "$s" | cut -c1-${#h})" = "$h" ] || { echo "freeze pin failed: $h $p $s"; exit 1; }
  cp --remove-destination "$s" "$F/$p"; echo "pinned $p $h"
done < "$SWG_FREEZE_PINS"; fi
cp -a $M/stlport/stlport "$F/stlport-include"   # pinned STLport headers (flags.sh uses them for this tree)
cp -p $M/flags.sh "$F/FLAGS.sh"   # pinned compiler/link flags (flags.sh sources nothing else); in FROZEN.sha256
( cd "$F" && find . -type f ! -name '.pin-*' ! -name FROZEN.sha256 ! -name FROZEN.layers -print0 | sort -z | xargs -0 sha256sum ) > "$F/FROZEN.sha256"
rm -f $F.partial
echo "$F frozen: $(wc -l < $F/FROZEN.sha256) layer files, FROZEN.sha256 $(sha256sum $F/FROZEN.sha256 | cut -c1-16)"
exit 0
