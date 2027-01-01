#!/usr/bin/env bash
# Render every scene in scenes.txt through Miles under the audio-isolated Wine sandbox.
W=${MILESLAB_DIR:-${TMPDIR:-/tmp}/mileslab}
mkdir -p $W/out/scenes
while read -r name args; do
  [ -z "$name" ] && continue
  rm -f $W/out/scenes/$name.wav
  timeout 60 $W/sandbox.sh $W/out/scenes/$name.wav wine mileslab.exe play 2 $args > $W/out/scenes/$name.txt 2>/dev/null </dev/null
  echo "$name rc=$? $(stat -c %s $W/out/scenes/$name.wav 2>/dev/null)"
done < ${1:-$W/scenes.txt}
