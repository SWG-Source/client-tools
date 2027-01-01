// AV-06/AV-07: a browser device that is open but not rendering (AudioContext suspended until the
// first gesture) must not freeze the game's sound clock. Native plays from launch: voices advance, EOS fires on
// time, and movie PCM is consumed in real time so the soundtrack stays on the picture's wall clock. Here the
// offline mixer stands in for a suspended device (it never renders by itself); GameAudio.cpp builds that expose the
// keeper (GAMEAUDIO_KEEPER) get mixer->keeper set as a real open device would. Nothing is played anywhere.
#include "GameAudio.cpp"
#include <chrono>
#include <thread>
#include <cstdio>
#include <vector>
static int checks = 0, failures = 0;
static void check(bool ok, const char *what, double v = 0)
{
    ++checks; failures += ok ? 0 : 1;
    printf("%s %s (%.6g)\n", ok ? "ok  " : "FAIL", what, v);
}
static int eosCount = 0;
static void __stdcall onEnd(GameVoice *) { ++eosCount; }
static std::vector<unsigned char> wav(unsigned rate, double seconds)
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
static void sleepMs(int ms) { std::this_thread::sleep_for(std::chrono::milliseconds(ms)); }
int main()
{
    HDIGDRIVER d = GameAudio::start(true);
    check(d != nullptr, "mixer open (stands in for a suspended device)");
#ifdef GAMEAUDIO_KEEPER
    mixer->keeper = true; mixer->keeperFrom = ticksNow();
#endif
    // 1. A 0.4 s sample started while suspended finishes and raises EOS through service() within ~0.4 s + stall.
    std::vector<unsigned char> clip = wav(22050, 0.4);
    HSAMPLE s = AIL_allocate_sample_handle(d);
    AIL_set_named_sample_file(s, "clip.wav", clip.data(), unsigned(clip.size()), 0);
    AIL_register_EOS_callback(s, onEnd);
    AIL_start_sample(s);
    for (int i = 0; i < 20; ++i) { sleepMs(25); GameAudio::service(); }   // 0.5 s: still inside 0.4 s + 0.2 s stall?
    for (int i = 0; i < 12; ++i) { sleepMs(25); GameAudio::service(); }   // 0.8 s total, game ticking at 40 Hz
    check(eosCount == 1, "EOS raised once by 0.8 s while the device is suspended", eosCount);
    check(AIL_sample_status(s) == SMP_DONE, "sample is done, not stuck playing", AIL_sample_status(s));
    // 2. A looping voice keeps its position in real time (no frozen clock, no burst later).
    eosCount = 0;
    std::vector<unsigned char> loop = wav(22050, 10);
    AIL_set_named_sample_file(s, "loop.wav", loop.data(), unsigned(loop.size()), 0);
    AIL_start_sample(s);
    auto t0 = std::chrono::steady_clock::now();
    for (int i = 0; i < 40; ++i) { sleepMs(25); GameAudio::service(); }
    double const wall = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
    int total = 0, cur = 0; AIL_sample_ms_position(s, &total, &cur);
    check(fabs(cur / 1000.0 - wall) < 0.25, "voice position follows wall time while suspended (s)", cur / 1000.0 - wall);
    AIL_stop_sample(s);
    // 3. Movie PCM written while suspended is consumed at the movie rate (Heron's queue would otherwise fill and
    //    play seconds late after unlock).
    void *movie = swg_movie_audio_open(22050, 2);
    std::vector<short> pcm(22050 * 2);   // 1 s
    for (size_t i = 0; i < pcm.size(); ++i) pcm[i] = short(4000 * sin(i * 0.01));
    GameMovieStream *m = static_cast<GameMovieStream *>(movie);
    t0 = std::chrono::steady_clock::now();
    for (int k = 0; k < 2; ++k) for (int off = 0; off < 22050 * 2; off += 4096)
        swg_movie_audio_write(movie, pcm.data() + off, 22050 * 2 - off < 4096 ? 22050 * 2 - off : 4096);   // 2 s queued
    for (int i = 0; i < 40; ++i) { sleepMs(25); GameAudio::service(); }
    double const wall2 = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
    double queued;
    { Guard g; queued = m->queued / 2 / 22050.0; }
    check(fabs((2.0 - queued) - wall2) < 0.25, "movie queue drains at the movie rate while suspended (s)", (2.0 - queued) - wall2);
    swg_movie_audio_close(movie);
    // 4. A rendering device owns the clock: right after a device callback, service() renders nothing.
    std::vector<unsigned char> clip2 = wav(22050, 5);
    AIL_set_named_sample_file(s, "clip2.wav", clip2.data(), unsigned(clip2.size()), 0);
    AIL_start_sample(s);
    float out[128 * 2];
    double before = s->cursor;
    for (int i = 0; i < 10; ++i) { render(out, 128); GameAudio::service(); }   // a running device, 10 quanta
    double const perQuanta = (s->cursor - before) / 10;
    check(perQuanta > 0 && perQuanta < 128.0 * 22050 / 48000 + 64, "running device: service() adds no frames of its own (frames/quantum)", perQuanta);
    AIL_release_sample_handle(s);
    GameAudio::shutdown();
    printf("audio_suspended_clock_test: %d checks, %d failures\n", checks, failures);
    return failures ? 1 : 0;
}
