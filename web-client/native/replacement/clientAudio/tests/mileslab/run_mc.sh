#!/usr/bin/env bash
# Multichannel Miles captures: run_mc.sh <scenes_mc.txt> <out dir>. Lines are "name spec=<MSS_MC_SPEC> ch=<n> key=value..."
# (mileslab play keys). sandbox_mc.sh exposes n discrete channels (ALSA route -> file -> null: no device); Wine's
# channel map (mmdevapi -> ALSA order) is logged into <name>.txt as "map <logical> <mask> <alsa channel>" lines.
W=$(cd "$(dirname "$0")" && pwd)
OUT=$2; mkdir -p "$OUT"
while read -r name rest; do
  case "$name" in ''|'#'*) continue;; esac
  spec=$(sed -n 's/.*spec=\([^ ]*\).*/\1/p' <<<"$rest"); ch=$(sed -n 's/.*ch=\([^ ]*\).*/\1/p' <<<"$rest")
  args=$(sed 's/spec=[^ ]*//; s/ch=[^ ]*//' <<<"$rest")
  rm -f "$OUT/$name.wav"
  CH=$ch WINEDEBUG=+alsa timeout 60 "$W/sandbox_mc.sh" "$OUT/$name.wav" wine mileslab.exe play "$spec" $args \
    > "$OUT/$name.txt" 2> "$OUT/$name.err" </dev/null
  echo "$name rc=$? $(stat -c %s "$OUT/$name.wav" 2>/dev/null)"
  grep "map_channels Mapping" "$OUT/$name.err" | tail -n "$ch" | \
    sed 's/.*channel \([0-9]*\) (\(0x[0-9a-f]*\)) to ALSA channel \([0-9]*\)/map \1 \2 \3/' >> "$OUT/$name.txt"
  rm -f "$OUT/$name.err"
done < "$1"
