#!/usr/bin/env bash
# FFmpeg 8.1.4 for wasm, mirroring Heron's client-tools feature/win32-audio tools/build-vs2026/ffmpeg_build.py CONFIG
# (bink demuxer + bink/binkaudio_rdft/binkaudio_dct decoders, no avdevice/avfilter/network/programs).
# Only the toolchain/target flags differ (Emscripten instead of MSVC x86 /MT).
# Source sha256 8155bdaf…0bac (Heron's pin) and FFmpeg release signature FCF986EA… verified.
set -euo pipefail
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
T=${SWG_PORT_ROOT}/third_party
S=$T/ffmpeg-8.1.4; B=$T/build/ffmpeg8; P=$T/prefix-ffmpeg8; W64=""
# wasm64 (SWG_WASM64=1): same configuration, -sMEMORY64=1 added, separate build dir and prefix (prefix-ffmpeg8-w64).
if [ "${SWG_WASM64:-0}" = 1 ]; then B=$T/build/ffmpeg8-w64; P=$T/prefix-ffmpeg8-w64; W64=" -sMEMORY64=1"; fi
mkdir -p $B && cd $B
emconfigure $S/configure --prefix=$P --target-os=none --arch=x86_32 --enable-cross-compile \
  --cc=emcc --cxx=em++ --ar=emar --ranlib=emranlib --nm=emnm \
  --disable-x86asm --disable-asm --disable-inline-asm --enable-pthreads \
  --disable-autodetect --disable-everything --disable-programs \
  --disable-network --disable-avdevice --disable-avfilter \
  --disable-doc --disable-debug --disable-iconv --disable-runtime-cpudetect \
  --enable-demuxer=bink --enable-decoder=bink,binkaudio_rdft,binkaudio_dct \
  --extra-cflags="-pthread -O2 -fwasm-exceptions$W64" --extra-ldflags="-pthread$W64"
emmake make -j"${JOBS:-8}"
emmake make install
ls -l $P/lib
