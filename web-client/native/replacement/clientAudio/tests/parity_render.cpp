// Renders the Miles parity scenes through GameAudio offline (no device) to 48 kHz float WAVs with the
// speaker configuration's physical channels (key spec=, an MSS_MC_SPEC such as 0x60; default stereo).
// Each scene line is "name key=value ..." with the same keys and defaults as the Wine harness
// (mileslab.cpp play), so tests/miles_parity.py can compare the two renders scene by scene.
//   parity_render <scenes.txt> <out dir>
#include "GameAudio.h"
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>
#include <fstream>
#include <sstream>
#include <map>

namespace
{
    std::vector<unsigned char> wav(const std::string &kind, int rate, float seconds, float freq, float amp, int channels)
    {
        // Identical signal generator to the harness: LCG noise, sine, 100 ms burst or one click. A stereo
        // source (chans=2) carries the signal on the left and a sine at 3x freq on the right.
        int const frames = int(rate*seconds);
        std::vector<short> pcm(frames*channels);
        unsigned s = 12345;
        for (int i = 0; i < frames*channels; ++i)
        {
            if (channels == 2 && (i & 1)) { pcm[i] = short(lrint(amp*32767*sin(2*M_PI*freq*3*(i/2)/rate))); continue; }
            int const k = channels == 2 ? i/2 : i;
            double v;
            if (kind == "tone") v = sin(2*M_PI*freq*k/rate);
            else if (kind == "click") v = k == 0 ? 1.0/amp : 0;
            else
            {
                s = s*1664525u + 1013904223u;
                v = ((s >> 8) & 0xffff)/32768.0 - 1.0;
                if (kind == "burst" && k > rate/10) v = 0;
            }
            pcm[i] = short(lrint(v*amp*32767));
        }
        unsigned const bytes = unsigned(frames*2*channels);
        std::vector<unsigned char> w(44 + bytes);
        auto put32 = [&](int o, unsigned v){ memcpy(&w[o], &v, 4); };
        auto put16 = [&](int o, unsigned short v){ memcpy(&w[o], &v, 2); };
        memcpy(&w[0], "RIFF", 4); put32(4, 36 + bytes); memcpy(&w[8], "WAVEfmt ", 8);
        put32(16, 16); put16(20, 1); put16(22, (unsigned short)channels); put32(24, rate); put32(28, rate*2*channels);
        put16(32, (unsigned short)(2*channels)); put16(34, 16);
        memcpy(&w[36], "data", 4); put32(40, bytes);
        memcpy(&w[44], pcm.data(), bytes);
        return w;
    }

    bool writeFloatWav(const std::string &path, const std::vector<float> &pcm, int channels)
    {
        FILE *f = fopen(path.c_str(), "wb");
        if (!f) return false;
        unsigned const bytes = unsigned(pcm.size()*4);
        auto u32 = [&](unsigned v){ fwrite(&v, 4, 1, f); };
        auto u16 = [&](unsigned short v){ fwrite(&v, 2, 1, f); };
        fwrite("RIFF", 1, 4, f); u32(36 + bytes); fwrite("WAVEfmt ", 1, 8, f);
        u32(16); u16(3); u16((unsigned short)channels); u32(48000); u32(48000*4*channels); u16((unsigned short)(4*channels)); u16(32);
        fwrite("data", 1, 4, f); u32(bytes);
        fwrite(pcm.data(), 4, pcm.size(), f);
        return fclose(f) == 0;
    }

    struct Scene
    {
        std::map<std::string, std::string> kv;
        float f(const char *k, float d) const { auto i = kv.find(k); return i == kv.end() ? d : float(atof(i->second.c_str())); }
        std::string s(const char *k, const char *d) const { auto i = kv.find(k); return i == kv.end() ? d : i->second; }
    };

