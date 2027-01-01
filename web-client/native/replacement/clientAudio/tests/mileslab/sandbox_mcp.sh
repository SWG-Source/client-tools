#!/usr/bin/env bash
# Run a command under Wine with no access to real audio: no /dev/snd, an empty /run/user, no
# network, no display, and a private ALSA config whose only PCM writes a WAV file via a null sink.
# usage: sandbox.sh <capture.wav> <wine args...>
W=${MILESLAB_DIR:-${TMPDIR:-/tmp}/mileslab}
CAP=$1; shift
# multichannel capture: CH output channels exposed to Wine (Wine uses the device maximum when <= 6)
CH=${CH:-6}; TT=""; for ((i=0;i<CH;i++)); do TT="$TT $i.$i 1"; done
cat > $W/out/asound-mcp.conf <<CONF
pcm.!default { type plug; slave { pcm "routed"; format S16_LE } }
pcm.routed { type route; slave { pcm "capture"; channels $CH } ttable { $TT } }
pcm.capture { type file; slave.pcm "nullsink"; file "$CAP"; format "wav" }
pcm.nullsink { type null }
CONF
exec bwrap --ro-bind / / --dev /dev --proc /proc --tmpfs /run --tmpfs /tmp --bind $W $W \
  --unshare-net --unshare-ipc --unshare-pid --die-with-parent --chdir $W/bin \
  --setenv WINEPREFIX $W/prefix --setenv WINEDEBUG ${WINEDEBUG:--all} --setenv ALSA_CONFIG_PATH $W/out/asound-mcp.conf \
  --setenv XDG_RUNTIME_DIR /run/user-none --unsetenv DISPLAY --unsetenv WAYLAND_DISPLAY --unsetenv PULSE_SERVER \
  --unsetenv PIPEWIRE_REMOTE --setenv WINEDLLOVERRIDES "winepulse.drv=d;winecoreaudio.drv=d;wineoss.drv=d;mscoree=d;mshtml=d" \
  "$@"
