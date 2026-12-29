#!/usr/bin/env bash
# record-src.sh <archive> <source file...> (integrator, 22 Dec; coordinator after build E shipped D's libswgmovie.a):
# writes <lib dir>/.src/<archive>.sha256: "# tree=<SWG_SRC_TREE basename>", "# archive=<sha256 of the archive>", then sha256sum lines of every compilation unit the
# archive was built from (paths relative to the tree when inside it, else absolute). verify-src.sh checks them before a set
# is made: every archive needs this record, for this tree, and every listed source must still hash the same.
# Flags (integrator 22 Dec, coordinator: no member without the build flags may enter F): the caller passes the exact
# compile flags in SWG_RECORD_FLAGS; they go to .src/<archive>.flags. verify-src.sh refuses an archive without -DNDEBUG.
RF=${SWG_RECORD_FLAGS:-}
set -euo pipefail
source "$(dirname "$(readlink -f "$0")")/flags.sh"   # the port root (record-src.sh lives there)
a=$1; shift; [ -e $R/.proposed ] && L=$SWG_BLD-proposed/lib || L=$SWG_BLD/lib; mkdir -p $L/.src
Rr=$(readlink -f $R); t=$L/.src/.$a.sha256.$$
[ -f $L/$a ] || { echo "record-src: no archive $L/$a"; exit 1; }
{ echo "# tree=$(basename $Rr)"; echo "# archive=$(sha256sum < $L/$a | cut -d' ' -f1)"; for f in "$@"; do f=$(readlink -f "$f"); p=${f#$Rr/}; (cd $Rr && sha256sum "$p"); done; } > $t
mv -f $t $L/.src/$a.sha256
{ [ -n "$RF" ] && printf '%s\n' "$RF" || echo "# flags not recorded"; } > $L/.src/.$a.flags.$$ && mv -f $L/.src/.$a.flags.$$ $L/.src/$a.flags
