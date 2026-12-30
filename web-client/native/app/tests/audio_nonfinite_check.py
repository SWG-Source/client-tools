#!/usr/bin/env python3
"""Helper for audio_resampler_phase_test.sh: compare GameAudio renders of tests/mileslab/scenes_nonfinite.txt with the
Miles results in tests/mileslab/nonfinite-miles-20261221.txt (silent/audible per scene). nanroll is not asserted:
its input is unreachable (Audio.cpp passes the constant s_rollOffFactor = 0.0f). Usage: audio_nonfinite_check.py <miles.txt> <dir>..."""
import glob, os, struct, sys
def samples(p):
    b = open(p, 'rb').read(); i = 12; data = None; fmt = 3; bits = 32
    while i < len(b):
        cid = b[i:i+4]; sz = struct.unpack('<I', b[i+4:i+8])[0]
        if cid == b'fmt ': fmt, = struct.unpack('<H', b[i+8:i+10]); bits, = struct.unpack('<H', b[i+22:i+24])
        if cid == b'data': data = b[i+8:i+8+sz]
        i += 8 + sz + (sz & 1)
    return struct.unpack('<%d%s' % (len(data) // (bits // 8), 'f' if fmt == 3 else {16: 'h', 32: 'i'}[bits]), data)
miles = {l.split()[0]: l.split()[1] for l in open(sys.argv[1]) if l.strip() and not l.startswith('#')}
n = f = 0
for d in sys.argv[2:]:
    for name, want in miles.items():
        a = samples(os.path.join(d, name + '.wav'))
        nans = sum(1 for v in a if v != v)
        got = 'silent' if not any(v != 0 for v in a) else 'audible'
        if name == 'nanroll':
            print('note %-9s %s: GameAudio %s, Miles %s (not asserted: unreachable input)' % (name, d, got, want)); continue
        ok = got == want and nans == 0
        n += 1; f += 0 if ok else 1
        print('%s %-9s %s: GameAudio %s, Miles %s, NaN samples %d' % ('ok  ' if ok else 'FAIL', name, d, got, want, nans))
print('audio_nonfinite: %d checks, %d failures' % (n, f))
sys.exit(1 if f else 0)
