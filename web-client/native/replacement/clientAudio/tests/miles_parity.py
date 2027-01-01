"""Miles 7.2a vs GameAudio (miniaudio) parity on scripted 3D scenes.

usage: miles_parity.py <miles_scene_dir> <gameaudio_scene_dir> [--json out.json]
       miles_parity.py --mc <scenes_mc.txt> <miles_mc_dir> <gameaudio_mc_dir> [--json out.json]

Each dir holds <scene>.wav (stereo; any rate, int16/float) for the scenes in SCENES. Miles captures
come from the Wine harness (mileslab play ...); GameAudio renders come from parity_render.
Metrics per scene: per-channel RMS (dB re. the pan0 reference), low-pass transfer (-3 dB cutoff
and gain at 4 kHz, from the PSD ratio against pan0), Doppler pitch ratio (against dop0), reverb
RT60 (Schroeder, -5..-25 dB fit) and wet energy (dB re. the dry burst). Tolerances are below;
the script exits 1 if any scene is out of tolerance.
"""
import json
import struct
import sys
import wave

import numpy as np

# Tolerances (committed). Level and pan: 0.5 dB. Filter: cutoff within 15 % (or both >= 9 kHz, i.e.
# unfiltered within the 22.05 kHz Miles mix), 4 kHz gain within 1.5 dB. Doppler: 0.3 %.
# Reverb: RT60 within 20 %, wet energy within 2 dB (Miles' reverb is proprietary; measured-response match).
TOL = {"level_db": 0.3, "cutoff_rel": 0.05, "g4k_db": 0.5, "pitch_rel": 0.003, "rt60_rel": 0.10, "wet_db": 1.0,
       "tilt_db": 1.0}

LEVEL = ["base2d", "pan0", "pan90", "pan180", "pan270", "pan45e45", "d1", "d4", "d7", "d8x", "d4r1",
         "obs25", "obs50", "obs75", "obs100", "occ25", "occ50", "occ60", "occ75", "occ90", "occ95", "occ100",
         "lpf50", "lpf10"]
FILTER = ["obs25", "obs50", "obs75", "obs100", "occ25", "occ50", "occ60", "occ75", "occ90", "occ95", "occ100",
          "lpf50", "lpf10"]
FILTER44 = ["occ50_44", "occ95_44"]   # 44.1 kHz sample against pan0_44: the occlusion cutoff follows the sample rate
DOPPLER = ["dopA", "dopR", "dopL", "dopA2", "dopAd", "dopX", "dopC"]   # dopC: clamped at 4, dopX: past Mach 1 (0.25)
ROOMS = ["room%d" % r for r in range(26)] + ["room14long", "room3dry", "room3w5", "room3far"]