    int render(const std::string &name, const Scene &c, const std::string &dir)
    {
        HDIGDRIVER dig = GameAudio::start(true, int(strtol(c.s("spec", "2").c_str(), nullptr, 0)));
        if (!dig) return 1;
        int const channels = GameAudio::channels();
        float const seconds = c.f("dur", 2000)/1000, tail = c.f("tail", 1000)/1000, lead = c.f("lead", 500)/1000;
        int const rate = int(c.f("rate", 22050));
        std::vector<unsigned char> image = wav(c.s("sig", "noise"), rate, seconds, c.f("freq", 1000), c.f("amp", 0.25f), int(c.f("chans", 1)));
        AIL_set_3D_rolloff_factor(dig, c.f("roll", 0));
        AIL_set_3D_doppler_factor(dig, c.f("dopf", 1));
        AIL_set_3D_distance_factor(dig, c.f("distf", 1));
        AIL_set_room_type(dig, int(c.f("room", 0)));
        GameAudio::listener(0, 0, 0, 0, 0, 1, 0, 1, 0);
        AIL_set_listener_3D_velocity_vector(dig, 0, 0, c.f("vlz", 0));
        HSAMPLE s = AIL_allocate_sample_handle(dig);
        if (!AIL_set_named_sample_file(s, ".wav", image.data(), unsigned(image.size()), 0)) { GameAudio::shutdown(); return 2; }
        if (c.f("is3d", 1) != 0)
        {
            float const ang = c.f("ang", 0)*float(M_PI)/180, elev = c.f("elev", 0)*float(M_PI)/180, dist = c.f("dist", 1);
            AIL_set_sample_3D_position(s, dist*cosf(elev)*sinf(ang), dist*sinf(elev), dist*cosf(elev)*cosf(ang));
            AIL_set_sample_3D_velocity_vector(s, 0, 0, c.f("vsz", 0));
            AIL_set_sample_3D_distances(s, c.f("max", 1000), c.f("min", 1), 1);
        }
        AIL_set_sample_volume_levels(s, c.f("vol", 1), c.f("vol", 1));
        AIL_set_sample_reverb_levels(s, c.f("dry", 1), c.f("wet", 0));
        AIL_set_sample_occlusion(s, c.f("occ", 0));
        AIL_set_sample_obstruction(s, c.f("obs", 0));
        if (c.f("lpf", -1) >= 0) AIL_set_sample_low_pass_cut_off(s, c.f("lpf", 1));

        std::vector<float> out;
        auto run = [&](float secondsToMix)
        {
            unsigned const frames = unsigned(secondsToMix*48000);
            size_t const at = out.size();
            out.resize(at + frames*channels);
            for (unsigned done = 0; done < frames; done += 480)   // 10 ms device periods
                GameAudio::mix(out.data() + at + done*channels, frames - done < 480 ? frames - done : 480);
        };
        run(lead);
        AIL_start_sample(s);
        run(seconds + tail);
        AIL_release_sample_handle(s);
        GameAudio::shutdown();
        return writeFloatWav(dir + "/" + name + ".wav", out, channels) ? 0 : 3;
    }
}

int main(int argc, char **argv)
{
    if (argc < 3) { fprintf(stderr, "usage: parity_render <scenes.txt>... <out dir>\n"); return 2; }
    std::string const dir = argv[argc - 1];
    int failures = 0, count = 0;
    for (int a = 1; a < argc - 1; ++a)
    {
        std::ifstream in(argv[a]);
        if (!in) { fprintf(stderr, "cannot read %s\n", argv[a]); return 2; }
        std::string line;
        while (std::getline(in, line))
        {
            std::istringstream words(line);
            std::string name, word;
            if (!(words >> name) || name[0] == '#') continue;
            Scene c;
            while (words >> word)
            {
                size_t const eq = word.find('=');
                if (eq != std::string::npos) c.kv[word.substr(0, eq)] = word.substr(eq + 1);
            }
            int const rc = render(name, c, dir);
            ++count;
            if (rc) { fprintf(stderr, "%s: rc=%d\n", name.c_str(), rc); ++failures; }
        }
    }
    printf("rendered %d scenes, %d failed\n", count, failures);
    return failures != 0;
}
