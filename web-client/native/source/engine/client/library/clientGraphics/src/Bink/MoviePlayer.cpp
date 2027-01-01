#include "MovieDecoder.h"
#include "MovieAudio.h"
#include <chrono>

namespace Movie
{
    using Clock = std::chrono::steady_clock;

    struct Player
    {
        Source source;
        Info info;
        Decoder *decoder = nullptr;
        Output *device = nullptr;
        int gain = 32768;
        int frames = 0;
        long long sent = 0, passStart = 0; // soundtrack frames queued so far, and when this pass began
        bool paused = false, ended = false, submitted = false;
        Clock::time_point start, pauseTime;

        void openAudio()
        {
            if (!info.channels)
                return;
            device = openOutput(info.sampleRate, info.channels);
        }

        static void submit(void *ctx, const short *pcm, int count)
        {
            Player &p = *static_cast<Player *>(ctx);
            if (!p.device || count <= 0 || count > 4096)
                return;
            short samples[4096];
            for (int i = 0; i < count; ++i)
                samples[i] = static_cast<short>(pcm[i] * p.gain / 32768);
            if (write(p.device, samples, count))
            {
                p.submitted = true;
                p.sent += count / p.info.channels;
            }
        }

        ~Player()
        {
            closeOutput(device);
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
            pauseOutput(p->device);
        }
        else
        {
            if (p->frames)
                p->start += Clock::now() - p->pauseTime;
            restartOutput(p->device);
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
                // AV-09: Bink wraps seamlessly. Keep the queued soundtrack (no resetOutput: the tail of the
                // last pass still plays) and continue the timeline from the loop point, not from this tick, so
                // frames of the next pass that are already due are shown and stay on the soundtrack.
                close(p->decoder);
                p->decoder = open(p->source, p->info);
                double const pass = p->frames * p->info.secondsPerFrame;
                p->start += std::chrono::duration_cast<Clock::duration>(std::chrono::duration<double>(pass));
                elapsed -= pass;
                if (elapsed > pass)
                {
                    // A stall longer than a whole pass: start the new pass now rather than catch up through it.
                    p->start = now;
                    elapsed = 0;
                }
                p->frames = 0;
                p->passStart = p->sent;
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
        // R2-AV-02: after a stall the picture catches up with the clock; drop the soundtrack it has passed.
        elapsed = std::chrono::duration<double>(Clock::now() - p->start).count();
        syncOutput(p->device, p->passStart + static_cast<long long>(elapsed * p->info.sampleRate));
        return true;
    }

    bool render(Player *p, void *pixels, int pitch, int bits)
    {
        return p->frames && copy(p->decoder, pixels, pitch, bits);
    }
}
