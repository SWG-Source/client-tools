#!/usr/bin/env bash
# Build STLport 4.5.3 (ported copy) into lib/libstlport.a for Emscripten.
# Object list = RELEASE_OBJECTS_static from src/common_macros.mak (static, release, no _STLP_DEBUG),
# the configuration the native client links (stlport_vc71_static.lib).
set -euo pipefail
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source ${SWG_PORT_ROOT}/flags.sh
S=$M/stlport; O=$S/obj; LIB=$SWG_STLPORT_LIB
# wasm64 (SWG_WASM64=1): separate objects and archive (obj64/, lib64/); WASMFLAGS already carries -sMEMORY64=1.
[ "${SWG_WASM64:-0}" = 1 ] && O=$S/obj64
mkdir -p $O $(dirname $LIB); rm -f $O/*.o $LIB
objs=$(sed -n '/^RELEASE_OBJECTS_static=/,/^$/p' $S/src/common_macros.mak | grep -o '[a-z_0-9]*\.\$(OBJEXT)' | sed 's/\.\$(OBJEXT)//')
export S O STLP WASMFLAGS
printf '%s\n' $objs | xargs -P "${JOBS:-8}" -I{} sh -c '
  if [ -f "$S/src/{}.cpp" ]; then f="$S/src/{}.cpp"; c="em++ -std=c++14"; else f="$S/src/{}.c"; c="emcc"; fi
  $c -O2 -DNDEBUG $WASMFLAGS -Wno-everything $STLP -I$S/src -c "$f" -o "$O/{}.o" 2> "$O/{}.err" || echo "FAIL {}"'
[ -z "$(ls $O/*.err 2>/dev/null | xargs grep -l "error:")" ] || { echo "not archived: compile errors"; exit 1; }
emar rcs $LIB $O/*.o
echo "$LIB: $(ls $O/*.o | wc -l) objects"
