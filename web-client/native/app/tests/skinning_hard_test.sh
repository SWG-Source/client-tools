#!/usr/bin/env bash
# skinning_hard_test.sh: GU-34, hard skinning with one flush-to-zero check per vertex.
# Judges SoftwareBlendSkeletalShaderPrimitive.cpp of SWG_SRC_TREE: (1) both browser entry points call the new loop,
# (2) every byte equals the old loop's, on 3 real body meshes and 120,000 made-up ones aimed at the flush limit.
# Must-fail case: SKINNING_NO_REDO=1 judges a copy whose safety redo is switched off. Exit 0 = pass.
set -u
M=${SWG_PORT_ROOT}; H=$(cd "$(dirname "$(readlink -f "$0")")" && pwd)
T=$(readlink -f ${SWG_SRC_TREE:-$M/src}); L=$(readlink -f ${LIBDIR:-$M/build/current64}); A=engine/client/library/clientSkeletalAnimation/src/shared
CPP=$T/$A/appearance/SoftwareBlendSkeletalShaderPrimitive.cpp
OUT=${OUT:-$M/logs/wasm64-tests}; mkdir -p $OUT; OUT=$(cd $OUT && pwd); O=$OUT/skinning_hard_test.build; rm -rf $O; mkdir -p $O; LOG=$OUT/skinning_hard_test.out
export SWG_WASM64=1 SWG_SRC_TREE=$T
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1; source $M/flags.sh
die() { echo "FAIL $1"; echo "skinning_hard_test: FAILED"; }
judge() {
  echo "# tree=$(basename $T) set=$L no_redo=${SKINNING_NO_REDO:-0}"
  local n; n=$(grep -cE '^[[:space:]]*fillHardWasm<(true|false)>\(w\);' $CPP); [ "$n" = 2 ] || { die "entry points that call the once-per-vertex loop: $n of 2"; return 1; }
  if [ "${SKINNING_NO_REDO:-0}" = 1 ]; then
    [ "$(grep -c 'if (!guard.safe())' $CPP)" = 1 ] || { die "no-redo copy: the redo was not found exactly once"; return 2; }
    sed 's/if (!guard.safe())/if (false)/' $CPP > $O/no_redo.cpp; CPP=$O/no_redo.cpp
  fi
  local inc="-I$T/$A -I$T/$A/appearance $(lib_inc clientSkeletalAnimation client)"
  em++ $CXXFLAGS -O2 -DNDEBUG -DSKIN_CPP="\"$CPP\"" $inc $INC $inc -c $H/skinning_hard_test.cpp -o $O/t.o > $O/build.log 2>&1 || { die "compile: $(grep -m3 error $O/build.log | cut -c1-300)"; return 2; }
  cp $L/clientSkeletalAnimation.a $O/csa.a && chmod u+w $O/csa.a || { die "no clientSkeletalAnimation.a"; return 2; }
  llvm-ar t $O/csa.a | grep SoftwareBlendSkeletalShaderPrimitive | xargs -r llvm-ar d $O/csa.a
  em++ $LDFLAGS -O2 $O/t.o -Wl,--start-group $O/csa.a $(ls $L/*.a | grep -vE 'clientSkeletalAnimation|libstlport|clientAudio|libswgmovie') -Wl,--end-group $SWG_CRT_WRAP $SWG_USERFS_LINK -Wno-everything \
    -sERROR_ON_UNDEFINED_SYMBOLS=0 -Wl,--allow-multiple-definition -sNODERAWFS=1 -sINITIAL_MEMORY=256MB -sALLOW_MEMORY_GROWTH=1 -sEXIT_RUNTIME=1 -sENVIRONMENT=node,worker -o $O/t.js > $O/link.log 2>&1 \
    || { die "link: $(grep -v 'undefined symbol' $O/link.log | tail -3 | cut -c1-300)"; return 2; }
  timeout 300 node $O/t.js $H/skin_abyssin_m_body_l0.bin $H/skin_hum_f_body_l0.bin $H/skin_hum_m_body_l0.bin > $O/run.log 2>&1; local rc=$?; cat $O/run.log
  local c; c=$(sed -n 's/^compared \([0-9]*\) checks, \([0-9]*\) wrong$/\1 \2/p' $O/run.log); [ -n "$c" ] || { die "the test did not finish (rc $rc)"; return 2; }
  echo "skinning_hard_test: ${c% *} checks, ${c#* } failures"; [ $rc = 0 ] && [ "${c#* }" = 0 ]
}
judge > $LOG; rc=$?; tail -1 $LOG; exit $rc
