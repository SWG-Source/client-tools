// Speaker configurations on the shipped browser device: GameAudio's AudioWorklet output with main() on a pthread
// (-sPROXY_TO_PTHREAD), as the client runs. Same cases and expectations as speaker_device_test's browser cases
// (which cover the main-thread ScriptProcessor path): for each MSS_MC_SPEC and a destination maxChannelCount
// (faked by the page: the real headless device is stereo), play a constant 2D mono sample (0.25 on every logical
// speaker; FC/LFE take 1) and compare each output channel of the worklet node with the configuration's channels, or
// the Windows fold-down documented in GameAudio.cpp, plus the destination's channelCount/interpretation.
// Driven by worklet_speaker_test.mjs (muted headless chromium-automation); nothing is played.
#include "GameAudio.h"
#include <emscripten/emscripten.h>
#include <emscripten/threading.h>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <vector>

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
    void sleepMs(int ms) { timespec t = {ms / 1000, (ms % 1000)*1000000L}; nanosleep(&t, nullptr); }

    struct Case { const char *name; int spec, maxChannels, channels, speakers; std::vector<float> expect; const char *destination; };

    int run(const Case &c)
    {
        MAIN_THREAD_EM_ASM({ window.__swgMaxChannels = $0; }, c.maxChannels);
        int const tapsBefore = MAIN_THREAD_EM_ASM_INT({ return window.swgTap.count(); });
        HDIGDRIVER d = GameAudio::start(false, c.spec);
        if (!d) { printf("%-28s FAIL: no device\n", c.name); return 1; }
        int const channels = GameAudio::channels(), speakers = GameAudio::speakers();
        std::vector<unsigned char> wav = constantWav(0.25f, 22050);
        HSAMPLE s = AIL_allocate_sample_handle(d);
        AIL_set_named_sample_file(s, ".wav", wav.data(), unsigned(wav.size()), 0);
        AIL_set_sample_loop_count(s, 0);
        AIL_start_sample(s);
        for (int t = 0; t < 50 && MAIN_THREAD_EM_ASM_INT({ return window.swgTap.count(); }) <= tapsBefore; ++t) sleepMs(100);
        sleepMs(600);   // 0.6 s of output: the analysers hold the last 2048 frames, all inside the constant part
        int const tapped = MAIN_THREAD_EM_ASM_INT({ return window.swgTap.count(); }) > tapsBefore;
        int const nodeChannels = MAIN_THREAD_EM_ASM_INT({ return window.swgTap.nodeChannels(); });
        std::vector<float> got(channels, -9);
        for (int ch = 0; ch < channels; ++ch)
            got[ch] = float(MAIN_THREAD_EM_ASM_DOUBLE({ return window.swgTap.level($0); }, ch));
        int const destChannels = MAIN_THREAD_EM_ASM_INT({ return window.swgTap.destination().channelCount; });
        int const discrete = MAIN_THREAD_EM_ASM_INT({ return window.swgTap.destination().channelInterpretation == 'discrete'; });
        char dest[64];
        snprintf(dest, sizeof dest, "%d %s", destChannels, discrete ? "discrete" : "speakers");
        AIL_release_sample_handle(s);
        GameAudio::shutdown();
        bool ok = tapped && nodeChannels == channels && channels == c.channels && speakers == c.speakers && strcmp(dest, c.destination) == 0;
        for (int ch = 0; ch < channels && ch < int(c.expect.size()); ++ch) ok = ok && fabsf(got[ch] - c.expect[ch]) < 2e-3f;
        printf("%-28s %s: spec 0x%02x, %d channels (node %d), destination '%s', levels", c.name, ok ? "ok" : "FAIL", speakers, channels, nodeChannels, dest);
        for (float v : got) printf(" %.4f", v);
        printf("\n");
        return ok ? 0 : 1;
    }
}

int main()
{
    printf("worklet speaker test: main on %s\n", emscripten_is_main_browser_thread() ? "the main browser thread" : "a pthread");
    float const q = 0.25f;
    std::vector<Case> cases =
    {
        {"stereo", MSS_MC_STEREO, 2, 2, MSS_MC_STEREO, {q, q}, "2 speakers"},
        {"headphones", MSS_MC_HEADPHONES, 2, 2, MSS_MC_HEADPHONES, {q, q}, "2 speakers"},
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
        // 8.1 ("8.1 Speakers"; FL FR FC LFE BL BR BC SL SR): own 9 channels when the browser has them; on 8 channels
        // (Web Audio 7.1: L R C LFE SL SR BL BR order as miniaudio maps it) BC splits onto BL/BR at 0.7071; on stereo
        // L = FL + 0.7 FC + 0.24 BL + 0.24 SL + 0.24 x 0.7071 BC.
        {"8.1 on 16 channels", MSS_MC_81_DISCRETE, 16, 9, MSS_MC_81_DISCRETE, {q, q, q, q, q, q, q, q, q}, "9 discrete"},
        {"8.1 on 8 channels", MSS_MC_81_DISCRETE, 8, 8, MSS_MC_81_DISCRETE, {q, q, q, q, q*(1 + 0.70710678f), q*(1 + 0.70710678f), q, q}, "8 discrete"},
        {"8.1 on stereo", MSS_MC_81_DISCRETE, 2, 2, MSS_MC_81_DISCRETE, {q*(1 + 0.7f + 0.48f + 0.24f*0.70710678f), q*(1 + 0.7f + 0.48f + 0.24f*0.70710678f)}, "2 speakers"},
    };
    int failures = 0;
    for (const Case &c : cases) failures += run(c);
    printf("worklet_speaker_test: %zu checks, %d failures\n", cases.size(), failures);
    return failures != 0;
}
