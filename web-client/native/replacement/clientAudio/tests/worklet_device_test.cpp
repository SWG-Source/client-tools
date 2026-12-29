// Browser test of GameAudio's AudioWorklet device (SWG_WEB_AUDIO_WORKLET) with main() on a pthread, as the
// shipped client runs (-sPROXY_TO_PTHREAD). Plays a 1 kHz movie-stream tone (0.5 left / 0.25 right) for the
// requested seconds; the page measures what reaches the destination. Driven by worklet_device_test.mjs.
#include "GameAudio.h"
#include <emscripten/threading.h>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <ctime>
#include <vector>

int main(int argc, char **argv)
{
    int const seconds = argc > 1 ? atoi(argv[1]) : 20;
    int const spec = argc > 2 ? int(strtol(argv[2], nullptr, 0)) : MSS_MC_STEREO;
    printf("worklet test: main on %s\n", emscripten_is_main_browser_thread() ? "the main browser thread" : "a pthread");
    timespec a, b;
    clock_gettime(CLOCK_MONOTONIC, &a);
    HDIGDRIVER driver = GameAudio::start(false, spec);
    clock_gettime(CLOCK_MONOTONIC, &b);
    if (!driver) { printf("RESULT open=0\n"); return 1; }
    printf("RESULT open=1 channels=%d speakers=0x%x latency_ms=%d open_ms=%.1f\n", GameAudio::channels(),
        GameAudio::speakers(), GameAudio::latency(), (b.tv_sec - a.tv_sec)*1e3 + (b.tv_nsec - a.tv_nsec)/1e6);
    void *movie = swg_movie_audio_open(48000, 2);
    std::vector<short> buf(4096);
    long t = 0;
    timespec start;
    clock_gettime(CLOCK_MONOTONIC, &start);
    for (;;)
    {
        timespec now;
        clock_gettime(CLOCK_MONOTONIC, &now);
        if (now.tv_sec - start.tv_sec >= seconds) break;
        // Keep about 0.5 s queued (the ring drops writes that would overflow).
        for (int k = 0; k < 6; ++k)
        {
            for (int i = 0; i < 2048; ++i, ++t)
            {
                double s = sin(2*3.14159265358979323846*1000*double(t)/48000.0);
                buf[2*i] = short(lrint(16384*s));
                buf[2*i+1] = short(lrint(8192*s));
            }
            if (!swg_movie_audio_write(movie, buf.data(), 4096)) { t -= 2048; break; }
        }
        timespec nap = {0, 40*1000*1000};
        nanosleep(&nap, nullptr);
        GameAudio::service();
    }
    printf("RESULT cpu=%d delay_ms=%d\n", GameAudio::cpu(), GameAudio::delay());
    swg_movie_audio_close(movie);
    GameAudio::shutdown();
    printf("RESULT shutdown=1\n");
    return 0;
}
