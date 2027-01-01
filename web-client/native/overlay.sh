#!/usr/bin/env bash
# Rebuild the WASM source overlay: upstream nextgen sources (read-only, per-file symlinks),
# SWG Source Linux platform files where nextgen has none, then our own platform files (master/platform).
# Default layers: upstream, SWG Source linux, platform/, patches/.
# PROPOSED=1 additionally overlays proposed/ (behaviour-affecting upstream patches awaiting a decision; see NOTES.md);
# such a tree is marked with src/.proposed and is NOT the clean platform-layer build.
set -euo pipefail
# Lab paths below are written as placeholders in the published copy; "set +u" keeps an unset one empty, not fatal.
set +u; M=${SWG_PORT_ROOT}; NG=${SWG_NEXTGEN_SRC}; XS=${SWG_SOURCE_SRC}; set -u
M=${M:-$(cd "$(dirname "$0")" && pwd)}
# Base tree (upstream), first match wins:
#   SWG_UPSTREAM_SRC=<dir>       any client source tree with engine/, external/ and game/
#   SWG_UPSTREAM=nextgen         the nextgen client source tree, SWG_NEXTGEN_SRC
#   source/                      the published tree in this repository (with these layers already applied)
if [ -n "${SWG_UPSTREAM_SRC:-}" ]; then NS=$SWG_UPSTREAM_SRC
elif [ "${SWG_UPSTREAM:-}" = nextgen ]; then NS=$NG
else NS=$M/source; fi
for p in engine external game; do
  [ -d "$NS/$p" ] || { echo "overlay: stopped: the base tree $NS has no $p/ folder; set SWG_UPSTREAM_SRC to a client source tree (see README.md)" >&2; exit 1; }
done
# XS, the SWG Source tree (SWG_SOURCE_SRC): Linux platform files the base lacks. Optional: the published source/ has them.
# Safe while others compile: build a new tree under .src-trees/, then atomically repoint the src symlink
# (rename of a symlink). The previous tree is kept (in-flight compiles keep reading it); older ones are removed.
# Only overlay trees are ever deleted; platform/, patches/, proposed/ are never touched.
T=$M/.src-trees; mkdir -p "$T"
# One overlay run at a time (a concurrent run must not delete a tree another run is still building).
exec 9>"$M/.overlay.lock"; flock 9
if [ -d "$M/src" ] && [ ! -L "$M/src" ]; then mv "$M/src" "$T/legacy-$(date +%s%N)"; ln -sfn "$(ls -d "$T"/legacy-* | tail -1)" "$M/src"; fi
NEW=$T/tree-$(date +%Y%m%d%H%M%S%N)-$$
R=$NEW; mkdir -p "$R/engine"
for p in engine/shared engine/client external game nextgen; do [ -d "$NS/$p" ] && mkdir -p "$R/$(dirname $p)" && cp -rs "$NS/$p" "$R/$p"; done
[ -n "$XS" ] && [ -d "$XS/engine" ] || echo "overlay: no SWG Source tree (SWG_SOURCE_SRC); using the Linux platform files the base tree has"
for d in "$XS"/engine/shared/library/*/src/linux; do
  [ -d "$d" ] || continue
  n=$(basename "$(dirname "$(dirname "$d")")")
  [ -e "$R/engine/shared/library/$n/src/linux" ] || { [ -d "$R/engine/shared/library/$n/src" ] && cp -rs "$d" "$R/engine/shared/library/$n/src/linux"; }
done
lay() { ( cd "$1" && find . -type f ) | while read -r f; do mkdir -p "$R/$(dirname "$f")"; ln -sfn "$1/$f" "$R/$f"; done; }
lay "$M/platform"
# patches/: upstream fixes that cannot change native behaviour (code MSVC never instantiated); see NOTES.md.
lay "$M/patches"
# Case-correct links for mis-cased #include paths (native build was case-insensitive); see NOTES.md.
mkdir -p "$M/logs"; python3 -I "$M/caselinks.py" "$R" > "$M/logs/caselinks.txt"
if [ "${PROPOSED:-0}" = 1 ]; then lay "$M/proposed"; touch "$R/.proposed"; msg="overlay ok (WITH proposed upstream patches)"; else msg="overlay ok"; fi
# Atomic swap: new symlink beside src, then rename over it (rename(2) replaces the old link atomically).
PREV=$(readlink -f "$M/src" 2>/dev/null || true)
ln -sfn "$NEW" "$M/.src.new.$$" && mv -T "$M/.src.new.$$" "$M/src"
# Keep the new and the previous tree; remove older ones.
for t in "$T"/*; do [ "$t" = "$NEW" ] || [ "$t" = "$PREV" ] || ls "$t"/.pin-* >/dev/null 2>&1 || rm -rf "$t"; done
echo "$msg -> $(basename "$NEW") ($(find "$NEW" -type l -o -type f | wc -l) files, base $NS)"
