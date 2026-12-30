#!/usr/bin/env bash
# pdiff.sh [layer]: unified diff of every file in patches/ (or the given layer) against upstream nextgen.
M=${SWG_PORT_ROOT}; NS=${SWG_NEXTGEN_SRC}; L=${1:-patches}
( cd $M/$L && find . -type f | sort ) | while read -r f; do diff -u "$NS/${f#./}" "$M/$L/${f#./}" --label "a/${f#./}" --label "b/${f#./}"; done
