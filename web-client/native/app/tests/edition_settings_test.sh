#!/usr/bin/env bash
# Exercise the Classic settings implementation without requiring game assets.
set -euo pipefail
D=$(cd "$(dirname "$0")" && pwd)
T=$(readlink -f "${SWG_SRC_TREE:-$D/../../source}")/engine/shared/library
O=$(mktemp -d)
trap 'rm -r -- "$O"' EXIT
mkdir -p "$O/real" "$O/sharedUtility" "$O/game"
# The stub defines Tag and the small set of OS and IFF operations used by these two files.
sed '/Tag.h"/d' "$T/sharedFoundation/src/shared/ConfigFile.h" > "$O/real/ConfigFile.h"
cp "$T/sharedFoundation/src/shared/ConfigFile.cpp" "$T/sharedUtility/src/shared/OptionManager.cpp" "$O/"
cp "$T/sharedUtility/src/shared/OptionManager.h" "$O/sharedUtility/"
printf '[ClientObject]\nrenderShadows=1\n.include "options.cfg"\n' > "$O/game/client.cfg"
printf '[ClientGraphics]\ngamma=1.25\nscreenShotQuality=80\n' > "$O/game/options.cfg"
g++ -std=c++17 -g -fsanitize=address,undefined -I"$O" -I"$D/edition_settings_stub" "$D/edition_settings_test.cpp" -o "$O/test"
(cd "$O/game" && "$O/test") | tee "${OUT:-$O}/edition_settings_test.out"
