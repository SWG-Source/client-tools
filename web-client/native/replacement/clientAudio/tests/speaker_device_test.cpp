// Speaker configurations on a device (wasm under node with tests/silent_webaudio.js; host x64 on the null
// backend). For each case: open GameAudio with an MSS_MC_SPEC, play a constant 2D mono sample (0.25 on every
// logical speaker; FC/LFE take min(1, 1.2311) = 1), pull audio and compare each device channel with the
// expected value: the configuration's channels directly, or the Windows fold-down documented in GameAudio.cpp.
// Nothing is played: the null backend and the Web Audio stand-in discard the output.
#include "GameAudio.h"
#include <cmath>
#include <cstdio>
#include <cstring>
#include <vector>
#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#endif

namespace
{
    std::vector<unsigned char> constantWav(float value, int frames)
    {
        std::vector<unsigned char> w(44 + frames*2);
        auto put32 = [&](int o, unsigned v){ memcpy(&w[o], &v, 4); };
        auto put16 = [&](int o, unsigned short v){ memcpy(&w[o], &v, 2); };
        memcpy(&w[0], "RIFF", 4); put32(4, 36 + frames*2); memcpy(&w[8], "WAVEfmt ", 8);
        put32(16, 16); put16(20, 1); put16(22, 1); put32(24, 22050); put32(28, 44100); put16(32, 2); put16(34, 16);
        memcpy(&w[36], "data", 4); put32(40, frames*2);
        short const s = short(lrintf(value*32767));
        for (int i = 0; i < frames; ++i) memcpy(&w[44 + 2*i], &s, 2);
        return w;
    }

    struct Case { const char *name; int spec, maxChannels, channels, speakers; std::vector<float> expect; const char *destination; };

    int run(const Case &c)
    {
#ifdef __EMSCRIPTEN__
        EM_ASM({ globalThis.__swgMaxChannels = $0; }, c.maxChannels);
#endif
        HDIGDRIVER d = GameAudio::start(false, c.spec);
        if (!d) { printf("%-28s FAIL: no device\n", c.name); return 1; }
        int const channels = GameAudio::channels(), speakers = GameAudio::speakers();
        std::vector<unsigned char> wav = constantWav(0.25f, 22050);
        HSAMPLE s = AIL_allocate_sample_handle(d);
        AIL_set_named_sample_file(s, ".wav", wav.data(), unsigned(wav.size()), 0);
        AIL_set_sample_loop_count(s, 0);
        AIL_start_sample(s);
        std::vector<float> got(channels, 0);
#ifdef __EMSCRIPTEN__
        for (int i = 0; i < 8; ++i) EM_ASM({ globalThis.__swgPullAudio(); });
        for (int ch = 0; ch < channels; ++ch)
            got[ch] = float(EM_ASM_DOUBLE({ var l = globalThis.__swgAudioLog.last; return l && $0 < l.length ? l[$0][l[$0].length - 1] : -9; }, ch));
        char dest[64];
        int const destChannels = EM_ASM_INT({ return globalThis.__swgAudioLog.destination.channelCount; });
        int const discrete = EM_ASM_INT({ return globalThis.__swgAudioLog.destination.channelInterpretation == 'discrete'; });
        snprintf(dest, sizeof dest, "%d %s", destChannels, discrete ? "discrete" : "speakers");
#else
        // Host: the null backend's thread also pulls; mixing here is serialized by the GameAudio lock.
        std::vector<float> buffer(4800*channels);
        GameAudio::mix(buffer.data(), 4800);
        for (int ch = 0; ch < channels; ++ch) got[ch] = buffer[4799*channels + ch];
        char const *dest = c.destination;
#endif
        AIL_release_sample_handle(s);
        GameAudio::shutdown();
        bool ok = channels == c.channels && speakers == c.speakers && strcmp(dest, c.destination) == 0;
        for (int ch = 0; ch < channels && ch < int(c.expect.size()); ++ch) ok = ok && fabsf(got[ch] - c.expect[ch]) < 1e-4f;
        printf("%-28s %s: spec 0x%02x, %d channels, destination '%s', levels", c.name, ok ? "ok" : "FAIL", speakers, channels, dest);
        for (float v : got) printf(" %.4f", v);
        printf("\n");
        return ok ? 0 : 1;
    }
}

