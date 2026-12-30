#!/usr/bin/env bash
# Compile one library like master/build.sh, but into app/build (the win32 worker's
# output) and with the Win32 emulation include dir: libbuild.sh <lib> <grp>
# Objects: app/build/obj/<grp>/<lib>/, archive app/build/lib/<lib>.a, logs app/build/log/<grp>/<lib>/.
set -uo pipefail
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source ${SWG_PORT_ROOT}/flags.sh
lib=$1; grp=${2:-shared}
B=$M/app/build
obj=$B/obj/$grp/$lib; log=$B/log/$grp/$lib; rm -rf $obj $log $B/lib/$lib.a; mkdir -p $obj $log $B/lib
# Win32 emulation headers (<windows.h> etc.) ahead of everything except STLport.
WIN32INC="-I$R/wasm/win32/include"
INC="$WIN32INC $(lib_inc $lib $grp) $INC ${EXTRAINC:-}"
CXXFLAGS="$CXXFLAGS -O2 ${EXTRA:-}"
export CXXFLAGS INC obj log R
lib_files $lib $grp | xargs -r -P ${JOBS:-6} -I{} sh -c 'f="{}"; n=$(echo "${f#$R/}" | sed "s|/|__|g; s|\.cpp$||"); em++ $CXXFLAGS $INC -c "$f" -o "$obj/$n.o" 2>"$log/$n.err" || echo "$f" >> "$log/FAILED"'
n=$(ls $obj/*.o 2>/dev/null | wc -l)
if [ -s $log/FAILED ]; then echo "$lib FAILED $(wc -l < $log/FAILED) of $((n + $(wc -l < $log/FAILED)))"; exit 1; fi
[ $n -eq 0 ] && { echo "$lib no sources (header-only)"; exit 0; }
emar rcs $B/lib/$lib.a $obj/*.o && echo "$lib.a objects=$n"
