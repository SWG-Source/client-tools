// R2-AV-01: GameAudio decodes in 512-frame blocks; the point after
// a block's last frame must be the next frame of the sound, not a copy of the last one, or every pitched voice
// clicks at each block edge (~43-50 per second). Offline mixer, nothing played. Writes 48 kHz float WAVs that
// audio_block_edge_meter.py measures against the committed mss32.dll capture (mileslab dopR.wav).
//   pitched.wav: 2D 22050 Hz 1 kHz tone played at rate 19328 (one shot, 2 s).
//   loop.wav:    2D 22050 Hz 1050 Hz tone, 10500 frames (whole cycles, not a multiple of 512), looped forever at 19328:
//                also covers the loop wrap (last frame -> loop's first frame).
#include "GameAudio.h"
#include <cmath>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>
static std::vector<unsigned char> toneWav(int rate, int frames, double freq)
{
    std::vector<unsigned char> w(44 + frames*2);
    auto p32 = [&](int at, unsigned v) { for (int i = 0; i < 4; ++i) w[at+i] = (unsigned char)(v >> (8*i)); };
    auto p16 = [&](int at, unsigned v) { w[at] = (unsigned char)v; w[at+1] = (unsigned char)(v >> 8); };
    memcpy(&w[0], "RIFF", 4); p32(4, 36 + frames*2); memcpy(&w[8], "WAVEfmt ", 8); p32(16, 16); p16(20, 1); p16(22, 1);
    p32(24, rate); p32(28, rate*2); p16(32, 2); p16(34, 16); memcpy(&w[36], "data", 4); p32(40, frames*2);
    for (int i = 0; i < frames; ++i) p16(44 + 2*i, (unsigned short)(short)lrint(0.25*32767*sin(2*M_PI*freq*i/rate)));
    return w;
}
static bool writeWav(const std::string &path, const std::vector<float> &pcm, int ch)
{
    FILE *f = fopen(path.c_str(), "wb"); if (!f) return false;
    unsigned bytes = unsigned(pcm.size()*4);
    auto u32 = [&](unsigned v) { fwrite(&v, 4, 1, f); }; auto u16 = [&](unsigned short v) { fwrite(&v, 2, 1, f); };
    fwrite("RIFF", 1, 4, f); u32(36 + bytes); fwrite("WAVEfmt ", 1, 8, f);
    u32(16); u16(3); u16((unsigned short)ch); u32(48000); u32(48000*4*ch); u16((unsigned short)(4*ch)); u16(32);
    fwrite("data", 1, 4, f); u32(bytes); fwrite(pcm.data(), 4, pcm.size(), f);
    return fclose(f) == 0;
}
static int scene(const std::string &dir, const char *name, int frames, double freq, int loops, bool seeks)
{
    HDIGDRIVER dig = GameAudio::start(true);
    if (!dig) return 1;
    int const ch = GameAudio::channels();
    std::vector<unsigned char> image = toneWav(22050, frames, freq);
    HSAMPLE s = AIL_allocate_sample_handle(dig);
    if (!AIL_set_named_sample_file(s, ".wav", image.data(), unsigned(image.size()), 0)) return 2;
    AIL_set_sample_playback_rate(s, 19328);
    AIL_set_sample_loop_count(s, loops);
    std::vector<float> out(size_t(48000*0.1)*ch, 0.0f);   // 100 ms lead (onset detection)
    AIL_start_sample(s);
    for (int ms = 0; ms < 2000; ms += 10)
    {
        if (seeks && ms && ms % 100 == 0) AIL_set_sample_ms_position(s, (ms*7) % 1500);
        size_t const at = out.size(); out.resize(at + 480*ch);
        GameAudio::mix(out.data() + at, 480);
    }
    AIL_release_sample_handle(s);
    GameAudio::shutdown();
    return writeWav(dir + "/" + name + ".wav", out, ch) ? 0 : 3;
}
int main(int argc, char **argv)
{
    if (argc < 2) return 2;
    std::string const dir = argv[1];
    int rc = scene(dir, "pitched", 44100, 1000, 1, false);
    rc |= scene(dir, "loop", 10500, 1050, 0, false);
    printf("rendered pitched, loop: rc=%d\n", rc);
    return rc;
}
