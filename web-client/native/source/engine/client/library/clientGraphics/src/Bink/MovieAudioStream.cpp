// Movie audio through the game's own mixer (miniaudio clientAudio port), for
// builds without waveOut (wasm) and for the miniaudio x64 build.
// The mixer side implements the C entry points below (see the movie stream
// contract in MovieAudio.h). They are weak: if the audio library does not
// provide the first five, openOutput fails and the movie plays silently, exactly as
// Heron's player does when waveOutOpen fails.
#include "MovieAudio.h"

#if defined(_MSC_VER)
#define SWG_MOVIE_AUDIO_HOOK // MSVC: the audio library must define all six
#else
#define SWG_MOVIE_AUDIO_HOOK __attribute__((weak))
#endif

extern "C"
{
    void *swg_movie_audio_open(int sampleRate, int channels) SWG_MOVIE_AUDIO_HOOK;
    int swg_movie_audio_write(void *stream, const short *pcm, int count) SWG_MOVIE_AUDIO_HOOK;
    void swg_movie_audio_pause(void *stream, int paused) SWG_MOVIE_AUDIO_HOOK;
    void swg_movie_audio_reset(void *stream) SWG_MOVIE_AUDIO_HOOK;
    void swg_movie_audio_close(void *stream) SWG_MOVIE_AUDIO_HOOK;
    void swg_movie_audio_sync(void *stream, long long frame) SWG_MOVIE_AUDIO_HOOK; // optional
}

namespace Movie
{
    struct Output;

    Output *openOutput(int sampleRate, int channels)
    {
        if (!swg_movie_audio_open || !swg_movie_audio_write || !swg_movie_audio_pause ||
            !swg_movie_audio_reset || !swg_movie_audio_close)
            return nullptr;
        return static_cast<Output *>(swg_movie_audio_open(sampleRate, channels));
    }

    bool write(Output *o, const short *pcm, int count)
    {
        return o && count > 0 && count <= 4096 && swg_movie_audio_write(o, pcm, count) != 0;
    }

    void pauseOutput(Output *o) { if (o) swg_movie_audio_pause(o, 1); }
    void restartOutput(Output *o) { if (o) swg_movie_audio_pause(o, 0); }
    void resetOutput(Output *o) { if (o) swg_movie_audio_reset(o); }
    void closeOutput(Output *o) { if (o) swg_movie_audio_close(o); }
#if defined(_MSC_VER)
    void syncOutput(Output *o, long long frame) { if (o) swg_movie_audio_sync(o, frame); }
#else
    void syncOutput(Output *o, long long frame) { if (o && swg_movie_audio_sync) swg_movie_audio_sync(o, frame); }
#endif
}
