#!/usr/bin/env bash
# Build + run the scalar-vs-SSE skinning parity test (node, no browser/GPU).
# Data: python3 -I extract.py <serverdata>/appearance/mesh/X.mgn <serverdata>/appearance/skeleton/Y.skt $OUT/skin_X.bin
# (used: abyssin_m_body_l0 + all_b, hum_m_body_l0 + all_b, at_at_l0 + at_at; serverdata = extracted client TREs).
set -e
# TREE selects the overlay. LIBS selects the client archive set. OUT contains skin_*.bin.
M=${SWG_PORT_ROOT:?Set SWG_PORT_ROOT to the native directory}
H=${SSE_WORK:-${TMPDIR:-/tmp}/ssetest-work}
TREE=${TREE:-${SWG_SRC_TREE:-$M/src}}
LIBS=${LIBS:-${LIBDIR:-$M/build/current64}}
T=${OUT:-$H/ssetest}
SRC=$(cd "$(dirname "$0")" && pwd)
source "${EMSDK:-$HOME/emsdk}/emsdk_env.sh" >/dev/null 2>&1
export SWG_WASM64=1 SWG_SRC_TREE=$TREE
source "$M/flags.sh"
inc="$(lib_inc clientSkeletalAnimation client)"
if [ -z "${EXTRA:-}" ] && [ -f "$H/extra.txt" ]; then EXTRA=$(cat "$H/extra.txt"); fi
em++ $CXXFLAGS -DNDEBUG ${EXTRA:-} $INC $inc -I$TREE/engine/client/library/clientSkeletalAnimation/src/shared -I$TREE/engine/client/library/clientSkeletalAnimation/src/shared/appearance \
  -c "$SRC/skin_parity_test.cpp" -o "$T/skin_parity_test.o"
# The test translation unit defines SoftwareBlend. Work on a writable copy of the published archive.
cp "$LIBS/clientSkeletalAnimation.a" "$T/csa.a"
chmod u+w "$T/csa.a"
emar t "$T/csa.a" | grep SoftwareBlendSkeletalShaderPrimitive | xargs -r emar d "$T/csa.a"
libs=("$T/csa.a")
for archive in "$LIBS"/*.a; do
  case ${archive##*/} in clientSkeletalAnimation.a|libstlport.a|clientAudio.a|libswgmovie.a) continue;; esac
  libs+=("$archive")
done
em++ $LDFLAGS -O2 "$T/skin_parity_test.o" -Wl,--start-group "${libs[@]}" -Wl,--end-group $SWG_CRT_WRAP $SWG_USERFS_LINK \
  -sERROR_ON_UNDEFINED_SYMBOLS=0 -sNODERAWFS=1 -sINITIAL_MEMORY=256MB -sALLOW_MEMORY_GROWTH=1 -sEXIT_RUNTIME=1 \
  -sENVIRONMENT=node,worker -o "$T/skin_parity_test.js" 2> "$T/link.log" || { tail -20 "$T/link.log"; exit 1; }
cd "$T"
rc=0
for b in skin*.bin; do echo "== $b"; node skin_parity_test.js "$b" || rc=1; done
exit "$rc"
