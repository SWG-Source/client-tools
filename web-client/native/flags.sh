# Shared compiler flags for check.sh / build.sh (sourced).
# Frozen-tree pinning (wasm64): a tree made by freeze64.sh carries the flags.sh it was frozen with as FLAGS.sh (its
# sha is in FROZEN.sha256). With SWG_SRC_TREE=<that tree>, every script that sources master/flags.sh gets the pinned
# copy instead, so later edits here take effect only in the next freeze. SWG_FLAGS_FILE names the file in use.
if [ -n "${SWG_SRC_TREE:-}" ] && [ -f "$SWG_SRC_TREE/FLAGS.sh" ] && \
   [ "$(readlink -f "${BASH_SOURCE[0]}")" != "$(readlink -f "$SWG_SRC_TREE/FLAGS.sh")" ]; then
  source "$SWG_SRC_TREE/FLAGS.sh"; return 0 2>/dev/null || exit 0
fi
SWG_FLAGS_FILE=$(readlink -f "${BASH_SOURCE[0]}")
# (the published copy reads SWG_PORT_ROOT here; "set +u" lets the check below name it instead of a shell error)
case $- in *u*) _swg_u=1; set +u;; *) _swg_u=;; esac
M=${SWG_PORT_ROOT}; [ -n "$_swg_u" ] && set -u
[ -n "$M" ] || { echo "flags.sh: set SWG_PORT_ROOT to the port root (the native/ folder; see README.md)" >&2; return 1 2>/dev/null || exit 1; }
R=${SWG_SRC_TREE:-$M/src}
# linux: the macro the native gcc Linux build had; upstream uses it for the same branches as LINUX.
DEFS="-DLINUX=1 -Dlinux=1 -DPLATFORM_LINUX=1 -DPLATFORM_WASM=1"
# Release allocator: no per-allocation owner capture (diagnostic-only with DO_TRACK 0; see NOTES.md).
DEFS="$DEFS -DSWG_WASM_NO_OWNER_CAPTURE=1"
# STLport 4.5.3 (master/stlport, ported) first on the include path, exactly like the native build's
# includePaths.rsp. C headers come from the Emscripten sysroot; <new>/<exception>/<typeinfo> from libc++.
EMSYSROOT=${EMSDK:-$HOME/emsdk}/upstream/emscripten/cache/sysroot
# win32/include goes first: its wchar.h/wctype.h shims (16-bit wide CRT, win32 worker) must win over STLport's
# wchar.h/wctype.h (which they reach with #include_next). No other name exists in both directories, so
# STLport's C++ headers still win. See NOTES.md "Native wchar_t".
# A frozen tree carries the STLport headers it was frozen with (<tree>/stlport-include, in FROZEN.sha256).
SWG_STLP_INC=$M/stlport/stlport; [ -d "$R/stlport-include" ] && SWG_STLP_INC=$R/stlport-include
STLP="-I$R/wasm/win32/include -I$SWG_STLP_INC -D_STLP_EMSCRIPTEN_SYSROOT=$EMSYSROOT"
# C++14: closest to the native VS2013 (v120) language level; keeps throw() specs and std::unexpected.
# -fdelayed-template-parsing: MSVC (the native compiler) has no two-phase name lookup; template bodies
# are resolved at the end of the TU, as MSVC does. Without it, qualified calls such as Archive::put in
# AutoDeltaMap.h miss overloads declared later in the TU (DynamicVariableList.cpp: 6 errors -> 0).
# -fms-extensions: the native compiler's language extensions (__declspec etc.). -fms-compatibility was tried
# and rejected: it injects MSVC's global ::type_info and drops __GNUC__/__EXCEPTIONS (see NOTES.md).
# gnu++14 rather than c++14: MSVC does not run in strict-ANSI mode.
# -fwasm-exceptions: the native vcxprojs keep MSVC's default /EHsc (exceptions on). Same flag at link.
# -msimd128: SSE intrinsics (xmmintrin/emmintrin) map to wasm SIMD; used by sharedMath SseMath (x64 branch).
#   Global: every TU then may use SIMD; all current browsers support wasm SIMD. See NOTES.md.
# Native wchar_t (/Zc:wchar_t-): 16-bit, a typedef of unsigned short, for C and C++. See SwgWasmWchar.h.
WCHARFLAGS="-fshort-wchar -Xclang -fno-wchar -include $R/wasm/include/SwgWasmWchar.h -include $R/wasm/win32/include/win32api/WasmCrtNames.h"
# wasm64 (Memory64, LP64) variant: SWG_WASM64=1 adds -sMEMORY64=1 to every compile and link and moves outputs to a
# separate build root (build64/, stlport/lib64) so the wasm32 build (build/, build/sets, build/current) is untouched.
# Default (unset/0) is the unchanged wasm32 build. See NOTES.md "wasm64".
if [ "${SWG_WASM64:-0}" = 1 ]; then SWG_W64FLAGS="-sMEMORY64=1"; SWG_BLD=$M/build64; SWG_STLPORT_LIB=$M/stlport/lib64/libstlport.a
else SWG_W64FLAGS=""; SWG_BLD=$M/build; SWG_STLPORT_LIB=$M/stlport/lib/libstlport.a; fi
# wasm64: MSVC length modifiers (%I64u, %Iu, %I32d, %ws, %hs) in the narrow printf/scanf family: the final link wraps
# musl's cores with sharedFoundation WasmCrtFormat.cpp (link it with sharedFoundation.a). Empty on wasm32.
# App link flags every client link needs (P2 audio: the AudioWorklet runtime and the GameAudio WebAudio entry).
SWG_APP_LINK="-sAUDIO_WORKLET=1 -sWASM_WORKERS=1 -Wl,--undefined=swg_gameaudio_webaudio"
# P12: the user-files layer under OsFile (folder rows): every link that takes sharedFile.a needs its JS library.
SWG_USERFS_LINK="--js-library $R/wasm/userfs/library_swg_userfs.js -sDEFAULT_LIBRARY_FUNCS_TO_INCLUDE=\$SWGUSERFS"
SWG_APP_LINK="$SWG_APP_LINK $SWG_USERFS_LINK"
[ "${SWG_WASM64:-0}" = 1 ] && SWG_CRT_WRAP="-Wl,--wrap=vfprintf -Wl,--wrap=vfiprintf -Wl,--wrap=__small_vfprintf -Wl,--wrap=vfscanf -Wl,--wrap=fopen -Wl,--wrap=freopen -Wl,--wrap=fflush -Wl,--wrap=remove -Wl,--wrap=rename -Wl,--wrap=open -Wl,--wrap=access -Wl,--wrap=unlink -Wl,--wrap=mkdir -Wl,--wrap=rmdir -Wl,--wrap=sbrk" || SWG_CRT_WRAP=""
# Release check (22 Dec): no lab paths in the binary. __FILE__ and debug info name files relative to the tree/master root.
# (Branch.cpp derives a branch name from __FILE__; nothing reads getBranchName.) libxml2 takes these through WASMFLAGS.
SWG_PREFIX_MAP="-ffile-prefix-map=$R/= -ffile-prefix-map=$M/="
# The old code reads numbers through pointers to other types; MSVC (the native compiler) allows that, clang only with
# -fno-strict-aliasing. -ffp-contract=off: never merge a product and a sum into one rounding (wasm has no such
# instruction today; this keeps it so). SWG_STRICT_ALIAS=1 goes back to clang's own rule for comparison.
SWG_SAFE_MATH="-ffp-contract=off"; [ "${SWG_STRICT_ALIAS:-0}" = 1 ] || SWG_SAFE_MATH="-fno-strict-aliasing $SWG_SAFE_MATH"
WASMFLAGS="-pthread -fwasm-exceptions -msimd128 -msse -msse2 ${SWG_W64FLAGS:+$SWG_W64FLAGS }$WCHARFLAGS $SWG_PREFIX_MAP $SWG_SAFE_MATH"
# SWG_LTO=1 (off by default; proposed/r5/COMPILER): small functions may be inlined across files at the link. C++ of the
# engine only; SWG_LTO_LIMIT bounds the size of what is copied (compiler default 100). Same results bit for bit in the node test.
SWG_LTOFLAGS=""; [ "${SWG_LTO:-0}" = 1 ] && SWG_LTOFLAGS="-flto=thin"
CXXFLAGS="-std=gnu++14 $WASMFLAGS $SWG_LTOFLAGS -fdelayed-template-parsing -fms-extensions -fno-operator-names -Wno-everything $STLP $DEFS"
CFLAGS="-std=gnu99 $WASMFLAGS -Wno-everything $DEFS"
# Link-time flags: pthreads. -sUSE_OFFSET_CONVERTER was requested but no longer exists in
# Emscripten 7.0.5 (emcc rejects it); emscripten_return_address now reads wasm offsets from
# the JS stack trace without it. See NOTES.md (cost per call).
LDFLAGS="-pthread -fwasm-exceptions -msimd128 -msse -msse2 ${SWG_W64FLAGS:+$SWG_W64FLAGS }$SWG_STLPORT_LIB"
# No -flto here on purpose: the C library stays the ordinary, tested one. Files built with LTO run their start-up code after the
# ordinary ones (proposed/r5/COMPILER/test/startorder.sh): check the start order before switching this on.
if [ -n "$SWG_LTOFLAGS" ]; then LDFLAGS="$LDFLAGS -Wl,--thinlto-jobs=4 -Wl,-u,__cxa_atexit -Wl,-u,__cxa_can_catch -Wl,-mllvm,-import-instr-limit=${SWG_LTO_LIMIT:-100}"; fi
INC=""; for l in $R/engine/shared/library/* $R/engine/client/library/*; do INC="$INC -I$l/include/public -I$l/include/private -I$l/src/shared"; done
# MSVC header shims (intrin.h), ahead of clang's MSVC-only versions.
INC="-I$R/wasm/include -I$R/wasm/win32/include $INC"
# external/ours include roots, as listed in nextgen build/win32/includePaths.rsp (crypto/include deliberately
# not global: it carries queue.h/misc.h/config.h that would shadow other headers; add per-library if needed).
E=$R/external/ours/library
INC="$INC -I$E/archive/include -I$E/fileInterface/include/public -I$E/localization/include -I$E/localizationArchive/include/public -I$E/unicode/include -I$E/unicodeArchive/include/public -I$E/singleton/include"
# Visibility: our own declarations and code (sdk-replacements/visibility) replace dPVS. The engine still writes the old namespace name;
# the define renames it, so the name is in no object. dPVS's own folder is dropped below and must never be on the include path.
INC="-DDPVS=SwgVis -I$R/sdk-replacements/visibility/include $INC"
# Per-library include directories from the native project (build/win32/<lib>.vcxproj, first
# AdditionalIncludeDirectories = Debug|Win32), resolved against src/. stlport453 is replaced by our
# port (already first); absolute Windows paths (C:\swg-src\...) are dropped.
# Library root by group: shared|client = engine/<grp>/library, ours = external/ours/library, game-shared|game-client = game/<x>/library.
lib_dir() { case $2 in ours) echo $R/external/ours/library/$1;; 3rd) echo $R/external/3rd/library/$1;; game-*) echo $R/game/${2#game-}/library/$1;; *) echo $R/engine/$2/library/$1;; esac; }
# Per-library preprocessor definitions from each native vcxproj (only where they matter beyond the global set).
lib_defs() { case $1 in
  ui) echo "-DWIN32=1 -D_WIN32=1";;
  lcdui_src) echo "-DWIN32=1 -D_MBCS=1 -D_MSC_VER=1800 -I$R/sdk-replacements/lcdui";;
  blat194) echo "-DWIN32=1 -DGENSOCK_STATIC_LINK=1";;
  libEverQuestTCG) echo "-DWIN32=1 -D_MBCS=1 -DENABLE_TCG=1";;
  vivoxSharedWrapper) echo "-I$R/sdk-replacements/vivox";;
  # SDK burn-down (21 Dec 2026): our own headers for the proprietary SDKs, ahead of the vcxproj SDK include dirs.
  clientUserInterface) echo "-I$R/sdk-replacements/vivox";;
  clientGame) echo "-I$R/sdk-replacements/trackIR -I$R/sdk-replacements/libMozilla";;   # libMozilla: Game.cpp DEBUG include
  swgClientUserInterface) echo "-I$R/sdk-replacements/libMozilla -I$R/sdk-replacements/lcdui";;
esac
# Classic keeps the camera, controller and animation hooks.
if [ "${SWG_WASM64:-0}" = 1 ]; then case $1 in
  clientGame) echo "-DSWG_NEXTGEN_GAMEFEEL_LINKED";;
  clientObject) echo "-DSWG_NEXTGEN_GAMEFEEL_LINKED";;
  clientSkeletalAnimation) echo "-DSWG_NEXTGEN_ANIM_LINKED -DSWG_NEXTGEN_GAMEFEEL_LINKED";;
esac; fi; }
# wasm64: NextGen units the native vcxproj compiles into a library (ClCompile ..\nextgen\...), so they link as natively.
lib_extra() { [ "${SWG_WASM64:-0}" = 1 ] || return 0; case $1 in
  clientObject) echo "$R/nextgen/GameFeelNextGen/CameraDynamics.cpp $R/nextgen/GameFeelNextGen/CosmeticHitStop.cpp $R/nextgen/GameFeelNextGen/TraumaCameraShake.cpp $R/nextgen/GameFeelNextGen/XInputHaptics.cpp";;
  clientSkeletalAnimation) echo "$R/nextgen/AnimationNextGen/SkeletonNextGenSolver.cpp";;
esac; }
lib_inc() { # lib grp
  lib_defs $1
  local b=$(lib_dir $1 $2)/build/win32
  local v=$(ls $b/*.vcxproj 2>/dev/null | head -1); [ -n "$v" ] || return 0
  python3 -I - "$v" "$b" <<'PY'
import sys, re, os
v, b = sys.argv[1], sys.argv[2]
m = re.search(r'<AdditionalIncludeDirectories>(.*?)</AdditionalIncludeDirectories>', open(v, errors='replace').read(), re.S)
out = []
for d in (m.group(1).split(';') if m else []):
    d = d.strip().replace('\\', '/')
    if not d or d.startswith('%(') or re.match(r'^[A-Za-z]:', d) or 'stlport' in d.lower() or '$(' in d: continue
    p = os.path.normpath(os.path.join(b, d))
    if re.search(r'/3rd/library/dpvs(/|$)', p, re.I): continue
    # SDK burn-down: drop vcxproj include dirs of SDKs that sdk-replacements/ now covers (vivox, lcdui, trackIR,
    # libMozilla), so a header we did not write fails to compile instead of being read from the vendor tree.
    # Checked before the src/win32 -> src/linux rewrite, so lcdui_src's own win32 dir is dropped too.
    if re.search(r'/external/3rd/library/(vivox|lcdui|lcdui_src/src/win32|libMozilla|trackIR)(/|$)', p, re.I): continue
    # A vcxproj src/win32 include dir means this platform's directory (as the native Linux build used src/linux).
    if p.endswith('/src/win32'): p = p[:-len('win32')] + 'linux'
    if os.path.isdir(p): out.append('-I' + p)
print(' '.join(out))
PY
}
# Files of one library: src/shared (+ one subdir level) and src/linux, minus EXCLUDE list entries.
lib_files() { # lib grp
  local d=$(lib_dir $1 $2)/src
  { ls $d/shared/*.cpp $d/shared/*/*.cpp $d/linux/*.cpp 2>/dev/null; for x in $(lib_extra $1); do echo $x; done; } | while read -r f; do
    rel=${f#$R/}; grep -qxF "$rel" $M/EXCLUDE 2>/dev/null || echo "$f"; done
}
