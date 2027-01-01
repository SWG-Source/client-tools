#!/usr/bin/env bash
# gen.sh <tree> <outdir>: extract the three tested statements verbatim from a source tree (tree 174007 = before,
# tree 174007 + varargs-nonpod.patch = after) into <outdir>/{tell,login,planetmap}.inc.
set -euo pipefail
R=$1; O=$2; mkdir -p $O
G=$R/game/client/library/swgClientUserInterface/src/shared/page/SwgCuiGroup.cpp
L=$R/engine/client/library/clientUserInterface/src/shared/core/CuiLoginManager.cpp
P=$R/game/client/library/swgClientUserInterface/src/shared/page/SwgCuiPlanetMap.cpp
# Tell: the body of `if (member.first == m_popupMemberId) { ... }` up to and including Game::startChatInput.
awk '/if \(member.first == m_popupMemberId\)/{f=1;getline;next} f{print; if(/Game::startChatInput/) exit}' $G > $O/tell.inc
grep -m1 'Received cluster status for unknown cluster' $L > $O/login.inc
grep -m1 'SwgCuiPlanetMap placing marker for waypoint' $P > $O/planetmap.inc
for f in tell login planetmap; do [ -s $O/$f.inc ] || { echo "gen: empty $f.inc"; exit 1; }; done
