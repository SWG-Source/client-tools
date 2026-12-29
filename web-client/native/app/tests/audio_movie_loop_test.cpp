// AV-09 (wasm64): a looping movie must wrap like Bink. Native Bink (genuine, via the bridge) wraps the
// frame counter with its soundtrack still queued and its timeline continuous. The FFmpeg player used to reset the
// output at every wrap (cutting the queued tail, a gap at each loop) and restart its clock at the tick that noticed the
// wrap (dropping the frames already due). Includes the tree's MoviePlayer.cpp (Player internals drive the clock), links
// its MovieDecoder.cpp and FFmpeg; the PCM sink records instead of playing. Movie: an sku0 .bik read in place.
#include "MoviePlayer.cpp"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <string>
static int checks = 0, failures = 0;
static void check(bool ok, const char *what, double v = 0) { ++checks; failures += ok ? 0 : 1; printf("%s %s (%g)\n", ok ? "ok  " : "FAIL", what, v); }
struct Sink { int resets; long long samples; };
static Sink *g_sink = 0;
extern "C" void *swg_movie_audio_open(int, int) { g_sink = new Sink(); return g_sink; }
extern "C" int swg_movie_audio_write(void *p, const short *, int count) { static_cast<Sink *>(p)->samples += count; return 1; }
extern "C" void swg_movie_audio_pause(void *, int) {}
extern "C" void swg_movie_audio_reset(void *p) { ++static_cast<Sink *>(p)->resets; }
extern "C" void swg_movie_audio_close(void *p) { delete static_cast<Sink *>(p); g_sink = 0; }
struct Fixture { FILE *file; long long base; };
static int readAt(void *ctx, int pos, unsigned char *out, int bytes)
{
    Fixture &f = *static_cast<Fixture *>(ctx);
    if (fseeko(f.file, f.base + pos, SEEK_SET)) return 0;
    return static_cast<int>(fread(out, 1, bytes, f.file));
}
static long long g_count = 0;
static void countAudio(void *, const short *, int count) { if (count > 0 && count <= 4096) g_count += count; }
static Movie::Clock::duration secs(double s) { return std::chrono::duration_cast<Movie::Clock::duration>(std::chrono::duration<double>(s)); }
int main(int argc, char **argv)
{
    if (argc < 4) { printf("usage: tre offset size\n"); return 2; }
    Fixture fx = { fopen(argv[1], "rb"), atoll(argv[2]) };
    if (!fx.file) { printf("cannot open %s\n", argv[1]); return 2; }
    Movie::Source src = { &fx, atoi(argv[3]), readAt };
    Movie::Info info = {};
    // Reference: samples per frame prefix (frames 0..2) and the whole movie.
    Movie::Decoder *d = Movie::open(src, info);
    if (!d) { printf("decoder open failed\n"); return 2; }
    long long first3 = 0;
    for (int n = 0; n < info.frames; ++n) { Movie::next(d, countAudio, 0); if (n == 2) first3 = g_count; }
    long long const whole = g_count;
    Movie::close(d);
    printf("movie: %d frames, %.4f s/frame, %d Hz x%d, %lld samples\n", info.frames, info.secondsPerFrame, info.sampleRate, info.channels, whole);
    Movie::Player *p = Movie::create(src, info);
    check(p && g_sink, "player with a PCM sink");
    if (!p || !g_sink) return 1;
    int loops = 0; bool changed = false;
    double const spf = info.secondsPerFrame;
    // Fast-forward to the last frame: each update is made due exactly up to frame T = min(frames + 4, N) (elapsed in
    // [(T-1)spf, T*spf)), so the player stops on the last frame without wrapping.
    while (p->frames < info.frames && loops == 0)
    {
        int const target = p->frames + 4 < info.frames ? p->frames + 4 : info.frames;
        p->start = Movie::Clock::now() - secs((target - 0.5) * spf);
        Movie::update(p, true, loops, changed);
    }
    check(loops == 0 && g_sink->samples == whole, "every frame and its PCM shown once before the wrap", double(g_sink->samples - whole));
    // The game ticks 2.5 frames after the loop point: frames 0, 1 and 2 of the next pass are already due.
    p->start = Movie::Clock::now() - secs((info.frames + 2.5) * spf);
    int const resetsBefore = g_sink->resets;
    Movie::update(p, true, loops, changed);
    check(loops == 1, "wrap counted", loops);
    check(g_sink->resets == resetsBefore, "queued soundtrack kept at the wrap (no output reset)", g_sink->resets - resetsBefore);
    check(p->frames == 3, "timeline continues through the wrap: frames 0..2 of the next pass due at once", p->frames);
    check(g_sink->samples == whole + first3, "soundtrack continues with frames 0..2 right after the tail", double(g_sink->samples - whole - first3));
    Movie::destroy(p);
    printf("audio_movie_loop_test: %d checks, %d failures\n", checks, failures);
    return failures ? 1 : 0;
}
