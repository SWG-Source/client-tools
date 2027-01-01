#!/usr/bin/env bash
# Clean, coherent rebuild of every master archive from ONE overlay tree and ONE flags.sh, then publish an
# immutable set: build/sets/<stamp>/{*.a,MANIFEST.sha256,BUILDINFO}. Fails without publishing if anything fails.
# wasm64 (SWG_WASM64=1): objects/archives in build64/, STLport rebuilt into stlport/lib64, published to
# build/sets64/<stamp> with its own link build/current64 (build/sets and build/current are never touched).
# SWG_SRC_TREE=<frozen tree> (wasm64 only) builds from that pinned tree instead of running overlay.sh.
# SWG_ONLY_LIBS="a b" (wasm64 only): rebuild just those archives; every other archive in build64/lib must match
# build/current64's MANIFEST byte for byte, else nothing is published. wasm64 publishes only after the format
# gate (check-format64.sh: no printf/scanf argument whose size or value differs from native x64); SWG_FORMAT_GATE=0
# skips it and BUILDINFO records that.
set -uo pipefail
# wasm64-only guard (the owner: wasm64 only; integrator incident 21 Dec 19:02, a run without SWG_WASM64=1 built wasm32 and
# repointed build/current). First logic: no overlay, lock, build or publish happens without SWG_WASM64=1, and nothing
# below may write build/sets or build/current (wasm32; not ours). Exit 2 = refused.
[ "${SWG_WASM64:-}" = 1 ] || { echo "build-all: refused: wasm64 only, set SWG_WASM64=1 (build/sets and build/current are wasm32 and never touched)" >&2; exit 2; }
set +u; M=${SWG_PORT_ROOT}; set -u; M=${M:-$(cd "$(dirname "$0")" && pwd)}; cd $M
W=64
exec 9>$M/.build-all$W.lock; flock 9
if [ -n "$W" ] && [ -n "${SWG_SRC_TREE:-}" ]; then tree=$(readlink -f "$SWG_SRC_TREE"); else ./overlay.sh || exit 1; tree=$(readlink -f src); fi
pin=$tree/.pin-build-all$W-$$; touch $pin; trap "rm -f $pin" EXIT
export SWG_SRC_TREE=$tree; fail=0
source ./flags.sh
ONLY=""; [ -n "$W" ] && ONLY=${SWG_ONLY_LIBS:-}
want() { [ -z "$ONLY" ] || [[ " $ONLY " == *" $1 "* ]]; }
[ -z "$ONLY" ] || [ -s build/current$W/MANIFEST.sha256 ] || { echo "build-all: stopped: SWG_ONLY_LIBS needs an earlier complete set (build/current$W); run once without it" >&2; exit 1; }
# Withheld sources (published copy only): HELD.md, written by the sync, lists files kept out of the public repository.
# If a library this script compiles would need one of them, stop now with the reason instead of deep inside a compile.
# The lab has no HELD.md, so this never runs there.
if [ -f $M/HELD.md ]; then
  held=$(sed -n 's/^| `\(source\|platform\|patches\)\/\([^`]*\/library\/\([A-Za-z0-9_]*\)\/src\/\(shared\|linux\)\/[^`]*\.cpp\)` | \(.*\) |$/\3\t\2\t\5/p' $M/HELD.md |
    while IFS=$'\t' read -r lib p why; do
      grep -qE "^ *for l in .*[ ]$lib( |;)|want $lib " "$M/build-all.sh" && want $lib && [ ! -e "$tree/$p" ] && printf '%s\t%s\t%s\n' "$lib" "${p##*/}" "$why"
    done | sort -u)
  if [ -n "$held" ]; then
    echo "build-all: stopped: source files withheld from this repository ($(echo "$held" | cut -f3 | sort -u | paste -sd';' - | sed 's/;/; /g'); see HELD.md) are needed by $(echo "$held" | cut -f1 | sort -u | paste -sd, - | sed 's/,/, /g'): $(echo "$held" | cut -f2 | paste -sd, - | sed 's/,/, /g')." >&2
    exit 1
  fi
fi
# SWG_REPUBLISH=1 (wasm64): the archives in build64/lib were built from this same tree by the last build-all and are
# unchanged since (build64/lib/.built: tree + archive shas); skip compiling and rerun only the gates and publish.
# Used after a gate needed a board-justified RATCHET_ACCEPT. Anything else fails.
REPUB=0
if [ -n "$W" ] && [ "${SWG_REPUBLISH:-0}" = 1 ]; then
  [ -z "$ONLY" ] && [ "$(head -1 $SWG_BLD/lib/.built 2>/dev/null)" = "tree=$tree" ] && \
    [ "$(tail -n +2 $SWG_BLD/lib/.built)" = "$( (cd $SWG_BLD/lib && sha256sum *.a; sha256sum < $SWG_STLPORT_LIB) )" ] || \
    { echo "republish: build64/lib is not the unchanged build of $tree; not publishing"; exit 1; }
  REPUB=1; echo "republish: reusing build64/lib built from $(basename $tree)"
