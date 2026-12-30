#!/usr/bin/env bash
# AV-19: native delivers EOS on Miles' own timer (through the bridge's engine worker), so every
# sample that ended before a frame starts is already flagged when Audio::alter queues and restarts sounds that frame.
# wasm delivers EOS from GameAudio::service(); it must run at the START of Audio::alter (before "queue existing"),
# not only at its end, or an EOS raised between frames waits one extra frame. Two parts:
#   1. source order in the tree's Audio.cpp (static: Audio::alter needs the whole engine to run);
#   2. behaviour of GameAudio (host x64 + wasm64): a voice that ends inside a mixer quantum is flagged pending by that
#      quantum, and service() delivers it at once (no further mixing needed).
# Source: SWG_SRC_TREE when set, else master/platform. Writes logs/wasm64-tests/audio_eos_alter_order_test.out.
set -uo pipefail
M=${SWG_PORT_ROOT}
SRC=${SWG_SRC_TREE:-$M/platform}; MA=$M/third_party/miniaudio-0.11.23
A=$SRC/engine/client/library/clientAudio/src/win32/Audio.cpp; W=$(dirname $A)
N=audio_eos_alter_order_test; O=${OUT:-$M/logs/wasm64-tests}/$N.build; LOG=${OUT:-$M/logs/wasm64-tests}/$N.out; mkdir -p $O
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
python3 -I - $A > $O/static.txt <<'PY'
import sys
s = open(sys.argv[1]).read()
c = f = 0
def check(ok, what):
    global c, f
    c += 1; f += 0 if ok else 1
    print(("ok   " if ok else "FAIL ") + what)
a = s.index('void Audio::alter(float const deltaTime, Object const *listener)')
e = s.index('\n}\n', a)
body = s[a:e]
q = body.find('"queue existing"')
first = body.find('GameAudio::service();')
check(q > 0, 'Audio::alter has its "queue existing" block')
check(0 < first < q, 'GameAudio::service() runs before "queue existing" (EOS from between frames handled this frame)')
pre = body[:first] if first > 0 else ''
check(pre.rfind('#ifdef SWG_MINIAUDIO') > pre.rfind('#endif') if first > 0 else False, 'the early service() is SWG_MINIAUDIO only (Miles path unchanged)')
check(body.count('GameAudio::service();') >= 2, 'the end-of-alter service() is kept')
print("static: %d checks, %d failures" % (c, f))
PY
cat > $O/eos.cpp <<'CPP'
#include "GameAudio.cpp"
#include <cstdio>
#include <vector>
static int checks = 0, failures = 0, eos = 0;
static void check(bool ok, const char *what) { ++checks; failures += ok ? 0 : 1; printf("%s %s\n", ok ? "ok  " : "FAIL", what); }
static void __stdcall onEnd(GameVoice *) { ++eos; }
int main()
{
    HDIGDRIVER d = GameAudio::start(true);
    unsigned const n = 2205;   // 0.1 s at 22050 Hz, mono 16-bit
    std::vector<unsigned char> w(44 + n * 2, 0);
    auto put32 = [&](size_t at, unsigned v) { for (int i = 0; i < 4; ++i) w[at + i] = (v >> (8*i)) & 255; };
    memcpy(&w[0], "RIFF", 4); put32(4, 36 + n * 2); memcpy(&w[8], "WAVEfmt ", 8); put32(16, 16); w[20] = 1; w[22] = 1;
    put32(24, 22050); put32(28, 44100); w[32] = 2; w[34] = 16; memcpy(&w[36], "data", 4); put32(40, n * 2);
    HSAMPLE s = AIL_allocate_sample_handle(d);
    AIL_set_named_sample_file(s, "c.wav", w.data(), unsigned(w.size()), 0);
    AIL_register_EOS_callback(s, onEnd);
    AIL_start_sample(s);
    float out[128 * 2];
    int quanta = 0;
    while (AIL_sample_status(s) == SMP_PLAYING && quanta < 1000) { GameAudio::mix(out, 128); ++quanta; }
    // 0.1 s = 4800 output frames = 37.5 quanta (+ the resampler's 24-frame lookahead on the 22050 Hz bus)
    check(quanta >= 37 && quanta <= 39, "voice ends in the quantum that passes its last frame");
    check(eos == 0, "callback not run on the mixer thread");
    GameAudio::service();
    check(eos == 1, "service() delivers the EOS at once");
    GameAudio::service();
    check(eos == 1, "and only once");
    GameAudio::shutdown();
    printf("eos: %d checks, %d failures\n", checks, failures);
    return failures ? 1 : 0;
}
CPP
g++ -std=c++17 -O2 -w -DSWG_GAMEAUDIO_NULL_DEVICE -DMA_ENABLE_ONLY_SPECIFIC_BACKENDS -DMA_ENABLE_NULL -I$MA -I$W $O/eos.cpp -lpthread -ldl -lm -o $O/host > $O/build.log 2>&1 || { tail $O/build.log; exit 2; }
em++ -sMEMORY64=1 -std=c++17 -O2 -pthread -I$MA -I$W $O/eos.cpp --pre-js $M/replacement/clientAudio/tests/silent_webaudio.js -sSTACK_SIZE=1048576 -sEXIT_RUNTIME=1 \
  -sALLOW_MEMORY_GROWTH=1 -Wno-pthreads-mem-growth -Wno-deprecated -Wno-deprecated-pragma -o $O/wasm64.js >> $O/build.log 2>&1 || { tail $O/build.log; exit 2; }
$O/host > $O/host.txt 2>&1; h=$?; node $O/wasm64.js > $O/wasm64.txt 2>&1; w=$?
n=$(grep -h "checks, " $O/static.txt $O/host.txt $O/wasm64.txt | awk '{s+=$2} END {print s+0}'); f=$(grep -h "checks, " $O/static.txt $O/host.txt $O/wasm64.txt | awk '{s+=$4} END {print s+0}')
[ $h = 0 ] && [ $w = 0 ] || f=$((f+1))
{ echo "Audio.cpp $(sha256sum $A | cut -c1-16) GameAudio.cpp $(sha256sum $W/GameAudio.cpp | cut -c1-16)"; echo "== Audio::alter order (static)"; cat $O/static.txt; echo "== host x64"; cat $O/host.txt; echo "== wasm64 (node)"; cat $O/wasm64.txt
  echo "$N: $n checks, $f failures"; } > $LOG
tail -n 1 $LOG; [ $f = 0 ]
