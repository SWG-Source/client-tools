#!/usr/bin/env bash
# run-userfs-reload64.sh: userfs_reload_test as wasm64 under node, two page loads over one IndexedDB file.
# writable-folder pieces (OsFile.cpp from OSFILE_SRC, library_swg_userfs.js from USERFS_JS) and a pre-js that
# attaches the folder like the page. LIBDIR as in run-wasm64.sh. Exit 0 = pass. Output: logs/wasm64-tests/userfs.
set -u
export SWG_WASM64=${SWG_WASM64:-1}
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source ${SWG_PORT_ROOT}/flags.sh
L=${LIBDIR:-$M/build/current64}; OUT=${OUT:-$M/logs/wasm64-tests/userfs_reload}; mkdir -p $OUT
T=$M/app/tests
SRC=${OSFILE_SRC:-$R/engine/shared/library/sharedFile/src/linux/OsFile.cpp}
JS=${USERFS_JS:-$R/wasm/userfs/library_swg_userfs.js}
LIBS="$L/sharedFoundation.a $L/sharedMemoryManager.a $L/sharedDebug.a $L/sharedSynchronization.a $L/sharedThread.a $L/sharedLog.a $L/sharedFile.a $L/fileInterface.a $L/sharedCompression.a $L/zlib.a $L/sharedFoundation.a"
export TMPDIR=$OUT
em++ $CXXFLAGS $INC -I$(dirname $SRC) -O2 -c $SRC -o $OUT/OsFile.o 2> $OUT/OsFile.build.log || { cat $OUT/OsFile.build.log; exit 2; }
em++ $CXXFLAGS $INC -I$(dirname $SRC) -O2 -c $T/userfs_reload_test.cpp -o $OUT/userfs_reload_test.o 2> $OUT/userfs_reload_test.build.log || { grep -m10 error $OUT/userfs_reload_test.build.log; exit 2; }
em++ -O2 $OUT/userfs_reload_test.o $OUT/OsFile.o -sENVIRONMENT=node,worker -sEXIT_RUNTIME=1 -sPROXY_TO_PTHREAD=1 -sALLOW_MEMORY_GROWTH=1 \
  -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 -sFORCE_FILESYSTEM=1 \
  --js-library ${WIN32_JS:-$R/wasm/win32/js/library_swg_win32.js} --js-library $JS "-sDEFAULT_LIBRARY_FUNCS_TO_INCLUDE=\$SWGUSERFS" \
  -sEXPORTED_RUNTIME_METHODS=FS --pre-js $T/userfs_reload_pre.js \
  -Wl,--start-group $LIBS -Wl,--end-group $LDFLAGS -o $OUT/userfs_reload_test.js 2> $OUT/link.log || { grep -m20 "error" $OUT/link.log; exit 2; }
rm -f $OUT/idb.bin
{ SWG_IDB_FILE=$OUT/idb.bin timeout 300 node $OUT/userfs_reload_test.js write; r1=$?
  SWG_IDB_FILE=$OUT/idb.bin timeout 300 node $OUT/userfs_reload_test.js read; r2=$?
  # 200516 stored MEMFS's Int8Array views; a reload with the fix must still restore those rows.
  node -e 'const v8=require("v8"),fs=require("fs"),[a,b]=process.argv.slice(1),d=v8.deserialize(fs.readFileSync(a));
    for(const s of d.values())for(const r of s.values())for(const k of ["contents","bytes"])if(r[k])r[k]=new Int8Array(r[k].buffer,r[k].byteOffset,r[k].byteLength);
    fs.writeFileSync(b,v8.serialize(d))' $OUT/idb.bin $OUT/idb-int8.bin; r3=$?
  echo "load 2 over Int8Array rows:"
  SWG_IDB_FILE=$OUT/idb-int8.bin timeout 300 node $OUT/userfs_reload_test.js read; r4=$?; } > $OUT/userfs_reload_test.out 2>&1
rc=$(( r1 || r2 || r3 || r4 ))
grep -v "^ok" $OUT/userfs_reload_test.out | tail -14
echo "userfs_reload_test rc=$rc ($L)"; exit $rc