int main()
{
    float const q = 0.25f;
    std::vector<Case> cases =
    {
        {"stereo", MSS_MC_STEREO, 2, 2, MSS_MC_STEREO, {q, q}, "2 speakers"},
        {"headphones", MSS_MC_HEADPHONES, 2, 2, MSS_MC_HEADPHONES, {q, q}, "2 speakers"},
#ifdef __EMSCRIPTEN__
        // Browser with 8 output channels: the configuration's own channels, discrete.
        {"5.1 on 8 channels", MSS_MC_51_DISCRETE, 8, 6, MSS_MC_51_DISCRETE, {q, q, q, q, q, q}, "6 discrete"},
        {"7.1 on 8 channels", MSS_MC_71_DISCRETE, 8, 8, MSS_MC_71_DISCRETE, {q, q, q, q, q, q, q, q}, "8 discrete"},
        {"4.0 on 8 channels", MSS_MC_40_DISCRETE, 8, 4, MSS_MC_40_DISCRETE, {q, q, q, q}, "4 discrete"},
        // Stereo browser: Windows fold-down. 5.1: L = FL + 0.7 FC + 0.24 BL (LFE dropped).
        {"5.1 on stereo", MSS_MC_51_DISCRETE, 2, 2, MSS_MC_51_DISCRETE, {q*(1 + 0.7f + 0.24f), q*(1 + 0.7f + 0.24f)}, "2 speakers"},
        {"7.1 on stereo", MSS_MC_71_DISCRETE, 2, 2, MSS_MC_71_DISCRETE, {q*(1 + 0.7f + 0.48f), q*(1 + 0.7f + 0.48f)}, "2 speakers"},
        {"6.1 on stereo", MSS_MC_61_DISCRETE, 2, 2, MSS_MC_61_DISCRETE, {q*(1 + 0.7f + 0.24f + 0.24f*0.70710678f), q*(1 + 0.7f + 0.24f + 0.24f*0.70710678f)}, "2 speakers"},
        {"4.0 on stereo", MSS_MC_40_DISCRETE, 2, 2, MSS_MC_40_DISCRETE, {q*(0.9f + 0.1f), q*(0.9f + 0.1f)}, "2 speakers"},
        // 7.1 on a 5.1 browser (Web Audio 5.1 is L R C LFE SL SR): BL+SL fold onto SL.
        {"7.1 on 6 channels", MSS_MC_71_DISCRETE, 6, 6, MSS_MC_71_DISCRETE, {q, q, q, q, 2*q, 2*q}, "6 discrete"},
        {"Dolby on stereo", MSS_MC_DOLBY_SURROUND, 2, 2, MSS_MC_DOLBY_SURROUND, {q*(0.5f + 0.5f), q*(0.5f - 0.5f)}, "2 speakers"},
        {"system config, 6 channels", MSS_MC_USE_SYSTEM_CONFIG, 6, 6, MSS_MC_51_DISCRETE, {q, q, q, q, q, q}, "6 discrete"},
        {"system config, stereo", MSS_MC_USE_SYSTEM_CONFIG, 2, 2, MSS_MC_STEREO, {q, q}, "2 speakers"},
        {"mono", MSS_MC_MONO, 2, 1, MSS_MC_MONO, {q}, "2 speakers"},
#else
        // Host null backend: it takes any layout, so every configuration opens with its own channels.
        {"5.1", MSS_MC_51_DISCRETE, 0, 6, MSS_MC_51_DISCRETE, {q, q, q, q, q, q}, "-"},
        {"7.1", MSS_MC_71_DISCRETE, 0, 8, MSS_MC_71_DISCRETE, {q, q, q, q, q, q, q, q}, "-"},
        {"Dolby", MSS_MC_DOLBY_SURROUND, 0, 2, MSS_MC_DOLBY_SURROUND, {q, 0}, "-"},
        {"unknown spec -> stereo", MSS_MC_EAX4, 0, 2, MSS_MC_STEREO, {q, q}, "-"},
#endif
    };
    int failures = 0;
    for (const Case &c : cases) failures += run(c);
    printf("%d of %zu cases failed\n", failures, cases.size());
    return failures != 0;
}
