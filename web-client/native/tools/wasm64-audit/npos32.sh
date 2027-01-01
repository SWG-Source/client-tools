#!/usr/bin/env bash
# npos32.sh <tree> <outdir>: run npos32.py (libclang) over every library TU of <tree>, wasm64 flags (same list as printf-long64.sh).
set -uo pipefail
T=$(readlink -f $1); O=$2; mkdir -p $O
export SWG_WASM64=1 SWG_SRC_TREE=$T
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source ${SWG_PORT_ROOT}/flags.sh
A=$M/tools/wasm64-audit
RD=$(ls -d $EMSDK/upstream/lib/clang/*/ | head -1)   # emsdk clang builtins (wasm_simd128.h)
TGT="-resource-dir ${RD%/} --target=wasm64-unknown-emscripten --sysroot=$EMSDK/upstream/emscripten/cache/sysroot -D__EMSCRIPTEN_SHARED_MEMORY__=1 -Xclang -iwithsysroot/include/fakesdl -Xclang -iwithsysroot/include/compat -fsyntax-only -Wno-everything"
CF=$(for a in $CXXFLAGS -DSWG_MINIAUDIO; do case $a in -s[A-Z]*) ;; -msse) printf "%s\n" -D__SSE__=1;; -msse2) printf "%s\n" -D__SSE2__=1;; *) printf '%s\n' "$a";; esac; done | tr '\n' '\t')
LIBS=$(sed -n 's/^LIBS_ALL="\(.*\)"$/\1/p' $A/scan.sh)
: > $O/compile.list
for lg in ${PL_LIBS:-$LIBS}; do
  l=${lg%%:*}; g=${lg#*:}; LI=$(printf '%s\t' $(lib_inc $l $g) $INC $TGT)
  lib_files $l $g | while read -r f; do printf '%s\t%s%s\n' "$f" "$CF" "${LI%$'\t'}" >> $O/compile.list; done
done
sed -i 's/\t\t*/\t/g; s/\t$//' $O/compile.list
JOBS=${JOBS:-8} python3 $A/npos32.py $O/compile.list $T $O/hits.txt
