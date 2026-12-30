// Heron's Windows movie audio (MoviePlayer.cpp, 241e882e): the default
// waveOut device, 128 blocks of 4096 samples, no callback.
#include "MovieAudio.h"
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <mmsystem.h>
#include <cstring>

namespace Movie
{
    struct Output
    {
        HWAVEOUT device = nullptr;
        // Stable storage until waveOut returns each block. No callback can outlive a movie.
        struct Block
        {
            WAVEHDR header{};
            short samples[4096];
        };
        Block *blocks = nullptr;
        static constexpr int blockCount = 128;
        int cursor = 0;
    };

    Output *openOutput(int sampleRate, int channels)
    {
        WAVEFORMATEX fmt{};
        fmt.wFormatTag = WAVE_FORMAT_PCM;
        fmt.nChannels = static_cast<WORD>(channels);
        fmt.nSamplesPerSec = sampleRate;
        fmt.wBitsPerSample = 16;
        fmt.nBlockAlign = fmt.nChannels * 2;
        fmt.nAvgBytesPerSec = fmt.nSamplesPerSec * fmt.nBlockAlign;
        HWAVEOUT device = nullptr;
        if (waveOutOpen(&device, WAVE_MAPPER, &fmt, 0, 0, CALLBACK_NULL) != MMSYSERR_NOERROR)
            return nullptr;
        Output *o = new Output;
        o->device = device;
        o->blocks = new Output::Block[Output::blockCount];
        return o;
    }

    bool write(Output *o, const short *pcm, int count)
    {
        if (!o || count <= 0 || count > 4096)
            return false;
        Output::Block &b = o->blocks[o->cursor];
        WAVEHDR &h = b.header;
        if (h.dwFlags & WHDR_INQUEUE)
            return false;
        if (!(h.dwFlags & WHDR_PREPARED))
        {
            h.lpData = reinterpret_cast<char *>(b.samples);
            h.dwBufferLength = sizeof(b.samples);
            if (waveOutPrepareHeader(o->device, &h, sizeof(h)) != MMSYSERR_NOERROR)
                return false;
        }
        std::memcpy(b.samples, pcm, count * sizeof(short));
        h.dwBufferLength = count * sizeof(short);
        if (waveOutWrite(o->device, &h, sizeof(h)) != MMSYSERR_NOERROR)
            return false;
        o->cursor = (o->cursor + 1) % Output::blockCount;
        return true;
    }

    void pauseOutput(Output *o) { if (o) waveOutPause(o->device); }
    void restartOutput(Output *o) { if (o) waveOutRestart(o->device); }
    void resetOutput(Output *o) { if (o) waveOutReset(o->device); }
    void syncOutput(Output *, long long) {}

    void closeOutput(Output *o)
    {
        if (!o)
            return;
        waveOutReset(o->device);
        for (int i = 0; i < Output::blockCount; ++i)
            if (o->blocks[i].header.dwFlags & WHDR_PREPARED)
                waveOutUnprepareHeader(o->device, &o->blocks[i].header, sizeof(WAVEHDR));
        waveOutClose(o->device);
        delete[] o->blocks;
        delete o;
    }
}
