#!/usr/bin/env bash
# verify-src.sh <tree> <lib dir> (integrator, 22 Dec): refuse a candidate set unless EVERY archive in <lib dir> has
# .src/<archive>.sha256 recorded for exactly this tree and exactly this archive (sha256), its archive is not older than that record, and every listed
# compilation unit still hashes the same in the tree. Exit 0 ok, 1 refused (one line per problem).
set -uo pipefail
T=$(readlink -f "$1"); L=$(readlink -f "$2"); bad=0; n=0
for a in $L/*.a; do b=$(basename $a); r=$L/.src/$b.sha256; n=$((n+1))
  [ -f $r ] || { echo "verify-src: $b has no source record"; bad=1; continue; }
  [ "$(head -1 $r)" = "# tree=$(basename $T)" ] || { echo "verify-src: $b was recorded for $(head -1 $r | cut -c3-), not $(basename $T)"; bad=1; continue; }
  [ "$(sed -n 2p $r)" = "# archive=$(sha256sum < $a | cut -d' ' -f1)" ] || { echo "verify-src: $b is not the archive its source record was written for"; bad=1; continue; }
  [ $(stat -c %Y $a) -ge $(( $(stat -c %Y $r) - 600 )) ] || { echo "verify-src: $b is older than its source record"; bad=1; }
  (cd $T && tail -n +3 $r | sha256sum -c --quiet --strict - >/dev/null 2>&1) || { echo "verify-src: $b sources differ from the tree"; bad=1; }
  fl=$L/.src/$b.flags; ex=$(awk -F'\t' -v b=$b '$1==b{print $2}' ${NDEBUG_EXEMPT:-$(dirname "$(readlink -f "$0")")/logs/integrator-staged/ndebug-exempt.tsv} 2>/dev/null)
  if [ ! -f $fl ]; then echo "verify-src: $b has no flags record"; bad=1
  elif ! grep -qE '(^| )-DNDEBUG( |$)' $fl && [ -z "$ex" ]; then echo "verify-src: $b was built without -DNDEBUG (flags: $(head -c 160 $fl))"; bad=1; fi
  [ $(tail -n +3 $r | wc -l) -gt 0 ] || { echo "verify-src: $b record lists no sources"; bad=1; }
done
[ $bad = 0 ] && echo "verify-src: $n archives built from $(basename $T)" || echo "verify-src: REFUSED"
exit $bad
