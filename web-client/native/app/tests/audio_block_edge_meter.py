"""R2-AV-01 block-edge click meter. In each 50 ms window of the steady tone (miles_parity.active: onset+0.25 s, 1 s),
least-squares fit one sinusoid (frequency refined per window) plus DC and take residual peak / fitted amplitude.
  audio_block_edge_meter.py <tests dir with miles_parity.py> <miles dopR.wav> <our dopR.wav> <pitched.wav> <loop.wav>
Pass: Miles' capture is clean (median < 0.02, the reference itself), ours on the same dopR scene median < 0.02 and
within 3x Miles + 0.005; the pitched one-shot median < 0.02; the loop worst window < 0.02 (covers wraps)."""
import sys
import numpy as np
sys.path.insert(0, sys.argv[1])
from miles_parity import load, active  # noqa: E402


def windows(path, ch=0, length=1.0):
    rate, x = load(path)
    x = active(x, rate, length=length)[:, ch]
    n = int(0.05 * rate)
    t = np.arange(n) / rate
    out = []
    for a in range(0, len(x) - n + 1, n):
        w = x[a:a + n]
        spec = np.abs(np.fft.rfft(w * np.hanning(n), 16 * n))
        f0 = np.argmax(spec) * rate / (16 * n)
        best = None
        for f in np.linspace(f0 - 3, f0 + 3, 61):
            A = np.stack([np.sin(2 * np.pi * f * t), np.cos(2 * np.pi * f * t), np.ones(n)], 1)
            c, *_ = np.linalg.lstsq(A, w, rcond=None)
            r = w - A @ c
            if best is None or r @ r < best[0]:
                best = (r @ r, np.abs(r).max() / np.hypot(c[0], c[1]))
        out.append(best[1])
    return np.array(out)


fails = 0
checks = 0
def check(ok, what):
    global fails, checks
    checks += 1
    if not ok:
        fails += 1
    print(("ok   " if ok else "FAIL ") + what)


miles = np.median(windows(sys.argv[2]))
ours = np.median(windows(sys.argv[3]))
pitched = np.median(windows(sys.argv[4]))
loop = windows(sys.argv[5], length=1.5)
check(miles < 0.02, f"mss32.dll dopR capture is a clean reference: median {miles:.4f} < 0.02")
check(ours < 0.02 and ours <= 3 * miles + 0.005, f"GameAudio dopR median {ours:.4f} < 0.02 and <= 3x Miles {miles:.4f} + 0.005")
check(pitched < 0.02, f"2D tone at rate 19328: median {pitched:.4f} < 0.02")
check(loop.max() < 0.02, f"looped 10500-frame tone at rate 19328 (wraps every 0.54 s): worst 50 ms window {loop.max():.4f} < 0.02")
print(f"audio_block_edge_test: {checks} checks, {fails} failures")
sys.exit(1 if fails else 0)
