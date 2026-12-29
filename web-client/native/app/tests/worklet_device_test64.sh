#!/usr/bin/env bash
# The shipped browser device (wasm64, main on a pthread, AudioWorklet) in muted headless
# chromium-automation under the default autoplay policy: the context waits for a gesture, the first KEY (not only
# click/touch, which is all miniaudio listens for) starts it, so a keyboard-first player hears the game as natively;
# output reaches the tap; shutdown closes the context. Runs replacement/clientAudio/tests/worklet_test.sh and writes
# logs/wasm64-tests/worklet_device_test64.log.
set -uo pipefail
M=${SWG_PORT_ROOT}
O=$M/logs/wasm64-tests/worklet_device_test64.build; LOG=$M/logs/wasm64-tests/worklet_device_test64.log; mkdir -p $O
SWG_WASM64=1 $M/replacement/clientAudio/tests/worklet_test.sh $O/out 8 0x60 > $O/run.txt 2>&1; rc=$?
python3 -I - $O/run.txt $rc > $LOG <<'PY'
import json, sys
t = open(sys.argv[1], errors="replace").read(); i = t.find("\n{")
d = json.loads(t[i:]) if i >= 0 else {}
n = f = 0
def check(ok, what):
    global n, f
    n += 1; f += 0 if ok else 1; print(("ok   " if ok else "BAD  ") + what)
log = d.get("log", [])
check(sys.argv[2] == "0", "worklet_test.sh exit 0")
check("worklet test: main on a pthread" in log, "main runs on a pthread (PROXY_TO_PTHREAD, as the client)")
check(any(l.startswith("RESULT open=1") for l in log), "GameAudio opened the AudioWorklet device: " + next((l for l in log if l.startswith("RESULT open")), "-"))
b, a, s = d.get("beforeKey", {}), d.get("afterKey", {}), d.get("afterShutdown", {})
check(b.get("ctx") == ["suspended"] and all(abs(v) < 1e-6 for tap in b.get("taps", []) for v in tap), "before any gesture: context suspended, silent")
check(a.get("ctx") == ["running"] and any(abs(v) > 0.05 for tap in a.get("taps", []) for v in tap), "after one keydown: context running, tone at the tap %s" % a.get("taps"))
check(s.get("ctx") == ["closed"], "shutdown closes the context")
check("plain link (no worklet flags, strict): ok" in t, "a link without the worklet flags still builds (strict)")
print("worklet_device_test64: %d checks, %d failures" % (n, f))
PY
tail -n 4 $LOG; grep -q "worklet_device_test64: [0-9]* checks, 0 failures" $LOG
