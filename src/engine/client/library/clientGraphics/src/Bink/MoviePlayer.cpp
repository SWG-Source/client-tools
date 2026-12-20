#include "MovieDecoder.h"
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <mmsystem.h>
#include <chrono>

namespace Movie
{
    using Clock = std::chrono::steady_clock;

    struct Player
    {
        Source source;
        Info info;
        Decoder *decoder = nullptr;
        HWAVEOUT device = nullptr;
        int gain = 32768;
        int frames = 0;
        bool paused = false, ended = false, submitted = false;
        Clock::time_point start, pauseTime;

        // Stable storage until waveOut returns each block. No callback can outlive a movie.
        struct Block
        {
            WAVEHDR header{};
            short samples[4096];
        };
        Block *blocks = nullptr;
        static constexpr int blockCount = 128;
        int cursor = 0;

        void openAudio()
        {
            if (!info.channels)
                return;
            WAVEFORMATEX fmt{};
            fmt.wFormatTag = WAVE_FORMAT_PCM;
            fmt.nChannels = static_cast<WORD>(info.channels);
            fmt.nSamplesPerSec = info.sampleRate;
            fmt.wBitsPerSample = 16;
            fmt.nBlockAlign = fmt.nChannels * 2;
            fmt.nAvgBytesPerSec = fmt.nSamplesPerSec * fmt.nBlockAlign;
            if (waveOutOpen(&device, WAVE_MAPPER, &fmt, 0, 0, CALLBACK_NULL) == MMSYSERR_NOERROR)
                blocks = new Block[blockCount];
            else
                device = nullptr;
        }

        static void submit(void *ctx, const short *pcm, int count)
        {
            Player &p = *static_cast<Player *>(ctx);
            if (!p.device || count <= 0 || count > 4096)
                return;
            Block &b = p.blocks[p.cursor];
            WAVEHDR &h = b.header;
            if (h.dwFlags & WHDR_INQUEUE)
                return;
            if (!(h.dwFlags & WHDR_PREPARED))
            {
                h.lpData = reinterpret_cast<char *>(b.samples);
                h.dwBufferLength = sizeof(b.samples);
                if (waveOutPrepareHeader(p.device, &h, sizeof(h)) != MMSYSERR_NOERROR)
                    return;
            }
            for (int i = 0; i < count; ++i)
                b.samples[i] = static_cast<short>(pcm[i] * p.gain / 32768);
            h.dwBufferLength = count * sizeof(short);
            if (waveOutWrite(p.device, &h, sizeof(h)) == MMSYSERR_NOERROR)
            {
                p.submitted = true;
                p.cursor = (p.cursor + 1) % blockCount;
            }
        }

        ~Player()
        {
            if (device)
            {
                waveOutReset(device);
                for (int i = 0; i < blockCount; ++i)
                    if (blocks[i].header.dwFlags & WHDR_PREPARED)
                        waveOutUnprepareHeader(device, &blocks[i].header, sizeof(WAVEHDR));
                waveOutClose(device);
            }
            delete[] blocks;
            close(decoder);
        }
    };

    Player *create(Source source, Info &info)
    {
        Decoder *d = open(source, info);
        if (!d)
            return nullptr;
        Player *p = new Player;
        p->source = source;
        p->info = info;
        p->decoder = d;
        p->openAudio();
        return p;
    }

    bool audioSubmitted(const Player *p) { return p->submitted; }

    void destroy(Player *p) { delete p; }

    void volume(Player *p, int gain)
    {
        p->gain = gain < 0 ? 0 : gain > 32768 ? 32768 : gain;
    }

    void pause(Player *p, bool paused)
    {
        if (p->paused == paused)
            return;
        p->paused = paused;
        if (paused)
        {
            p->pauseTime = Clock::now();
            if (p->device)
                waveOutPause(p->device);
        }
        else
        {
            if (p->frames)
                p->start += Clock::now() - p->pauseTime;
            if (p->device)
                waveOutRestart(p->device);
        }
    }

    bool update(Player *p, bool loop, int &loops, bool &changed)
    {
        if (p->ended || p->paused)
            return !p->ended;
        auto now = Clock::now();
        if (!p->frames)
            p->start = now;
        double elapsed = std::chrono::duration<double>(now - p->start).count();
        // Limit catch-up work per tick after a stall.
        for (int i = 0; i < 4 && elapsed >= p->frames * p->info.secondsPerFrame; ++i)
        {
            if (p->frames == p->info.frames)
            {
                ++loops;
                if (!loop)
                {
                    p->ended = true;
                    return false;
                }
                if (p->device)
                    waveOutReset(p->device);
                close(p->decoder);
                p->decoder = open(p->source, p->info);
                p->frames = 0;
                p->start = now;
                elapsed = 0;
            }
            if (!p->decoder || !next(p->decoder, Player::submit, p))
            {
                p->ended = true;
                loops = 1;
                return false;
            }
            ++p->frames;
            changed = true;
        }
        return true;
    }

    bool render(Player *p, void *pixels, int pitch, int bits)
    {
        return p->frames && copy(p->decoder, pixels, pitch, bits);
    }
}