fi
if [ $REPUB = 0 ]; then
[ -n "$W" ] && want stlport && { bash stlport/build.sh || fail=1; }
for l in sharedCollision sharedCommandParser sharedCompression sharedDebug sharedFile sharedFoundation sharedFractal sharedGame sharedImage sharedInputMap sharedIoWin sharedLog sharedMath sharedMemoryManager sharedMessageDispatch sharedNetwork sharedNetworkMessages sharedObject sharedPathfinding sharedRandom sharedRegex sharedRemoteDebugServer sharedSkillSystem sharedSwitcher sharedSynchronization sharedTemplate sharedTemplateDefinition sharedThread sharedUtility sharedXml; do want $l || continue; ./build.sh $l shared || fail=1; done
for l in archive crypto fileInterface localization localizationArchive unicode unicodeArchive; do want $l || continue; ./build.sh $l ours || fail=1; done
for l in swgSharedNetworkMessages swgSharedUtility; do want $l || continue; ./build.sh $l game-shared || fail=1; done
for l in zlib pcre libxml2 udplibrary winsock; do want $l || continue; ./build3rd.sh $l || fail=1; done
if [ -z "${CORE:-}" ]; then
for l in clientObject clientAnimation clientSkeletalAnimation clientGame clientUserInterface clientBugReporting clientDirectInput; do want $l || continue; ./build.sh $l client || fail=1; done
want swgClientUserInterface && { ./build.sh swgClientUserInterface game-client || fail=1; }
for l in ui lcdui_src blat194 libEverQuestTCG vivoxSharedWrapper; do want $l || continue; ./build.sh $l 3rd || fail=1; done
fi
want clientAudio && { bash replacement/clientAudio/build-wasm.sh || fail=1; }
# integrator 22 Dec: libswgmovie.a from the frozen tree (before, only replacement/tests/build.sh built it, from replacement/)
[ -n "$W" ] && want libswgmovie && { bash build-movie-wasm64.sh || fail=1; }
fi
[ $fail = 0 ] || { echo "build failures; not publishing"; exit 1; }
# integrator 22 Dec (coordinator): every archive must carry a source record for THIS tree whose sources still match it
# (record-src.sh, written by each build step); otherwise nothing is published. Also guards SWG_REPUBLISH.
[ -n "$W" ] && { ./verify-src.sh "$tree" "$SWG_BLD/lib" || { echo "source records: archives not built from $(basename $tree); not publishing"; exit 1; }; }
[ -n "$W" ] && [ $REPUB = 0 ] && [ -z "$ONLY" ] && { echo "tree=$tree"; (cd $SWG_BLD/lib && sha256sum *.a; sha256sum < $SWG_STLPORT_LIB); } > $SWG_BLD/lib/.built
partial=""
if [ -n "$ONLY" ]; then
  prev=$(readlink -f build/current$W); partial="partial: rebuilt [$ONLY]; others identical to $(basename $prev)"
  while read -r h a; do
    want ${a%.a} && continue; [ "$a" = libstlport.a ] && f=$SWG_STLPORT_LIB || f=$SWG_BLD/lib/$a
    [ "$(sha256sum < $f | cut -d' ' -f1)" = "$h" ] || { echo "$a differs from $prev; not publishing"; exit 1; }
  done < $prev/MANIFEST.sha256
fi
gate="format gate: skipped (SWG_FORMAT_GATE=0)"
if [ -n "$W" ] && [ "${SWG_FORMAT_GATE:-1}" != 0 ]; then
  if [ $REPUB = 1 ] && [ -f "$SWG_BLD/lib/.format-pass" ] && [ "$(cat $SWG_BLD/lib/.format-pass)" = "$tree" ]; then gate="format gate: passed (this tree, earlier run)"
  else ./check-format64.sh "$tree" || { echo "format gate failed; not publishing"; exit 1; }; gate="format gate: passed"; echo "$tree" > $SWG_BLD/lib/.format-pass; fi
fi
stamp=$(date +%Y%m%d-%H%M%S)${CORE:+-core}; S=build/sets$W/$stamp
case "$S" in build/sets64/*) ;; *) echo "build-all: refused: publish path $S is not build/sets64 (wasm64 only)" >&2; exit 2;; esac
mkdir -p $S
if [ -n "$ONLY" ]; then for a in $(awk '{print $2}' $prev/MANIFEST.sha256); do [ "$a" = libstlport.a ] && cp -p $SWG_STLPORT_LIB $S/ || cp -p $SWG_BLD/lib/$a $S/; done
else cp -p $SWG_BLD/lib/*.a $SWG_STLPORT_LIB $S/; fi
{ echo "tree=$(basename $tree)"; [ -n "${SWG_BUILDINFO_EXTRA:-}" ] && printf "%s\n" "$SWG_BUILDINFO_EXTRA"; echo "flags=$SWG_FLAGS_FILE"; echo "flags_sha=$(sha256sum $SWG_FLAGS_FILE|cut -d' ' -f1)"; [ -n "$W" ] && echo "variant=wasm64 (MEMORY64, LP64)"; [ -n "$W" ] && echo "$gate"; [ -n "$partial" ] && echo "$partial"; echo "CXXFLAGS=$CXXFLAGS"; } > $S/BUILDINFO
(cd $S && sha256sum *.a > MANIFEST.sha256)
chmod -R a-w $S
touch $tree/.pin-published$W-$stamp
# SWG_HOLD_CURRENT=1 (wasm64, coordinator 22 Dec): publish the set but leave build/current64 where it is until the
# start check on the card has passed; then repoint by hand: ln -sfn sets64/<stamp> build/current64.
if [ "$W" = 64 ] && [ "${SWG_HOLD_CURRENT:-0}" = 1 ]; then echo "PUBLISHED $S (current64 held at $(readlink build/current64))"
else [ "$W" = 64 ] && ln -sfn sets$W/$stamp build/current$W; echo "PUBLISHED $S"; fi
