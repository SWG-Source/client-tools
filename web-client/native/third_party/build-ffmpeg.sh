#!/usr/bin/env bash
# FFmpeg 6.1.2 (LGPL, release-signed FCF986EA15E6E293A5644F10B4322F04D67658D8) -> wasm static libs
# for VideoNextGen (avformat-60 / avcodec-60 / swscale-7 / swresample-4 ABI as loaded natively).
set -euo pipefail
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
T=${SWG_PORT_ROOT}/third_party
S=$T/ffmpeg-6.1.2; B=$T/build/ffmpeg; P=$T/prefix
mkdir -p $B && cd $B
emconfigure $S/configure --prefix=$P --target-os=none --arch=x86_32 --enable-cross-compile \
  --cc=emcc --cxx=em++ --ar=emar --ranlib=emranlib --nm=emnm \
  --disable-everything --disable-programs --disable-doc --disable-network --disable-autodetect \
  --disable-asm --disable-inline-asm --disable-x86asm --disable-runtime-cpudetect --disable-debug \
  --enable-pthreads --extra-cflags="-pthread -O2" --extra-ldflags="-pthread" \
  --enable-avformat --enable-avcodec --enable-swscale --enable-swresample \
  --enable-protocol=file \
  --enable-demuxer=bink,matroska,mov,wav,mp3,ogg \
  --enable-decoder=bink,binkaudio_dct,binkaudio_rdft,vp8,vp9,h264,hevc,av1,aac,opus,vorbis,mp3,pcm_s16le,adpcm_ima_wav \
  --enable-parser=vp8,vp9,h264,hevc,av1,aac,opus,vorbis,mpegaudio
emmake make -j8
emmake make install
ls -l $P/lib
