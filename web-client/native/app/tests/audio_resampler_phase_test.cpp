// E5-419/06 regression: GameAudio's output resampler must never index kernel[phases + 1]. float(frac) rounds
// up to 1.0f for frac in [1 - 2^-25, 1), so the old p = int(float(frac) * phases) reached phases and read one row past
// the table. Includes GameAudio.cpp to reach OutputResampler::phaseOf (the helper the mixer now uses).
#include "GameAudio.cpp"
#include <cmath>
#include <cstdio>
#include <cstdint>
static int checks = 0, failures = 0;
static void check(bool ok, const char *what, double v = 0)
{
    ++checks; failures += ok ? 0 : 1;
    if (!ok || checks <= 12) printf("%s %s (%.17g)\n", ok ? "ok  " : "FAIL", what, v);
}
int main()
{
    int const P = OutputResampler::phases;
    double const edge[] = {std::nextafter(1.0, 0.0), 1.0 - std::ldexp(1.0, -25), 1.0 - std::ldexp(1.0, -26), 0.9999999999990};
    for (double f : edge)
    {
        int const old = int(float(f) * P);
        check(old == P, "old index reaches phases (the reported out-of-bounds row) at", f);
        int r0, r1; float t;
        OutputResampler::phaseOf(f, r0, r1, t);
        check(r0 == P && r1 == P && t == 0.0f, "new: row phases alone (exact position 1), no row past the table", f);
    }
    // Every other phase: same rows and blend as the old expression. Sweep the top of the range ulp by ulp plus a grid.
    uint64_t same = 0, total = 0, inside = 0;
    double f = std::nextafter(1.0, 0.0);
    for (int i = 0; i < 2000000; ++i, f = std::nextafter(f, 0.0))
    {
        int r0, r1; float t;
        OutputResampler::phaseOf(f, r0, r1, t);
        inside += (r0 >= 0 && r1 <= P && r0 <= r1);
        float const phase = float(f) * P; int const p = int(phase);
        if (p < P) { ++total; same += (r0 == p && r1 == p + 1 && t == phase - p); }
    }
    // Float-step neighbours of 1 (the doubles just below each float below 1.0f) and an even grid over [0, 1).
    float fl = std::nextafter(1.0f, 0.0f);
    for (int i = 0; i < 64; ++i, fl = std::nextafter(fl, 0.0f))
    {
        double const g = std::nextafter(double(fl), 1.0);
        int r0, r1; float t;
        OutputResampler::phaseOf(g, r0, r1, t);
        inside += (r0 >= 0 && r1 <= P && r0 <= r1);
        float const phase = float(g) * P; int const p = int(phase);
        if (p < P) { ++total; same += (r0 == p && r1 == p + 1 && t == phase - p); }
    }
    for (int i = 0; i < 1000000; ++i)
    {
        double const g = i / 1000000.0;
        int r0, r1; float t;
        OutputResampler::phaseOf(g, r0, r1, t);
        inside += (r0 >= 0 && r1 <= P && r0 <= r1);
        float const phase = float(g) * P; int const p = int(phase);
        if (p < P) { ++total; same += (r0 == p && r1 == p + 1 && t == phase - p); }
    }
    check(inside == 3000064, "3,000,064 phases: every row index within the table", double(inside));
    check(same == total && total >= 999000, "every in-range phase: same rows and blend as before (bit-identical mix)", double(total));
    printf("audio_resampler_phase_test: %d checks, %d failures\n", checks, failures);
    return failures != 0;
}
