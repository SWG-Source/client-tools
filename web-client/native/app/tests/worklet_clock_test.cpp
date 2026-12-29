// CLOCK lane: sound must advance at real speed (1.00x) on the shipped browser device: wasm64, main on a pthread, a real
// AudioWorklet. The keeper (AV-06/AV-07) must render only while the device does not. Before the fix the worklet stored an
// unwritten time stamp (no performance object there), so the keeper mixed beside the running device: about 2x speed.
// Speed = source samples consumed / real time, taken between changes of the voice position. Driven by worklet_clock_test.mjs.
#include "GameAudio.cpp"
#include <cstdio>
#include <cmath>
#include <vector>
static int checks = 0, failures = 0;
static double now() { timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec + t.tv_nsec / 1e9; }
static void nap(double s) { timespec t; t.tv_sec = time_t(s); t.tv_nsec = long((s - double(t.tv_sec)) * 1e9); nanosleep(&t, nullptr); }
static void check(bool ok, const char *what, double v)
{
    ++checks; failures += ok ? 0 : 1;
    printf("%s %s: %.4f\n", ok ? "ok  " : "BAD ", what, v);
}
static unsigned const rate = 22050;
static std::vector<unsigned char> wav(double seconds)
{
    unsigned const n = unsigned(rate * seconds);
    std::vector<unsigned char> w(44 + n * 2);
    auto put32 = [&](size_t at, unsigned v) { for (int i = 0; i < 4; ++i) w[at + i] = (v >> (8*i)) & 255; };
    auto put16 = [&](size_t at, unsigned v) { w[at] = v & 255; w[at + 1] = (v >> 8) & 255; };
    memcpy(&w[0], "RIFF", 4); put32(4, 36 + n * 2); memcpy(&w[8], "WAVEfmt ", 8); put32(16, 16); put16(20, 1); put16(22, 1);
    put32(24, rate); put32(28, rate * 2); put16(32, 2); put16(34, 16); memcpy(&w[36], "data", 4); put32(40, n * 2);
    for (unsigned i = 0; i < n; ++i) put16(44 + 2*i, unsigned(short(8000 * sin(i * 0.05))) & 0xffff);
    return w;
}
static double position(HSAMPLE s) { Guard g; return s->cursor / rate; }
// Play for seconds at fps service() calls a second; returns source seconds per real second.
static double speed(HSAMPLE s, double fps, double seconds)
{
    double const start = now();
    double t0 = 0, p0 = 0, t1 = 0, p1 = 0, last = position(s);
    int edges = 0;
    while (now() - start < seconds)
    {
        nap(1 / fps);
        GameAudio::service();
        double const p = position(s), t = now();
        if (p != last) { if (!edges++) { t0 = t; p0 = p; } t1 = t; p1 = p; last = p; }
    }
    return edges > 1 ? (p1 - p0) / (t1 - t0) : 0;
}
static int ends = 0;
static void __stdcall onEnd(GameVoice *) { ++ends; }
int main()
{
    HDIGDRIVER d = GameAudio::start(false, MSS_MC_STEREO);
    check(d != nullptr && GameAudio::web != nullptr, "AudioWorklet device open", d != nullptr);
    if (!d) { printf("RESULT worklet_clock_test: %d checks, %d failures\n", checks, failures); return 1; }
    std::vector<unsigned char> const music = wav(300);
    HSAMPLE s = AIL_allocate_sample_handle(d);
    AIL_set_named_sample_file(s, "music.wav", music.data(), unsigned(music.size()), 0);
    AIL_start_sample(s);
    auto expect = [&](double fps, double seconds, const char *what)
    {
        double const v = speed(s, fps, seconds);
        check(fabs(v - 1) < 0.01, what, v);
    };
    printf("PHASE suspended\n");
    expect(144, 5, "before unlock, 144 frames/s: speed");
    expect(4, 5, "before unlock, 4 frames/s: speed");
    printf("PHASE unlock\n");
    double const wait = now();
    while (now() - wait < 3) { nap(0.02); GameAudio::service(); }
    printf("PHASE running\n");
    expect(144, 6, "after unlock, 144 frames/s: speed");
    expect(30, 6, "after unlock, 30 frames/s: speed");
    expect(4, 6, "after unlock, 4 frames/s: speed");
    double const p = position(s), t = now();
    nap(3);   // the game thread stalls, the device plays on
    GameAudio::service();
    double const stalled = (position(s) - p) / (now() - t);
    check(fabs(stalled - 1) < 0.01, "across a 3 s game-thread stall: speed", stalled);
    expect(60, 6, "after the stall, 60 frames/s: speed");
    // A movie soundtrack drains at its own rate.
    void *movie = swg_movie_audio_open(rate, 2);
    std::vector<short> const pcm(4000);
    for (int i = 0; i < 100; ++i) swg_movie_audio_write(movie, pcm.data(), int(pcm.size()));
    auto queued = [&] { Guard g; return static_cast<GameMovieStream *>(movie)->queued / 2 / double(rate); };
    double const q = queued(), tq = now();
    while (now() - tq < 5) { nap(0.02); GameAudio::service(); }
    double const drained = (q - queued()) / (now() - tq);
    check(fabs(drained - 1) < 0.01, "movie sound, running device: speed", drained);
    swg_movie_audio_close(movie);
    // A 2 s sample ends after 2 s.
    std::vector<unsigned char> const clip = wav(2);
    AIL_set_named_sample_file(s, "clip.wav", clip.data(), unsigned(clip.size()), 0);
    AIL_register_EOS_callback(s, onEnd);
    double const te = now();
    AIL_start_sample(s);
    while (!ends && now() - te < 6) { nap(0.005); GameAudio::service(); }
    check(ends == 1 && fabs(now() - te - 2) < 0.05, "a 2 s sample ends after (s)", now() - te);
    // The browser suspends the device again: the keeper takes over within its 0.2 s and keeps real speed.
    AIL_register_EOS_callback(s, nullptr);
    AIL_set_named_sample_file(s, "music.wav", music.data(), unsigned(music.size()), 0);
    AIL_start_sample(s);
    printf("PHASE suspend\n");
    double const ts = now();
    while (now() - ts < 1.5) { nap(0.02); GameAudio::service(); }
    expect(60, 5, "device suspended again, 60 frames/s: speed");
    AIL_release_sample_handle(s);
    GameAudio::shutdown();
    printf("RESULT worklet_clock_test: %d checks, %d failures\n", checks, failures);
    return failures ? 1 : 0;
}
