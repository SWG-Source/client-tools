#!/usr/bin/env bash
# inflate_fast_test.sh: the tree's inffast.c against stock zlib 1.2.3 (native).
# Same return code, bytes consumed, bytes produced, adler and output bytes for intact, bit-damaged and cut-off streams,
# decoded in one go and in random pieces. Every input and output piece is its own exact-size heap block.
#   wasm64 node: 3 seeds, results compared (the code the browser runs)
#   native x64:  3 seeds, results compared, both decoders under ASan+UBSan (no access outside the buffers)
#   red:         the same decoder with its hand-back limit removed must fail, or the test proves nothing
# UBSan's alignment check is off: stock zlib reads unaligned words too.
set -u
export SWG_WASM64=1
M=${SWG_PORT_ROOT}
T=$(readlink -f ${SWG_SRC_TREE:-$M/src}); R=external/3rd/library/zlib-1.2.3
NEW=${INFFAST:-$T/$R/inffast.c}; Z=${ZLIB_STOCK:-}
[ -f "$Z/inffast.c" ] || { echo "inflate_fast_test: stopped: it compares with the unchanged zlib 1.2.3, which is not in this repository. Get https://www.zlib.net/fossils/zlib-1.2.3.tar.gz, unpack it and set ZLIB_STOCK to the folder zlib-1.2.3." >&2; exit 2; }
SRC=$(dirname "$(readlink -f "$0")")/inflate_fast_test.c
n=inflate_fast_test; OUT=${OUT:-$M/logs/wasm64-tests}; mkdir -p $OUT; LOG=$OUT/$n.out; ROUNDS=${ROUNDS:-12000}
O=$(mktemp -d "${TMPDIR:-/tmp}/$n.XXXX"); trap 'rm -rf "$O"' EXIT
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1; source $M/flags.sh
REN=""; for s in inflate inflateInit_ inflateInit2_ inflateEnd inflateReset inflatePrime inflateSetDictionary inflateSync inflateSyncPoint inflateCopy inflateGetHeader inflate_fast; do REN="$REN -D$s=o_$s"; done
SAN="-std=gnu99 -w -O1 -g -fsanitize=address,undefined -fno-sanitize=alignment -fno-sanitize-recover=all"
build() { # <dir> <new inffast.c> <compiler...>
  local d=$1 f=$2 s; shift 2; mkdir -p $d
  for s in adler32 crc32 inflate inftrees zutil deflate trees compress; do "$@" -I$Z -c $Z/$s.c -o $d/$s.o || return 1; done
  "$@" -DSWG_WIDE_INFLATE -I$Z -c $f -o $d/new.o && "$@" $REN -I$Z -c $Z/inffast.c -o $d/oldfast.o && "$@" $REN -I$Z -c $Z/inflate.c -o $d/old.o
}
WL="-sNODERAWFS=1 -sALLOW_MEMORY_GROWTH=1 -sENVIRONMENT=node -sEXIT_RUNTIME=1"
( grep -q SWG_WIDE_INFLATE $NEW || { echo "the tree has no fast loop"; exit 3; }
  sed '/if (len > (unsigned long)(wi - strm->next_in))/d' $NEW > $O/red.c; ! cmp -s $NEW $O/red.c || { echo "red mutation did not apply"; exit 3; }
  build $O/a $NEW gcc $SAN && build $O/r $O/red.c gcc $SAN && build $O/w $NEW emcc $CFLAGS -O2 || exit 3
  for s in 1 77 4242; do
    gcc $SAN -DSEED=$s -DROUNDS=$ROUNDS -I$Z $SRC $O/a/*.o -o $O/a$s && emcc $CFLAGS -O2 -DSEED=$s -DROUNDS=$ROUNDS -I$Z $SRC $O/w/*.o $WL -o $O/w$s.js || exit 3; done
  gcc $SAN -DROUNDS=$ROUNDS -I$Z $SRC $O/r/*.o -o $O/red || exit 3
) > $OUT/$n.build.log 2>&1 || { echo "$n: BUILD FAIL" | tee $LOG; tail -5 $OUT/$n.build.log; exit 2; }
c=0; f=0
ok() { c=$((c+1)); if [ $1 = 0 ]; then echo "ok   $2"; else f=$((f+1)); echo "FAIL $2"; fi; }
run() { local l=$1 o rc; shift; o=$(timeout 900 "$@" 2>&1); rc=$?; echo "$o" | grep -q 'different 0 ' || rc=1
  echo "$o" | grep -q 'AddressSanitizer\|runtime error\|RuntimeError' && rc=1; ok $rc "$l: $(echo "$o" | grep -m1 'SUMMARY\|different')"; }
{ echo "# tree=$(basename $T) inffast=$(sha256sum < $NEW | cut -c1-16) stock=$(sha256sum < $Z/inffast.c | cut -c1-16)"
  for s in 1 77 4242; do run "wasm64 seed $s" node $O/w$s.js; run "native ASan+UBSan seed $s" $O/a$s; done
  timeout 900 $O/red > $O/red.log 2>&1; [ $? != 0 ] && grep -q AddressSanitizer $O/red.log; ok $? "red: hand-back limit removed is caught by ASan"
  echo "$n: $c checks, $f failures"; } > $LOG
cat $LOG; [ $f = 0 ]
