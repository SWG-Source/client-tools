// R2-AV-02 / R2-AV-06: after a game-thread stall or a suspended device, movie sound must return to the
// picture's clock. Real MoviePlayer.cpp, MovieAudioStream.cpp and GameAudio.cpp; a stub decoder with 0.75 s of audio
// lead (as the shipped movies) whose PCM carries its own frame number, so the lag is read from the content. Silent.
#include "GameAudio.cpp"
#include "Bink/MoviePlayer.cpp"
#include "Bink/MovieAudioStream.cpp"
#include <thread>
#include <cstdio>
static int checks = 0, failures = 0;
static void check(bool ok, const char *what, double v) { ++checks; failures += !ok; printf("%s %s (%.3f)\n", ok ? "ok  " : "FAIL", what, v); }
typedef std::chrono::steady_clock C;
static double secs(C::duration d) { return std::chrono::duration<double>(d).count(); }
static void nap(double s) { std::this_thread::sleep_for(std::chrono::duration<double>(s)); }
static constexpr int hz = 44100, fps = 15;
static int movieFrames = 15 * 60;
namespace Movie
{
    struct Decoder { int frame = 0; long long at = 0; };
    Decoder *open(Source, Info &i) { i.width = i.height = 16; i.frames = movieFrames; i.secondsPerFrame = 1.0 / fps; i.sampleRate = hz; i.channels = 2; return new Decoder; }
    void close(Decoder *d) { delete d; }
    bool next(Decoder *d, Samples sink, void *ctx)
    {
        if (d->frame == movieFrames) return false;
        ++d->frame;
        long long const total = (long long)movieFrames * hz / fps;
        long long end = (long long)d->frame * hz / fps + hz * 3 / 4;
        end = end < total ? end : total;
        while (d->at < end)
        {
            short s[4096]; int n = 0;
            for (; n < 4096 && d->at < end; ++d->at) { s[n++] = short(d->at & 0x7fff); s[n++] = short(d->at >> 15); }
            sink(ctx, s, n);
        }
        return true;
    }
    bool copy(Decoder *, void *, int, int) { return true; }
}
static GameMovieStream *stream(Movie::Player *p) { return reinterpret_cast<GameMovieStream *>(p->device); }
// Movie clock minus the content position at the head of the queue (s).
static double lag(Movie::Player *p)
{
    Guard g;
    GameMovieStream *m = stream(p);
    if (m->queued < 4) return 99;
    long long const idx = m->ring[m->readAt] + ((long long)m->ring[(m->readAt + 1) % GameMovieStream::capacity] << 15);
    return secs(Movie::Clock::now() - p->start) - double(idx) / hz;
}
static std::atomic<bool> running{false}, quit{false};
static void device()
{
    float out[256]; auto next = C::now();
    while (!quit)
    {
        if (running) render(out, 128);
        next += std::chrono::nanoseconds(2666667);
        if (!running) next = C::now() + std::chrono::nanoseconds(2666667);
        std::this_thread::sleep_until(next);
    }
}
static int loops = 0; static bool changed = false;
static void play(Movie::Player *p, double s, bool loop = false)
{
    for (auto t = C::now(); secs(C::now() - t) < s;) { Movie::update(p, loop, loops, changed); GameAudio::service(); nap(0.016); }
}
static Movie::Player *start() { Movie::Info i = {}; Movie::Source src = {}; return Movie::create(src, i); }
int main()
{
    HDIGDRIVER d = GameAudio::start(true); (void)d;
    mixer->keeper = true; mixer->keeperFrom = ticksNow();
    std::thread t(device);
    running = true; play(start(), 0.1);
    Movie::Player *p = start();
    play(p, 2); check(fabs(lag(p)) < 0.1, "ordinary playback: lag (s)", lag(p));
    nap(0.5); play(p, 1); check(fabs(lag(p)) < 0.1, "1 s after a 0.5 s stall", lag(p));
    nap(2); play(p, 1); check(fabs(lag(p)) < 0.1, "1 s after a 2 s stall", lag(p));
    nap(10); play(p, 1); check(fabs(lag(p)) < 0.1, "1 s after a 10 s stall", lag(p));
    Movie::pause(p, true); play(p, 1); Movie::pause(p, false); play(p, 0.5);
    check(fabs(lag(p)) < 0.1, "after a 1 s pause", lag(p));
    Movie::destroy(p);
    // R2-AV-06: the movie starts while the device is suspended.
    for (int k = 0; k < 6; ++k)
    {
        running = false; nap(0.02); GameAudio::service(); p = start();
        play(p, 1.2 + 0.03 * k); if (k == 5) nap(2.2);
        running = true; play(p, 0.5);
        check(fabs(lag(p)) < 0.05, k == 5 ? "0.5 s after unlock, with a 2.2 s stall before it" : "0.5 s after unlock", lag(p));
        Movie::destroy(p);
    }
    // A looping movie stays on its clock across the wrap.
    movieFrames = 30; p = start(); play(p, 3.2, true);
    check(fabs(lag(p)) < 0.1 && loops == 1, "looping movie, after the wrap", lag(p));
    nap(1.5); play(p, 1.0, true); check(fabs(lag(p)) < 0.1, "looping movie, 1 s after a 1.5 s stall", lag(p));
    Movie::destroy(p);
    quit = true; t.join(); GameAudio::shutdown();
    // Audio off: no mixer drains the queue, so it must stay bounded by the movie's own lead.
    movieFrames = 15 * 60; p = start(); play(p, 3);
    check(stream(p)->queued / 2 < hz * 1.2, "no audio device: queued sound (s)", double(stream(p)->queued / 2) / hz);
    Movie::destroy(p);
    printf("audio_movie_sync_test: %d checks, %d failures\n", checks, failures);
    return failures ? 1 : 0;
}
