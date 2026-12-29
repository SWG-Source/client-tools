#!/usr/bin/env bash
# Syntax-check one library under Emscripten: check.sh <lib> [<group: shared|client>] [histogram lines]
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source ${SWG_PORT_ROOT}/flags.sh
lib=$1; grp=${2:-shared}
L=logs; [ -e $R/.proposed ] && L=logs-proposed; [ "${SWG_WASM64:-0}" = 1 ] && L=$L-wasm64
out=$M/$L/$lib; rm -rf $out; mkdir -p $out/files
INC="$(lib_inc $lib $grp) $INC"
CXXFLAGS="$CXXFLAGS ${EXTRA:-}"
export CXXFLAGS INC out
lib_files $lib $grp | xargs -r -P 8 -I{} sh -c 'f="{}"; b=$(basename "$f" .cpp); if em++ $CXXFLAGS -fsyntax-only $INC "$f" 2>"$out/files/$b.err"; then echo "$f" >> "$out/ok.txt"; else echo "$f" >> "$out/failed.txt"; fi'
cat $out/files/*.err > $out/err.txt 2>/dev/null
ok=$(cat $out/ok.txt 2>/dev/null | wc -l); fail=$(cat $out/failed.txt 2>/dev/null | wc -l)
echo "$lib ok=$ok fail=$fail"
grep -o "error: .*" $out/err.txt | sort | uniq -c | sort -rn | head -${3:-15}
