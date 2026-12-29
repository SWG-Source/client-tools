#!/usr/bin/env bash
# run-osfile-opfs64.sh: osfile_opfs_test as wasm64 under node. OSFILE_SRC = OsFile.cpp under test
#. Writes the mock OPFS copies, builds with SWG_ARCHIVE_OFFLINE, runs. Exit 0 = pass.
set -u
export SWG_WASM64=${SWG_WASM64:-1}
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source ${SWG_PORT_ROOT}/flags.sh
C=$(dirname "$(readlink -f "$0")")
L=${LIBDIR:-$M/build/current64}; OUT=${OUT:-$M/logs/wasm64-tests/osfile_opfs}; mkdir -p $OUT/mock
SRC=${OSFILE_SRC:-$R/engine/shared/library/sharedFile/src/linux/OsFile.cpp}
rm -f $OUT/mock/*
export SWG_OPFS_PINS=$(node -e '
const fs=require("fs"),crypto=require("crypto"),d=process.argv[1];
const pat=(k,size)=>{const b=Buffer.alloc(size);for(let o=0;o<size;++o){const v=(Math.imul((o^(o>>>13))>>>0,0x5bd1e995)+Math.imul(k,131))>>>0;b[o]=(v>>>16)&255;}return b;};
const sha=b=>crypto.createHash("sha256").update(b).digest("hex"), put=(n,b)=>fs.writeFileSync(d+"/"+n,b), pins={};
const a=pat(1,3*1048576+123); pins.a=sha(a); put("v1-"+pins.a,a); put("a.tre",a);
const b=pat(2,2097152); pins.b=sha(b); put("v1-"+pins.b,b); put("b.tre",b);
const c=pat(3,2097152); pins.c=sha(c); put("c.tre",c);
const eNew=pat(5,2097152), eOld=pat(6,2097152); pins.e=sha(eNew); put("e.tre",eOld); put("v1-"+sha(eOld),eOld);
const dd=pat(4,2097152); pins.d=sha(dd); put("v1-"+pins.d,dd); put("v1-"+pins.d+".poison","");
process.stdout.write(JSON.stringify(pins));' $OUT/mock)
LIBS="$L/sharedFoundation.a $L/sharedMemoryManager.a $L/sharedDebug.a $L/sharedSynchronization.a $L/sharedThread.a $L/sharedLog.a $L/sharedFile.a $L/fileInterface.a $L/sharedCompression.a $L/zlib.a $L/sharedFoundation.a"
export TMPDIR=$OUT
FI="-I$R/engine/shared/library/sharedFile/src/shared -I$R/engine/shared/library/sharedFile/src/linux"
SAN=${SAN:-}
em++ $CXXFLAGS $INC $FI -O2 $SAN -DSWG_ARCHIVE_OFFLINE -c $SRC -o $OUT/OsFile.o 2> $OUT/OsFile.build.log || { grep -m10 error $OUT/OsFile.build.log; exit 2; }
em++ $CXXFLAGS $INC $FI -O2 $SAN -c $C/osfile_opfs_test.cpp -o $OUT/t.o 2> $OUT/test.build.log || { grep -m10 error $OUT/test.build.log; exit 2; }
em++ -O2 $SAN $OUT/t.o $OUT/OsFile.o -sENVIRONMENT=node,worker -sEXIT_RUNTIME=1 -sPROXY_TO_PTHREAD=1 -sALLOW_MEMORY_GROWTH=1 \
  -sINITIAL_MEMORY=256MB -sPTHREAD_POOL_SIZE=8 -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 -sFORCE_FILESYSTEM=1 \
  --pre-js $C/osfile_opfs_mock.pre.js \
  --js-library ${WIN32_JS:-$R/wasm/win32/js/library_swg_win32.js} --js-library ${USERFS_JS:-$R/wasm/userfs/library_swg_userfs.js} "-sDEFAULT_LIBRARY_FUNCS_TO_INCLUDE=\$SWGUSERFS" \
  -Wl,--start-group $LIBS -Wl,--end-group $LDFLAGS -o $OUT/osfile_opfs_test.js 2> $OUT/link.log || { grep -m20 "error" $OUT/link.log; exit 2; }
SWG_OPFS_MOCK_DIR=$OUT/mock timeout 300 node $OUT/osfile_opfs_test.js > $OUT/osfile_opfs_test.out 2>&1; rc=$?
cat $OUT/osfile_opfs_test.out | tail -12
echo "osfile_opfs_test rc=$rc ($SRC)"; exit $rc
