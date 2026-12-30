#!/usr/bin/env bash
# Fetch the unmodified upstream third-party releases the port builds against, pinned by version and sha256,
# into native/third_party/dl/ and unpack them beside it (the layout build3rd.sh and build-ffmpeg*.sh expect).
# No fetched source is vendored or edited in place. build3rd.sh generates a build-local
# copy of libxml2 xmlIO.c with the WebAssembly callback signature required by xmlParseMemory.
#   ./third_party/fetch-third-party.sh            (all)
#   ./third_party/fetch-third-party.sh pcre ffmpeg8   (some)
set -euo pipefail
T=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd); D=$T/dl; mkdir -p "$D"
# name|file|sha256|url
PINS='miniaudio|miniaudio-0.11.23.h|7e4f3f13c8fe66df2080ac3dd12a89193e3c2463cb7f067c798abd7331cd8ee6|https://raw.githubusercontent.com/mackron/miniaudio/0.11.23/miniaudio.h
pcre|pcre-4.1.tar.gz|9ac01a6c5763120732c560ac26890c79c6ec0f8df4f5d42c2a6f0cae50c25575|https://sourceforge.net/projects/pcre/files/pcre/4.1/pcre-4.1.tar.gz/download
libxml2|libxml2-2.6.7.tar.gz|785dec9ef48babf65f06c2dd98d6ef2ab2da09259af8f41c913c014046d5a39b|https://download.gnome.org/sources/libxml2/2.6/libxml2-2.6.7.tar.gz
ffmpeg6|ffmpeg-6.1.2.tar.xz|3b624649725ecdc565c903ca6643d41f33bd49239922e45c9b1442c63dca4e38|https://ffmpeg.org/releases/ffmpeg-6.1.2.tar.xz
ffmpeg8|ffmpeg-8.1.4.tar.xz|8155bdaf6640bfcec206d543a152832d1737a225eb64edf7d9e4f912f0f04bac|https://ffmpeg.org/releases/ffmpeg-8.1.4.tar.xz'
want() { [ $# -eq 0 ] && return 0; local n; for n in "${SEL[@]}"; do [ "$n" = "$1" ] && return 0; done; return 1; }
SEL=("$@")
while IFS='|' read -r name file sha url; do
  [ ${#SEL[@]} -eq 0 ] || want "$name" || continue
  if [ ! -f "$D/$file" ] || ! echo "$sha  $D/$file" | sha256sum -c --quiet - 2>/dev/null; then
    echo "fetch $name: $url"; curl -fL --retry 3 -o "$D/$file.part" "$url"; mv -f "$D/$file.part" "$D/$file"
  fi
  echo "$sha  $D/$file" | sha256sum -c --quiet - || { echo "sha256 mismatch: $file" >&2; exit 1; }
  case $file in
    miniaudio-*.h) mkdir -p "$T/${file%.h}"; cp -f "$D/$file" "$T/${file%.h}/miniaudio.h";;
    *.tar.gz) [ -d "$T/${file%.tar.gz}" ] || tar -xzf "$D/$file" -C "$T";;
    *.tar.xz) [ -d "$T/${file%.tar.xz}" ] || tar -xJf "$D/$file" -C "$T";;
  esac
  echo "ok $name ($file)"
done <<<"$PINS"
