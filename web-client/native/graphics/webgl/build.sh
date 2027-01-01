#!/bin/bash
# Build the Classic WebGL and shader archives for wasm64 from the public sources.
# Usage: build.sh SRCDIR OUTDIR [extra -D flags for WebGL.cpp and SwgProgram.cpp...]
# Use the same SWG_SRC_TREE from freeze64.sh as the rest of the client.
set -eo pipefail
umask 022
SRC=$(realpath "$1"); OUT=$(realpath -m "$2"); shift 2
[ -n "${SWG_SRC_TREE:-}" ] && [ -f "$SWG_SRC_TREE/FLAGS.sh" ] || {
  echo "graphics/webgl: stopped: set SWG_SRC_TREE to a frozen tree made by freeze64.sh (it has FLAGS.sh)" >&2
  exit 1
}
export SWG_WASM64=1 LC_ALL=C EMCC_CORES=1 BINARYEN_CORES=1
# As in app/build-app.sh: SWG_JSPI (default 1; 0 = off) shows pictures straight from the game's thread. Use the same value for
# both scripts: a renderer built with it needs wasm/frame/FrameYield.cpp, which build-app.sh links only then.
if [ "${SWG_JSPI:-1}" = 1 ]; then set -- -DSWG_DIRECT_PRESENT "$@"; fi
# WebGL.cpp and SwgProgram.cpp own the shared-context calls. The translator and
# common client libraries are identical in both variants.
renderer_flags=()
case ${SWG_SHARED_GPU:-0} in
  0) ;;
  1)
    [[ ${SWG_JSPI:-1} = 1 ]] || { echo "shared GPU needs the JSPI frame bridge" >&2; exit 2; }
    renderer_flags=(-DSWG_SHARED_GPU=1 "-I$SWG_SRC_TREE/wasm/include") ;;
  *) echo "expected SWG_SHARED_GPU=0 or 1" >&2; exit 2 ;;
esac
mkdir -p "$OUT/objects" "$OUT/scratch" "$OUT/screen2" "$OUT/shader1"
export TMPDIR=$OUT/scratch
EMROOT=${EMSDK:-$HOME/emsdk}
source "$EMROOT/emsdk_env.sh" >/dev/null 2>&1
source "$SWG_SRC_TREE/FLAGS.sh"
test "$R" = "$SWG_SRC_TREE"
test "$SWG_W64FLAGS" = '-sMEMORY64=1'
G_INC="$(lib_inc clientGraphics client)"
C="$R/engine/client/library/clientGraphics"
cd "$SRC"
cc64(){ em++ $CXXFLAGS -O2 -ffunction-sections -fdata-sections -fno-strict-aliasing -ffp-contract=off -Idraw -Itranslator -I"$C/include/public" $G_INC $INC "$@"; }
printf '%s\n' "${renderer_flags[*]:+${renderer_flags[*]} }$*" > "$OUT/extra-flags"
# Classic uses the game's authored water and material passes.
cc64 -DSWG_CLASSIC_ONLY -DSWG_GL_GATE -DSWG_TRANSFER_PRESENT '-DSWG_CANVAS="#draw"' -DSWG_GL07_OPACITY "${renderer_flags[@]}" "$@" -c draw/WebGL.cpp -o "$OUT/objects/WebGL.o"
for unit in Pixel Vertex;do
 em++ $CXXFLAGS -DSWG_CLASSIC_ONLY -O2 -ffp-contract=off -c translator/$unit.cpp -o "$OUT/objects/$unit.o"
done
em++ $CXXFLAGS -Itranslator -Idraw -DSWG_CLASSIC_ONLY "${renderer_flags[@]}" "$@" -O2 -ffp-contract=off -c program/SwgProgram.cpp -o "$OUT/objects/SwgProgram.o"
rm -f "$OUT/screen2/libswg_webgl.a" "$OUT/shader1/libswg_shader.a"
emar rcs "$OUT/screen2/libswg_webgl.a" "$OUT/objects/WebGL.o"
emar rcs "$OUT/shader1/libswg_shader.a" "$OUT"/objects/{Pixel,Vertex,SwgProgram}.o
# Audit only these archive members, even when reusing an output folder.
objects=("$OUT"/objects/{WebGL,Pixel,Vertex,SwgProgram}.o)
for object in "${objects[@]}"; do
 "$EMROOT/upstream/bin/llvm-readobj" --file-headers "$object" | grep -q 'Arch: wasm64'
done
"$EMROOT/upstream/bin/llvm-nm" -g --defined-only "${objects[@]}" > "$OUT/provides"
gpu_abi=0
if grep -Eq '[[:space:]]T[[:space:]]+swg_shared_gpu_abi$' "$OUT/provides"; then gpu_abi=1; fi
[[ $gpu_abi = "${SWG_SHARED_GPU:-0}" ]] || { echo "WebGL shared GPU ABI mismatch" >&2; exit 2; }
(cd "$OUT"; sha256sum screen2/libswg_webgl.a shader1/libswg_shader.a | tee sha)