def load(path):
    """RIFF WAV: 16-bit PCM, or 32-bit float tagged either 3 (IEEE, GameAudio's renderer) or 1
    (Wine's ALSA file plugin writes float data in a PCM-tagged header)."""
    data = open(path, "rb").read()
    if data[:4] != b"RIFF" or data[8:12] != b"WAVE":
        raise ValueError(path)
    at, fmt, raw = 12, None, None
    while at + 8 <= len(data):
        cid, size = data[at:at + 4], struct.unpack("<I", data[at + 4:at + 8])[0]
        body = data[at + 8:at + 8 + size]
        if cid == b"fmt ":
            fmt = struct.unpack("<HHIIHH", body[:16])
        elif cid == b"data":
            raw = body
        at += 8 + size + (size & 1)
    tag, ch, rate, _, _, bits = fmt
    if bits == 16:
        x = np.frombuffer(raw, "<i2").astype(np.float64) / 32768
    elif bits == 32:
        x = np.frombuffer(raw[:len(raw) // 4 * 4], "<f4").astype(np.float64)
    else:
        raise ValueError(path)
    return rate, x[:len(x) // ch * ch].reshape(-1, ch)


def active(x, rate, start=0.25, length=1.0):
    """Fixed steady window anchored on the onset: [onset+start, onset+start+length). Every scene plays
    at least 1.5 s, so this skips the start ramp and anything after the sample ends (device-side
    buffer repeats in the Wine capture, release ramps)."""
    m = np.nonzero(np.abs(x).max(axis=1) > 1e-4)[0]
    if len(m) == 0:
        return x[:0]
    a = m[0] + int(start * rate)
    return x[a:a + int(length * rate)]


def rms_db(x):
    # DC removed: Miles' 12-bit integer low-pass leaves a DC offset at very low cutoffs (about
    # -512 LSB at occlusion 1), which is inaudible and not part of the filter response.
    x = x - x.mean(axis=0) if len(x) else x
    r = np.sqrt((x ** 2).mean(axis=0)) if len(x) else np.zeros(2)
    return 20 * np.log10(np.maximum(r, 1e-9))


def psd(x, rate, nfft=4096):
    x = x.mean(axis=1)
    if len(x) < nfft:
        return None, None
    w = np.hanning(nfft)
    segs = [x[i:i + nfft] * w for i in range(0, len(x) - nfft, nfft // 2)]
    p = np.mean([np.abs(np.fft.rfft(s)) ** 2 for s in segs], axis=0)
    return np.fft.rfftfreq(nfft, 1 / rate), p


def transfer(x, ref, rate):
    f, p = psd(x, rate)
    _, pr = psd(ref, rate)
    if f is None or pr is None:
        return None
    h = 10 * np.log10(np.maximum(p, 1e-30) / np.maximum(pr, 1e-30))
    band = (f > 100) & (f < 10000)          # Miles mixes at 22.05 kHz: nothing above ~10 kHz is comparable
    f, h = f[band], h[band]
    k = 31
    hs = np.convolve(h, np.ones(k) / k, mode="same")
    lo = hs[(f > 150) & (f < 300)].mean()
    below = np.nonzero(hs < lo - 3)[0]
    cut = float(f[below[0]]) if len(below) else 10000.0
    g4k = float(hs[np.argmin(np.abs(f - 4000))] - lo)
    return {"cutoff_hz": cut, "g4k_db": g4k, "lf_db": float(lo)}


def pitch(x, rate):
    x = x.mean(axis=1)
    n = min(len(x), 1 << 16)
    if n < 4096:
        return None
    s = np.abs(np.fft.rfft(x[:n] * np.hanning(n)))
    i = int(np.argmax(s[1:])) + 1
    a, b, c = np.log(s[i - 1:i + 2] + 1e-30)
    off = 0.5 * (a - c) / (a - 2 * b + c)
    return (i + off) * rate / n


def reverb(x, rate):
    """RT60 from the decay of 20 ms block energies (median of 5 blocks, which suppresses the isolated
    repeated buffers the Wine capture path sometimes inserts), fitted from -5 to -25 dB below the peak
    block and extrapolated to 60 dB; plus total energy of the render."""
    e = (x ** 2).sum(axis=1)
    m = np.nonzero(np.abs(x).max(axis=1) > 1e-5)[0]
    if len(m) == 0:
        return {"rt60": 0.0, "energy_db": -200.0}
    e = e[m[0]:m[-1] + 1]
    total = e.sum()
    n = max(1, int(0.02 * rate))
    lv = np.array([10 * np.log10(e[i:i + n].mean() + 1e-30) for i in range(0, len(e) - n + 1, n)])
    lv = np.array([np.median(lv[max(0, i - 2):i + 3]) for i in range(len(lv))])
    k = int(np.argmax(lv))
    t = (np.arange(len(lv)) - k) * n / rate
    rel = lv - lv[k]
    sel = (np.arange(len(lv)) > k) & (rel <= -5) & (rel >= -25)
    # stop at the first block that reaches -25 dB so the capture noise floor is excluded
    end = np.nonzero((np.arange(len(lv)) > k) & (rel < -25))[0]
    if len(end):
        sel &= np.arange(len(lv)) < end[0]
    if sel.sum() < 3:
        rt = 0.0
    else:
        slope = np.polyfit(t[sel], rel[sel], 1)[0]
        rt = float(-60 / slope) if slope < 0 else 0.0
    return {"rt60": rt, "energy_db": float(10 * np.log10(total / rate + 1e-30))}


def metrics(d):
    out = {}
    get = lambda s: load("%s/%s.wav" % (d, s))
    rate, ref = get("pan0")
    ref_act = active(ref, rate)
    ref_db = rms_db(ref_act).mean()
    for s in LEVEL:
        r, x = get(s)
        a = active(x, r)
        out[s] = {"L_db": float(rms_db(a)[0] - ref_db), "R_db": float(rms_db(a)[1] - ref_db)} if len(a) else {"L_db": -200.0, "R_db": -200.0}
    for s in FILTER:
        r, x = get(s)
        out[s].update(transfer(active(x, r), ref_act, rate) or {})
    r, ref44 = get("pan0_44")
    ref44_act = active(ref44, r)
    for s in FILTER44:
        r, x = get(s)
        out[s] = transfer(active(x, r), ref44_act, r) or {}
    r, x = get("dop0")
    f0 = pitch(active(x, r), r)
    for s in DOPPLER:
        r, x = get(s)
        out[s] = {"ratio": pitch(active(x, r), r) / f0}
    r, burst = get("room3dry")
    for s in ROOMS:
        r, x = get(s)
        out[s] = reverb(x, r)
    # Dry burst energy reference: the swg3 scene is the same burst with wet 0 (dry only).
    r, dry = get("swg3")
    dry_db = reverb(dry, r)["energy_db"]
    # Reverb colour: wet spectrum over the dry burst spectrum, 2-4 kHz band minus 250-500 Hz band
    # (the damping filter's high-frequency loss).
    def band(x, r, lo, hi):
        m = np.nonzero(np.abs(x).max(axis=1) > 1e-5)[0]
        if len(m) == 0:
            return None
        f, p = psd(x[m[0]:], r, 1024)
        return p[(f >= lo) & (f < hi)].mean()
    dry_lo, dry_hi = band(dry, r, 250, 500), band(dry, r, 2000, 4000)
    for s in ROOMS:
        out[s]["wet_db"] = out[s]["energy_db"] - dry_db
        r, x = get(s)
        lo, hi = band(x, r, 250, 500), band(x, r, 2000, 4000)
        if lo and hi and lo > 0 and hi > 0:
            out[s]["tilt_db"] = float(10 * np.log10(hi / dry_hi) - 10 * np.log10(lo / dry_lo))
    return out


def main():
    a, b = sys.argv[1], sys.argv[2]
    ma, mb = metrics(a), metrics(b)
    rows, bad = [], 0

    def row(scene, metric, va, vb, ok):
        nonlocal bad
        bad += 0 if ok else 1
        rows.append((scene, metric, va, vb, "ok" if ok else "FAIL"))

    for s in LEVEL:
        for ch in ("L_db", "R_db"):
            va, vb = ma[s][ch], mb[s][ch]
            ok = abs(va - vb) <= TOL["level_db"] or (va < -60 and vb < -60)
            row(s, ch, va, vb, ok)
    for s in FILTER + FILTER44:
        if "cutoff_hz" in ma[s] and "cutoff_hz" in mb[s]:
            ca, cb = ma[s]["cutoff_hz"], mb[s]["cutoff_hz"]
            row(s, "cutoff_hz", ca, cb, abs(ca - cb) <= TOL["cutoff_rel"] * ca or (ca >= 9000 and cb >= 9000))
            row(s, "g4k_db", ma[s]["g4k_db"], mb[s]["g4k_db"], abs(ma[s]["g4k_db"] - mb[s]["g4k_db"]) <= TOL["g4k_db"])
    for s in DOPPLER:
        va, vb = ma[s]["ratio"], mb[s]["ratio"]
        row(s, "pitch", va, vb, abs(va - vb) <= TOL["pitch_rel"] * va)
    for s in ROOMS:
        ra, rb = ma[s]["rt60"], mb[s]["rt60"]
        silent_a, silent_b = ma[s]["wet_db"] < -60, mb[s]["wet_db"] < -60
        if silent_a or silent_b:
            row(s, "wet_db", ma[s]["wet_db"], mb[s]["wet_db"], silent_a == silent_b)
            continue
        row(s, "rt60", ra, rb, abs(ra - rb) <= TOL["rt60_rel"] * ra)
        row(s, "wet_db", ma[s]["wet_db"], mb[s]["wet_db"], abs(ma[s]["wet_db"] - mb[s]["wet_db"]) <= TOL["wet_db"])
        if "tilt_db" in ma[s] and "tilt_db" in mb[s] and s != "room3dry":
            row(s, "tilt_db", ma[s]["tilt_db"], mb[s]["tilt_db"], abs(ma[s]["tilt_db"] - mb[s]["tilt_db"]) <= TOL["tilt_db"])
    print("%-10s %-10s %10s %10s  %s" % ("scene", "metric", "miles", "gameaudio", ""))
    for s, m, va, vb, st in rows:
        print("%-10s %-10s %10.4g %10.4g  %s" % (s, m, va, vb, st))
    print("%d of %d out of tolerance" % (bad, len(rows)))
    if "--json" in sys.argv:
        json.dump({"miles": ma, "gameaudio": mb, "tolerances": TOL, "rows": rows},
                  open(sys.argv[sys.argv.index("--json") + 1], "w"), indent=1)
    return 1 if bad else 0


# ---- Speaker configurations (MSS_MC_SPEC) ----
# Miles captures: tests/mileslab/run_mc.sh (one discrete channel per speaker, Wine 22050 Hz, ALSA channel order;
# <scene>.txt holds Wine's "map <logical> <mask> <alsa>" lines). GameAudio renders: parity_render with spec=.
# 8.1 (9 channels) is left out: Wine's 9-channel map loses FL (it measures 7 dB low in every 8.1 capture), so 8.1
# rests on the positioner grid (gen_speaker_tables.py) and the rules shared with 6.1/7.1.
MC_SKIP = ("s81_",)


def gaps(x, run=20):
    """Frames inside Wine underruns: runs of >= run frames where every channel is exactly 0. Wine 11 inserts
    220-frame silent periods into 5+-channel captures (and skips that much data), so mc metrics skip them."""
    z = np.all(x == 0, axis=1)
    bad = np.zeros(len(x), bool)
    i = 0
    while i < len(z):
        if z[i]:
            j = i
            while j < len(z) and z[j]:
                j += 1
            if j - i >= run:
                bad[i:j] = True
            i = j
        else:
            i += 1
    return bad


def mc_active(x, rate):
    """Steady window on the gap-free audio: onset + 0.1 s, 0.6 s long."""
    return active(x[~gaps(x)], rate, 0.1, 0.6)


def mc_blocks(x, rate, ms=10, total=250):
    """Reverb: per-channel energy of 10 ms blocks over the first 250 ms after onset; blocks touching a gap are
    marked invalid."""
    bad = gaps(x)
    onset = np.nonzero(np.abs(x).max(axis=1) > 1e-5)[0][0]
    b = int(rate * ms / 1000)
    e = np.array([(x[onset + k * b:onset + (k + 1) * b] ** 2).mean(axis=0) for k in range(total // ms)])
    ok = np.array([not bad[onset + k * b:onset + (k + 1) * b].any() for k in range(total // ms)])
    return e, ok


def logical_order(txt, channels):
    order = [None] * channels
    for line in open(txt):
        f = line.split()
        if f and f[0] == "map":
            lc, al = int(f[1]), int(f[3])
            if lc < channels:
                order[lc] = al if al >= 0 else None
    free = [c for c in range(channels) if c not in order]
    return [o if o is not None else free.pop(0) for o in order] if any(o is not None for o in order) else list(range(channels))


def band_db(x, rate, edges=(250, 500, 1000, 2000, 4000, 8000)):
    f, p = psd(x[:, None], rate, 2048)
    return np.array([10 * np.log10(p[(f >= edges[i]) & (f < edges[i + 1])].mean() + 1e-30) for i in range(len(edges) - 1)])


def lr_lag_ms(x, rate):
    a, b = x[:, 0] - x[:, 0].mean(), x[:, 1] - x[:, 1].mean()
    n = min(len(a), int(rate * 0.5))
    m = int(rate * 0.004)
    cc = [np.dot(a[m:n - m], b[m + k:n - m + k]) for k in range(-m, m)]
    k = int(np.argmax(np.abs(cc))) - m
    return 1000.0 * k / rate, float(np.sign(cc[k + m]))


def mc_main():
    i = sys.argv.index("--mc")
    scenes, da, db = sys.argv[i + 1], sys.argv[i + 2], sys.argv[i + 3]
    rows, bad = [], 0

    def row(scene, metric, va, vb, ok):
        nonlocal bad
        bad += 0 if ok else 1
        rows.append((scene, metric, float(va), float(vb), "ok" if ok else "FAIL"))

    # Levels are relative to each renderer's own 2D stereo scene (st_2d, unity gain), as the stereo checks are
    # relative to pan0: the 48 kHz render keeps the 22050 Hz bus band (10.4 kHz), the Wine capture all 11 kHz.
    refs = {}
    for d in (da, db):
        r, x = load("%s/st_2d.wav" % d)
        refs[d] = rms_db(mc_active(x, r))[0]
    tone_ref = 20 * np.log10(0.25 / np.sqrt(2))   # stereo sources (st2d) carry a 3 kHz sine on the right
    for line in open(scenes):
        f = line.split()
        if not f or f[0].startswith("#") or f[0].startswith(MC_SKIP) or "click" in f[0]:
            continue
        name = f[0]
        ra, xa = load("%s/%s.wav" % (da, name))
        rb, xb = load("%s/%s.wav" % (db, name))
        n = xb.shape[1]
        if xa.shape[1] != n:
            row(name, "channels", xa.shape[1], n, False)
            continue
        xa = xa[:, logical_order("%s/%s.txt" % (da, name), n)]
        if "room" in name:
            # Reverb only (dry 0): early reverb energy per speaker, Miles over GameAudio on the same 10 ms blocks.
            (ea, ok), (eb, _) = mc_blocks(xa, ra), mc_blocks(xb, rb)
            d = 10 * np.log10(ea[ok] / eb[ok]).mean(axis=0)
            for c in range(n):
                row(name, "wet%d_db" % c, d[c], 0.0, abs(d[c]) <= TOL["wet_db"])
            continue
        la, lb = rms_db(mc_active(xa, ra)) - refs[da], rms_db(mc_active(xb, rb)) - refs[db]
        if "st2d" in name and n > 1:
            la[1] += refs[da] - tone_ref
            lb[1] += refs[db] - tone_ref
        for c in range(n):
            row(name, "ch%d_db" % c, la[c], lb[c], abs(la[c] - lb[c]) <= TOL["level_db"] or (la[c] < -60 and lb[c] < -60))
        if name in ("ds_a180", "ds_2d"):
            # Dolby Surround: BC rides on L and R in opposite phase, delayed against the front speakers.
            (ta, sa), (tb, sb) = lr_lag_ms(mc_active(xa, ra), ra), lr_lag_ms(mc_active(xb, rb), rb)
            # (ds_2d has FL = FR = BC, so the L/R correlation has equal peaks at +lag (negative) and -lag
            # (positive): compare lag x sign, which is the same for either peak.)
            if name == "ds_2d":
                ta, tb, sa, sb = ta * sa, tb * sb, 1, 1
            row(name, "bc_lag_ms", ta, tb, abs(ta - tb) <= 0.1 and sa == sb)
        if name.startswith("hp_a") and min(la[0], la[1]) > -40:
            # Headphones: no HRTF. Both ears carry the same spectrum (band levels L - R spread) in both renders.
            for x, r, tag in ((mc_active(xa, ra), ra, "miles"), (mc_active(xb, rb), rb, "gameaudio")):
                d = band_db(x[:, 0], r) - band_db(x[:, 1], r)
                rows.append((name, "hrtf_spread_db_" + tag, float(d.max() - d.min()), 0.0, "ok" if d.max() - d.min() <= 0.3 else "FAIL"))
                bad += 0 if d.max() - d.min() <= 0.3 else 1
    print("%-14s %-22s %10s %10s  %s" % ("scene", "metric", "miles", "gameaudio", ""))
    for s, m, va, vb, st in rows:
        print("%-14s %-22s %10.4g %10.4g  %s" % (s, m, va, vb, st))
    print("%d of %d out of tolerance" % (bad, len(rows)))
    if "--json" in sys.argv:
        json.dump({"tolerances": TOL, "rows": rows}, open(sys.argv[sys.argv.index("--json") + 1], "w"), indent=1)
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(mc_main() if "--mc" in sys.argv else main())
