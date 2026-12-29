#!/usr/bin/env bash
# Builds the graphics set that app/build-app.sh links (TERRAIN_SET=<OUTDIR>): clientGraphics.a, clientTerrain.a, sharedTerrain.a,
# clientTextureRenderer.a, clientParticle.a, visibility/libswgvisibility.a and, unless SWG_SET_RENDERER=0, the renderer
# (screen1/libswg_webgl.a, shader1/libswg_shader.a; graphics/webgl/build.sh, SWG_JSPI as there).
# Usage: SWG_WASM64=1 SWG_SRC_TREE=<frozen tree> build-graphics-set.sh OUTDIR [extra compiler flags for the five libraries...]
# JOBS: files compiled at the same time (default 8). OUTDIR/MANIFEST.sha256 is written last: a set without it is not complete.
set -euo pipefail
[ "${SWG_WASM64:-}" = 1 ] || { echo "graphics set: refused: wasm64 only, set SWG_WASM64=1" >&2; exit 2; }
[ $# -ge 1 ] || { echo "usage: build-graphics-set.sh OUTDIR [extra compiler flags...]" >&2; exit 2; }
[ -f "${SWG_SRC_TREE:-}/FLAGS.sh" ] || { echo "graphics set: stopped: set SWG_SRC_TREE to a frozen tree made by freeze64.sh (it has FLAGS.sh)" >&2; exit 1; }
here=$(cd "$(dirname "$0")" && pwd); OUT=$(realpath -m "$1"); shift
SWG_SRC_TREE=$(realpath "$SWG_SRC_TREE"); export SWG_SRC_TREE
LIBS="clientGraphics clientTerrain sharedTerrain clientTextureRenderer clientParticle"
group() { [ "$1" = sharedTerrain ] && echo shared || echo client; }
# Withheld sources (HELD.md): stop before compiling and name them. Without this a missing file would just not be in its archive.
if [ -f "$here/HELD.md" ]; then
  held=$(sed -n 's/^| `source\/\(engine\/[a-z]*\/library\/\([A-Za-z0-9_]*\)\/src\/[^`]*\.cpp\)` | .*/\2 \1/p' "$here/HELD.md" |
    while read -r l p; do case " $LIBS " in *" $l "*) [ -e "$SWG_SRC_TREE/$p" ] || echo "  $p";; esac; done | sort -u)
  [ -z "$held" ] || { printf 'graphics set: stopped: source files withheld from this repository (HELD.md) are needed:\n%s\n' "$held" >&2; exit 1; }
fi
set +u; source "${EMSDK:-$HOME/emsdk}/emsdk_env.sh" >/dev/null 2>&1; source "$SWG_SRC_TREE/FLAGS.sh"; set -u
set +o pipefail   # lib_files lists folders a library may not have; the count of files and objects below finds what is missing
# One difference from the other libraries, as in the released client: assertions stay as the headers set them (no -DNDEBUG).
# flags.sh's two safety settings for old code (-fno-strict-aliasing, -ffp-contract=off) hold here too; SWG_GRAPHICS_SAFE=0 is the
# old way, with the compiler's defaults.
if [ "${SWG_GRAPHICS_SAFE:-1}" = 1 ]; then plain=""; else plain="-fstrict-aliasing -ffp-contract=on"; fi
export CXXFLAGS="$CXXFLAGS $plain $* -O2" EMCC_CORES=1 OUT
rm -f "$OUT/MANIFEST.sha256"
for l in $LIBS; do
  g=$(group $l); d=$(lib_dir $l $g); o=$OUT/obj/$l; rm -rf "${o:?}"; mkdir -p "$o"
  # Graphics.cpp is the Windows file, included by the one in src/linux; its own headers are next to it.
  export o LIBINC="$(lib_inc $l $g) $INC" WIN=$d/src/win32
  lib_files $l $g | xargs -r -P "${JOBS:-8}" -I{} bash -c 'f={}; n=$(basename $f .cpp); q=""; [ $n = Graphics ] && q="-iquote $WIN"
    em++ $CXXFLAGS $q $LIBINC -c $f -o $o/$n.o 2> $o/$n.err || echo "$f: $(grep -m1 error: $o/$n.err)" >> $o/FAILED'
  [ ! -s "$o/FAILED" ] || { echo "graphics set: $l: did not compile:" >&2; cat "$o/FAILED" >&2; exit 1; }
  want=$(lib_files $l $g | wc -l); have=$(ls "$o"/*.o | wc -l)
  [ "$want" = "$have" ] || { echo "graphics set: $l: $want files but $have objects (two files with one name?)" >&2; exit 1; }
  rm -f "$OUT/$l.a"; (cd "$o" && LC_ALL=C && emar rcsD "$OUT/$l.a" *.o); echo "$l.a objects=$have"
done
bash "$here/build-visibility.sh" "$OUT/visibility/libswgvisibility.a" >/dev/null
if [ "${SWG_SET_RENDERER:-1}" = 1 ]; then
  bash "$here/graphics/webgl/build.sh" "$here/graphics/webgl" "$OUT/obj/renderer"
  mkdir -p "$OUT/screen1" "$OUT/shader1"
  cp "$OUT/obj/renderer/screen2/libswg_webgl.a" "$OUT/screen1/"; cp "$OUT/obj/renderer/shader1/libswg_shader.a" "$OUT/shader1/"
fi
(cd "$OUT" && find . -name '*.a' ! -path './obj/*' -printf '%P\n' | LC_ALL=C sort | xargs sha256sum > MANIFEST.sha256)
echo "graphics set -> $OUT"
