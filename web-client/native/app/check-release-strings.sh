#!/usr/bin/env bash
# check-release-strings.sh <SwgClient.wasm> (wasm64 integrator): byte-scan gate for code the owner ruled out of the
# release (2026-12-21: the Rori material-lab and portrait-preview hooks). Fails (exit 1) if any listed string is in the
# binary. build-app.sh runs it after the wasm64 link: blocking once the release-cut patch is in the frozen tree
# (SWG_RELEASE_STRINGS_GATE=1), record-only before that.
set -uo pipefail
w=$1; bad=0
# Also the terrain lab and material trace code, and the plant objects and clock used only in tests.
for s in rori-lab roriMaterialLab previewPortrait rori- roriTerrain materialTrace material.log SWG_PIXEL_TEST_PLANTS "SWG WebGL test clock" "[plantcheck]"; do
  n=$(grep -caF "$s" "$w"); echo "release strings: $s=$n"; [ "$n" = 0 ] || bad=1
done
# Game files must come from the selected installation.
if LC_ALL=C grep -aEiq '[a-zA-Z0-9_.-]+\.(tre|toc|cso)\b' "$w"; then
  echo 'unexpected embedded archive or shader pathname' >&2; bad=1
fi
# No lab or home paths compiled in (flags.sh SWG_PREFIX_MAP strips the tree/master roots).
for s in "/m""nt/" "/h""ome/"; do   # split so the fork scrubber does not read them as private paths
  n=$(grep -caF "$s" "$w"); echo "release strings: $s=$n"; [ "$n" = 0 ] || { bad=1; grep -aoE "$s[[:print:]]{0,120}" "$w" | head -5 | sed 's/^/  /'; }
done
# Fail if any dPVS library string or symbol is left (SWG_RELEASE_NO_DPVS=0 only for an older build that still links it).
if [ "${SWG_RELEASE_NO_DPVS:-1}" = 1 ]; then
  for s in N4DPVS "dPVS %d" "dpvs@hybrid" "Hybrid Graphics" "hybrid.fi"; do
    n=$(grep -caF "$s" "$w"); echo "release strings (no dPVS): $s=$n"; [ "$n" = 0 ] || bad=1
  done
  for a in ${SWG_RELEASE_LINK_ARCHIVES:-}; do
    case "$(basename "$a")" in dpvs*.a) echo "release link (no dPVS): $a is the dPVS library"; bad=1; continue;; esac
    n=$(llvm-nm --defined-only "$a" 2>/dev/null | grep -c "4DPVS"); echo "release link (no dPVS): $a DPVS symbols=$n"; [ "$n" = 0 ] || bad=1
  done
fi
exit $bad
