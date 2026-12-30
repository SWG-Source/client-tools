#!/usr/bin/env bash
# scan.sh <32|64> <outdir> [extra warning flags]: syntax-only pass over every library build-all builds, from
# the audit tree (SWG_SRC_TREE), with -Wformat (default) collecting warnings per file. Audit only; no objects.
set -uo pipefail
V=$1; O=$2; W=${3:--Wformat}
[ "$V" = 64 ] && export SWG_WASM64=1 || export SWG_WASM64=0
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source ${SWG_PORT_ROOT}/flags.sh
rm -rf $O; mkdir -p $O/files; : > $O/list
export CXXFLAGS="$CXXFLAGS -DSWG_MINIAUDIO $W" O
LIBS_ALL="sharedCollision:shared sharedCommandParser:shared sharedCompression:shared sharedDebug:shared sharedFile:shared sharedFoundation:shared sharedFractal:shared sharedGame:shared sharedImage:shared sharedInputMap:shared sharedIoWin:shared sharedLog:shared sharedMath:shared sharedMemoryManager:shared sharedMessageDispatch:shared sharedNetwork:shared sharedNetworkMessages:shared sharedObject:shared sharedPathfinding:shared sharedRandom:shared sharedRegex:shared sharedRemoteDebugServer:shared sharedSkillSystem:shared sharedSwitcher:shared sharedSynchronization:shared sharedThread:shared sharedUtility:shared sharedXml:shared archive:ours crypto:ours fileInterface:ours localization:ours localizationArchive:ours unicode:ours unicodeArchive:ours swgSharedNetworkMessages:game-shared swgSharedUtility:game-shared clientObject:client clientAnimation:client clientSkeletalAnimation:client clientGame:client clientUserInterface:client clientBugReporting:client clientDirectInput:client clientAudio:client clientGraphics:client clientTextureRenderer:client clientParticle:client swgClientUserInterface:game-client ui:3rd lcdui_src:3rd blat194:3rd libEverQuestTCG:3rd vivoxSharedWrapper:3rd"
LIBS=${SCAN_LIBS:-$LIBS_ALL}   # SCAN_LIBS="lib:grp ..." scans a subset
command -v em++ >/dev/null || { echo "scan: stopped: em++ is not there (EMSDK=$EMSDK)" >&2; exit 2; }
for lg in $LIBS; do
  l=${lg%%:*}; g=${lg#*:}; export LINC="$(lib_inc $l $g) $INC"
  lib_files $l $g > $O/list.$l; cat $O/list.$l >> $O/list
  xargs -a $O/list.$l -d '\n' -P "${JOBS:-8}" -I{} sh -c 'f="{}"; n=$(echo "$f" | md5sum | cut -c1-12); em++ $CXXFLAGS -fsyntax-only $LINC "$f" > $O/files/$n.log 2>&1 || echo "$f" >> $O/failed'
done
want=$(sort -u $O/list | wc -l); seen=$(ls $O/files | wc -l)
[ "$want" != 0 ] && [ "$want" = "$seen" ] || { echo "scan: stopped: $seen of $want source files were checked" >&2; exit 2; }
cat $O/files/*.log | grep "warning:" | grep -v "Wmacro-redefined\|-Wdeprecated\]" | sort -u > $O/warnings.txt
echo "files=$(wc -l < $O/list) failed=$(cat $O/failed 2>/dev/null | wc -l) warnings=$(wc -l < $O/warnings.txt)"
