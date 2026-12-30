#!/usr/bin/env bash
# Build bundled third-party C libraries from nextgen's own sources: build3rd.sh zlib|pcre|libxml2|udplibrary|winsock
# zlib: external/3rd/library/zlib-1.2.3, the file list of its zlib.vcxproj (Release: NDEBUG, _LIB).
set -euo pipefail
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source ${SWG_PORT_ROOT}/flags.sh
[ -e $R/.proposed ] && SWG_BLD=$SWG_BLD-proposed   # integrator 22 Dec: a proposed tree builds into build64-proposed, as build.sh does
case $1 in
zlib)
  d=$R/external/3rd/library/zlib-1.2.3; out=$SWG_BLD/obj/3rd/zlib; rm -rf $out; mkdir -p $out $SWG_BLD/lib
  files=$(grep -o 'ClCompile Include="[^"]*"' $d/zlib.vcxproj | sed 's/.*="//;s/"//')
  for f in $files; do emcc $CFLAGS -O2 -DNDEBUG -D_LIB -I$d -c $d/$f -o $out/${f%.c}.o; done
  emar rcs $SWG_BLD/lib/zlib.a $out/*.o; SWG_RECORD_FLAGS="$CFLAGS -O2 -DNDEBUG -D_LIB" bash $M/record-src.sh zlib.a $(for f in $files; do echo $d/$f; done); echo "zlib.a objects=$(ls $out/*.o | wc -l)";;
pcre)
  # PCRE 4.1 (third_party/pcre-4.1, tarball sha256 9ac01a6c...). Configuration as the native x64 build, which
  # links compile/deps/parsers-v120/x64/Release/pcre.lib from tools/build-client-deps/build-parsers.py (sha in the
  # reference support.sha): cl /DPCRE_STATIC /DSUPPORT_UTF8 /DHAVE_CONFIG_H /DPOSIX_MALLOC_THRESHOLD=10 /O2 /DNDEBUG.
  # So UTF-8 support is ON (the old 32-bit prebuilt pcre/4.1/win32/lib/libpcre.a had it off; x64 does not use it).
  # PCRE_STATIC only picks dllimport under _WIN32 and HAVE_CONFIG_H is unused (internal.h includes config.h).
  # Objects pcre/study/get/maketables/pcreposix, defaults LINK_SIZE 2, MATCH_LIMIT 10000000
  # (immediate 0x989680 in the native pcre.o), POSIX_MALLOC_THRESHOLD 10 (native pcre_config returns 2/10/0x989680, regexec compares nmatch with 10), NEWLINE '\n'.
  d=$M/third_party/pcre-4.1; g=$SWG_BLD/gen/pcre; out=$SWG_BLD/obj/3rd/pcre; rm -rf $g $out; mkdir -p $g $out $SWG_BLD/lib
  sed 's/^#define HAVE_STRERROR 0/#define HAVE_STRERROR 1/; s/^#define HAVE_MEMMOVE  0/#define HAVE_MEMMOVE  1/' $d/config.in > $g/config.h
  sed 's/@PCRE_MAJOR@/4/; s/@PCRE_MINOR@/1/; s/@PCRE_DATE@/12-Mar-2003/' $d/pcre.in > $g/pcre.h
  # chartables.c from dftables (C locale), run under node like the native build ran it on its build host.
  emcc -O1 -sNODERAWFS=1 -I$g -I$d $d/dftables.c -o $g/dftables.js && node $g/dftables.js > $g/chartables.c
  for f in pcre study get maketables pcreposix; do emcc $CFLAGS -O2 -DNDEBUG -DSUPPORT_UTF8 -DPOSIX_MALLOC_THRESHOLD=10 -I$g -I$d -c $d/$f.c -o $out/$f.o; done
  emar rcs $SWG_BLD/lib/pcre.a $out/*.o; SWG_RECORD_FLAGS="$CFLAGS -O2 -DNDEBUG -DSUPPORT_UTF8 -DPOSIX_MALLOC_THRESHOLD=10" bash $M/record-src.sh pcre.a $d/{pcre,study,get,maketables,pcreposix,dftables}.c $d/config.in $d/pcre.in; echo "pcre.a objects=$(ls $out/*.o | wc -l)";;
libxml2)
  # libxml2 2.6.7 (third_party/libxml2-2.6.7, tarball sha256 785dec9e...). Built like the native RELEASE library
  # libxml2-win32-release.lib (release line of libxml2-2.6.7.win32/libxml-configure-win32.bat: ftp=no http=no
  # html=yes c14n=no docb=no iconv=no xml_debug=no mem_debug=no sax1=yes legacy=no; zlib off; threads on).
  # Checked against the release .lib objects: globals.obj initializes xmlMalloc/xmlMallocAtomic=malloc,
  # xmlRealloc=realloc, xmlFree=free, xmlMemStrdup=xmlStrdup (no DEBUG_MEMORY); debugXML.obj defines nothing and
  # xpath.obj lacks xmlXPathDebugDumpObject/CompExpr (no LIBXML_DEBUG_ENABLED). ISO8859X off (Windows configure.js
  # has no such option).
  # Headers: clients compile against nextgen's libxml2-2.6.7.win32/include, whose xmlversion.h comes from the .bat's
  # debug configuration. The library's own generated xmlversion.h must equal it except exactly those two switches
  # (LIBXML_DEBUG_ENABLED, DEBUG_MEMORY_LOCATION), which is checked below.
  d=$M/third_party/libxml2-2.6.7; g=$SWG_BLD/gen/libxml2; rm -rf $g; mkdir -p $g $SWG_BLD/lib
  ( cd $g && emconfigure $d/configure --host=i686-pc-linux-gnu --disable-shared --enable-static \
      --without-ftp --without-http --with-html --without-c14n --without-docbook --without-iconv --without-iso8859x \
      --without-debug --without-mem-debug --with-sax1 --without-legacy --with-threads --without-zlib \
      --without-python --without-readline --without-history CFLAGS="-O2 -DNDEBUG $WASMFLAGS" > configure.log 2>&1 )
  N=$R/external/3rd/library/libxml2-2.6.7.win32/include/libxml/xmlversion.h
  diff $g/include/libxml/xmlversion.h $N > $g/xmlversion.diff || true
  sed -e '/^#if 1$/{N;/#define LIBXML_DEBUG_ENABLED/s/^#if 1/#if 0/;/#define DEBUG_MEMORY_LOCATION/s/^#if 1/#if 0/}' $N \
    | diff -q $g/include/libxml/xmlversion.h - > /dev/null \
    || { echo "xmlversion.h differs from native beyond LIBXML_DEBUG_ENABLED/DEBUG_MEMORY_LOCATION"; exit 1; }
  # libxml2 2.6.7 casts int xmlNop(void) to a three-argument read callback.
  # WebAssembly checks this indirect call, so xmlParseMemory traps on the first read.
  # Generate a correctly typed copy in the build directory. Leave the pinned source intact.
  sed -e 's/^xmlNop(void) {/xmlNop(void *ctx ATTRIBUTE_UNUSED, char *buf ATTRIBUTE_UNUSED, int len ATTRIBUTE_UNUSED) {/' \
      -e 's/(xmlInputReadCallback) xmlNop;/xmlNop;/' "$d/xmlIO.c" > "$g/xmlIO.c"
  grep -q '^xmlNop(void \*ctx ' "$g/xmlIO.c" && grep -q 'readcallback = xmlNop;' "$g/xmlIO.c" \
    || { echo "libxml2: unexpected xmlNop declaration or callback" >&2; exit 1; }
  ( cd $g && emmake make -j"${JOBS:-8}" libxml2.la > make.log 2>&1 )
  cp $g/.libs/libxml2.a $SWG_BLD/lib/libxml2.a
  SWG_RECORD_FLAGS="configure CFLAGS=-O2 -DNDEBUG $WASMFLAGS --without-debug" bash $M/record-src.sh libxml2.a $N $d/configure $d/*.c "$g/xmlIO.c"   # all top-level C units of the source dir (configure picks the set)
  echo "libxml2.a objects=$(emar t $SWG_BLD/lib/libxml2.a | wc -l) (release config; xmlversion.h = native except the 2 debug switches)";;
udplibrary)
  # SOE udplibrary (nextgen external/3rd/library/udplibrary, unchanged): the file list and Release defines of its
  # udplibrary.vcxproj (WIN32, NDEBUG, _LIB; WIN32 selects its Winsock branch). Winsock comes from the platform
  # winsock.h (master/wasm/include) and wasmWinsock.a; windows.h (GetTickCount, Sleep) from the win32 layer.
  d=$R/external/3rd/library/udplibrary; out=$SWG_BLD/obj/3rd/udplibrary; rm -rf $out; mkdir -p $out $SWG_BLD/lib
  em++ -std=gnu++14 $WASMFLAGS -fms-extensions -Wno-everything $STLP -O2 -DWIN32 -DNDEBUG -D_LIB \
    -I$R/wasm/include -I$R/wasm/win32/include -I$R/engine/shared/library/sharedFoundation/include/public -I$d \
    -c $d/UdpLibrary.cpp -o $out/UdpLibrary.o
  rm -f $SWG_BLD/lib/.udplibrary.a.tmp && emar rcs $SWG_BLD/lib/.udplibrary.a.tmp $out/*.o && mv -f $SWG_BLD/lib/.udplibrary.a.tmp $SWG_BLD/lib/udplibrary.a
  SWG_RECORD_FLAGS="-std=gnu++14 $WASMFLAGS -O2 -DWIN32 -DNDEBUG -D_LIB" bash $M/record-src.sh udplibrary.a $d/UdpLibrary.cpp $d/UdpLibrary.hpp
  echo "udplibrary.a objects=$(ls $out/*.o | wc -l)";;
winsock)
  # Platform Winsock subset (platform/wasm/winsock): WasmWinsock.cpp -> wasmWinsock.a. Link the JS side with
  # --js-library $R/wasm/winsock/library_swg_winsock.js.
  out=$SWG_BLD/obj/wasm/winsock; rm -rf $out; mkdir -p $out $SWG_BLD/lib
  em++ -std=gnu++14 $WASMFLAGS -fms-extensions -Wall -Wextra -Wno-unused-parameter $STLP -O2 -DNDEBUG \
    -I$R/wasm/include -I$R/wasm/win32/include -I$R/engine/shared/library/sharedFoundation/include/public \
    -c $R/wasm/winsock/WasmWinsock.cpp -o $out/WasmWinsock.o
  rm -f $SWG_BLD/lib/.wasmWinsock.a.tmp && emar rcs $SWG_BLD/lib/.wasmWinsock.a.tmp $out/*.o && mv -f $SWG_BLD/lib/.wasmWinsock.a.tmp $SWG_BLD/lib/wasmWinsock.a
  SWG_RECORD_FLAGS="-std=gnu++14 $WASMFLAGS -O2 -DNDEBUG" bash $M/record-src.sh wasmWinsock.a $R/wasm/winsock/WasmWinsock.cpp
  echo "wasmWinsock.a objects=$(ls $out/*.o | wc -l)";;
*) echo "unknown: $1"; exit 2;;
esac
