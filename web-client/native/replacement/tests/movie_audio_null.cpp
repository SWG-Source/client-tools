// Test-only movie audio stream (MovieAudioStream.cpp hooks) for host/node runs:
// accepts and counts PCM like a muted device, keeps waveOut's 128-block queue
// limit, and never touches a sound device (no sound on the host speakers).
#include <cstdio>
extern "C"
{
    struct NullStream { int rate, channels, queued; long long samples; bool paused; };
    static NullStream s_stream;
    long long swg_movie_audio_null_samples() { return s_stream.samples; }
    void *swg_movie_audio_open(int rate, int channels) { s_stream = NullStream{rate, channels, 0, 0, false}; return &s_stream; }
    int swg_movie_audio_write(void *s, const short *, int count)
    {
        NullStream &n = *static_cast<NullStream *>(s);
        n.samples += count;
        return 1;
    }
    void swg_movie_audio_pause(void *s, int paused) { static_cast<NullStream *>(s)->paused = paused != 0; }
    void swg_movie_audio_reset(void *) {}
    void swg_movie_audio_close(void *) {}
}
