// AV-10/AV-11: native Bink plays its soundtrack as a Miles 2D sample on the 22050 Hz digital driver,
// so movie audio is mixed exactly like any 2D sample at its rate: resampled onto the 22050 Hz bus (a 44.1 kHz track
// keeps no content above the bus Nyquist; what the sample resampler folds, it folds for game sounds too), a stereo
// track on FL/FR and a mono track on every speaker by the 2D mono rule. The wasm movie stream must render like a 2D
// GameAudio voice playing the same PCM. Offline mixer (nothing played). Includes GameAudio.cpp.
#include "GameAudio.cpp"
#include <cstdio>
#include <vector>
static int checks = 0, failures = 0;
static void check(bool ok, const char *what, double v = 0) { ++checks; failures += ok ? 0 : 1; printf("%s %s (%.6g)\n", ok ? "ok  " : "FAIL", what, v); }
static std::vector<short> tone(double hz, int rate, int channels, int frames, double ampL, double ampR)
{
    std::vector<short> s(size_t(frames) * channels);
    for (int i = 0; i < frames; ++i)
        for (int c = 0; c < channels; ++c)
            s[size_t(i) * channels + c] = short(lrint(32767 * (c ? ampR : ampL) * sin(2 * pi * hz * i / rate)));
    return s;
}
static std::vector<float> render(int frames)
{
    std::vector<float> pcm(size_t(frames) * GameAudio::channels());
    GameAudio::mix(pcm.data(), unsigned(frames));
    return pcm;
}
static std::vector<float> asMovie(int spec, int rate, int channels, const std::vector<short> &s, int frames)
{
    GameAudio::start(true, spec);
    void *m = swg_movie_audio_open(rate, channels);
    for (size_t at = 0; at < s.size(); at += 4096)
        swg_movie_audio_write(m, s.data() + at, int(s.size() - at < 4096 ? s.size() - at : 4096));
    std::vector<float> out = render(frames);
    swg_movie_audio_close(m);
    GameAudio::shutdown();
    return out;
}
static std::vector<float> asVoice(int spec, int rate, int channels, const std::vector<short> &s, int frames)
{
    GameAudio::start(true, spec);
    std::vector<unsigned char> w(44 + s.size() * 2);
    auto put32 = [&](size_t at, unsigned v) { for (int i = 0; i < 4; ++i) w[at + i] = (v >> (8*i)) & 255; };
    memcpy(&w[0], "RIFF", 4); put32(4, unsigned(36 + s.size() * 2)); memcpy(&w[8], "WAVEfmt ", 8); put32(16, 16); w[20] = 1; w[22] = uint8_t(channels);
    put32(24, unsigned(rate)); put32(28, unsigned(rate * channels * 2)); w[32] = uint8_t(channels * 2); w[34] = 16; memcpy(&w[36], "data", 4); put32(40, unsigned(s.size() * 2));
    memcpy(&w[44], s.data(), s.size() * 2);
    HSAMPLE v = AIL_allocate_sample_handle(mixer);
    AIL_set_named_sample_file(v, "t.wav", w.data(), unsigned(w.size()), 0);
    AIL_start_sample(v);
    std::vector<float> out = render(frames);
    AIL_release_sample_handle(v);
    GameAudio::shutdown();
    return out;
}
static void compare(const char *name, int spec, int rate, int channels, double hz, double ampL, double ampR, bool wantBeyondFront)
{
    int const frames = 9600;
    std::vector<short> s = tone(hz, rate, channels, rate / 2, ampL, ampR);
    std::vector<float> mv = asMovie(spec, rate, channels, s, frames), vv = asVoice(spec, rate, channels, s, frames);
    int const ch = int(mv.size() / frames);
    double diff = 0, level = 0; int speakersOn = 0;
    for (int c = 0; c < ch; ++c)
    {
        double d = 0, l = 0;
        for (int i = 480; i < frames; ++i) { double const e = mv[size_t(i)*ch + c] - vv[size_t(i)*ch + c]; d += e*e; l += double(vv[size_t(i)*ch + c]) * vv[size_t(i)*ch + c]; }
        d = sqrt(d / (frames - 480)); l = sqrt(l / (frames - 480));
        double m = 0; for (int i = 480; i < frames; ++i) m += double(mv[size_t(i)*ch + c]) * mv[size_t(i)*ch + c];
        m = sqrt(m / (frames - 480));
        printf("  %s ch%d: movie %.4f voice %.4f diff-rms %.2g\n", name, c, m, l, d);
        diff = fmax(diff, d); level = fmax(level, l); speakersOn += m > 0.01;
    }
    char what[160];
    snprintf(what, sizeof what, "%s: movie output equals a 2D voice of the same PCM (worst channel diff RMS)", name);
    check(level > 0.01 && diff < 1e-3, what, diff);
    if (wantBeyondFront) { snprintf(what, sizeof what, "%s: reaches more than FL/FR", name); check(speakersOn > 2, what, speakersOn); }
}
int main()
{
    compare("44.1 kHz stereo 15 kHz tone, stereo", MSS_MC_STEREO, 44100, 2, 15000, 0.5, 0.5, false);
    compare("44.1 kHz stereo 1 kHz tone, stereo", MSS_MC_STEREO, 44100, 2, 1000, 0.5, 0.25, false);
    compare("22.05 kHz mono 500 Hz tone, 5.1", MSS_MC_51_DISCRETE, 22050, 1, 500, 0.5, 0.5, true);
    compare("44.1 kHz stereo 1 kHz tone, 5.1", MSS_MC_51_DISCRETE, 44100, 2, 1000, 0.5, 0.25, false);
    printf("audio_movie_bus_test: %d checks, %d failures\n", checks, failures);
    return failures ? 1 : 0;
}
