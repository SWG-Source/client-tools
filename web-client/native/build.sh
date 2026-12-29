#!/usr/bin/env bash
# Compile one library to a wasm32 static archive: build.sh <lib> [shared|client]
# Objects: build/obj/<grp>/<lib>/, archive: build/lib/<lib>.a. Same files and flags as check.sh, plus -O2 -c.
# Fails (no archive written) if any file fails; per-file stderr in build/log/<grp>/<lib>/.
set -uo pipefail
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source ${SWG_PORT_ROOT}/flags.sh
lib=$1; grp=${2:-shared}
[ -e $R/.proposed ] && B=$SWG_BLD-proposed || B=$SWG_BLD   # SWG_BLD: build (wasm32) or build64 (SWG_WASM64=1)
obj=$B/obj/$grp/$lib; log=$B/log/$grp/$lib; rm -rf $obj $log; mkdir -p $obj $log $B/lib
INC="$(lib_inc $lib $grp) $INC"
CXXFLAGS="$CXXFLAGS -O2 -DNDEBUG ${EXTRA:-}"   # NDEBUG: every native Release project defines it (shipping builds only; tests keep assert)
export CXXFLAGS INC obj log R
lib_files $lib $grp | xargs -r -P "${JOBS:-8}" -I{} sh -c 'f="{}"; n=$(echo "${f#$R/}" | sed "s|/|__|g; s|\.cpp$||"); em++ $CXXFLAGS $INC -c "$f" -o "$obj/$n.o" 2>"$log/$n.err" || echo "$f" >> "$log/FAILED"'
n=$(ls $obj/*.o 2>/dev/null | wc -l)
if [ -s $log/FAILED ]; then echo "$lib FAILED $(wc -l < $log/FAILED) of $((n + $(wc -l < $log/FAILED)))"; exit 1; fi
[ $n -eq 0 ] && { echo "$lib no sources (header-only)"; exit 0; }
rm -f $B/lib/.$lib.a.tmp && emar rcs $B/lib/.$lib.a.tmp $obj/*.o && mv -f $B/lib/.$lib.a.tmp $B/lib/$lib.a && SWG_RECORD_FLAGS="$CXXFLAGS" bash $M/record-src.sh $lib.a $(lib_files $lib $grp) && echo "$lib.a objects=$n"   # record-src: integrator 22 Dec
