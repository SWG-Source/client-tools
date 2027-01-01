#!/usr/bin/env bash
# AV-01: MP3 loop wrap must not re-decode from frame 0 in the mixer (wasm64 under node, plus host x64).
# Source: SWG_SRC_TREE's clientAudio when set, else the live replacement. Silent: offline mixer, no device.
# Writes logs/wasm64-tests/audio_mp3_loop_seek_test.out.
set -uo pipefail
M=${SWG_PORT_ROOT}
MA=$M/third_party/miniaudio-0.11.23
W=${SWG_SRC_TREE:+$SWG_SRC_TREE/engine/client/library/clientAudio/src/win32}; W=${W:-$M/replacement/clientAudio/src/engine/client/library/clientAudio/src/win32}
T=$M/app/tests; N=audio_mp3_loop_seek_test; O=${OUT:-$M/logs/wasm64-tests}/$N.build; LOG=${OUT:-$M/logs/wasm64-tests}/$N.out; mkdir -p $O
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
# Fixtures: 150 s stereo 44.1 kHz tone sweep (deterministic lame encodes): 128 kbps CBR with a LAME tag (encoder
# delay 1105), the same without any tag (-t: delay 0, as Miles-era encodes), and VBR -V2.
FX=$M/logs/wasm64-tests/fixtures; mkdir -p $FX; MP3=$FX/loop150s-128k.mp3
if [ ! -s $MP3 ] || [ ! -s $FX/loop150s-notag.mp3 ] || [ ! -s $FX/loop150s-vbr.mp3 ]; then
  python3 -I -c '
import struct,math,sys
r=44100;n=r*150;o=sys.stdout.buffer
o.write(b"RIFF"+struct.pack("<I",36+n*4)+b"WAVEfmt "+struct.pack("<IHHIIHH",16,1,2,r,r*4,4,16)+b"data"+struct.pack("<I",n*4))
ph=0.0;buf=bytearray()
for i in range(n):
  ph+=2*math.pi*(220+200*math.sin(i/r*0.3))/r;v=int(8000*math.sin(ph));buf+=struct.pack("<hh",v,-v)
  if len(buf)>=1<<20:o.write(buf);buf=bytearray()
o.write(buf)' > $O/tone.wav && lame --silent -b 128 --cbr $O/tone.wav $MP3.tmp && mv $MP3.tmp $MP3 && \
  lame --silent -t -b 128 --cbr $O/tone.wav $FX/notag.tmp && mv $FX/notag.tmp $FX/loop150s-notag.mp3 && \
  lame --silent -V 2 $O/tone.wav $FX/vbr.tmp && mv $FX/vbr.tmp $FX/loop150s-vbr.mp3 && rm -f $O/tone.wav || { echo "fixture failed"; exit 2; }
fi
g++ -std=c++17 -O2 -DSWG_GAMEAUDIO_NULL_DEVICE -DMA_ENABLE_ONLY_SPECIFIC_BACKENDS -DMA_ENABLE_NULL -I$MA -I$W $T/$N.cpp \
  -lpthread -ldl -lm -o $O/host > $O/build.log 2>&1 || { tail $O/build.log; exit 2; }
em++ -sMEMORY64=1 -std=c++17 -O2 -pthread -I$MA -I$W $T/$N.cpp --pre-js $M/replacement/clientAudio/tests/silent_webaudio.js \
  -sSTACK_SIZE=1048576 -sNODERAWFS=1 -sEXIT_RUNTIME=1 -sALLOW_MEMORY_GROWTH=1 -Wno-pthreads-mem-growth -Wno-deprecated -Wno-deprecated-pragma -o $O/wasm64.js >> $O/build.log 2>&1 || { tail $O/build.log; exit 2; }
FILES="$MP3 $FX/loop150s-notag.mp3 $FX/loop150s-vbr.mp3"
$O/host $FILES > $O/host.txt 2>&1; h=$?; node $O/wasm64.js $FILES > $O/wasm64.txt 2>&1; w=$?
n=$(grep -h "checks, " $O/host.txt $O/wasm64.txt | awk '{s+=$2} END {print s+0}'); f=$(grep -h "checks, " $O/host.txt $O/wasm64.txt | awk '{s+=$4} END {print s+0}')
[ $h = 0 ] && [ $w = 0 ] || f=$((f+1))
{ echo "source $(sha256sum $W/GameAudio.cpp | cut -c1-16)"; echo "fixtures $(cat $FILES | sha256sum | cut -c1-16)"; echo "== host x64"; cat $O/host.txt; echo "== wasm64 (node)"; cat $O/wasm64.txt
  echo "$N: $n checks, $f failures"; } > $LOG
tail -n 1 $LOG; [ $f = 0 ]
