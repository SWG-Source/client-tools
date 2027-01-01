#!/usr/bin/env bash
# mkpatch.sh <layer: patches|proposed> <path relative to src/>: copy the upstream file into the layer for a minimal edit.
set -euo pipefail
M=${SWG_PORT_ROOT}; NS=${SWG_NEXTGEN_SRC}
d=$M/$1/$(dirname "$2"); mkdir -p "$d"; [ -e "$M/$1/$2" ] || { cp "$NS/$2" "$d/"; chmod u+w "$M/$1/$2"; }; echo "$M/$1/$2"
