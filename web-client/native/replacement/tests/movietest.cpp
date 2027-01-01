// Read local uncompressed BIK entries directly from game archives. No game data is exported.
#include "MovieDecoder.h" // Heron: ../../src/engine/client/library/clientGraphics/src/Bink/MovieDecoder.h
#include <cstdio>
#include <cmath>
#include <cstdlib>
#include <vector>
#include <thread>
#include <chrono>

struct Fixture
{
    FILE *file;
    int base;
    long long samples = 0;
    int peak = 0;

    static int read(void *ctx, int pos, unsigned char *out, int bytes)
    {
        Fixture &f = *static_cast<Fixture *>(ctx);
        if (_fseeki64(f.file, static_cast<long long>(f.base) + pos, SEEK_SET))
            return 0;
        return static_cast<int>(fread(out, 1, bytes, f.file));
    }

    static void audio(void *ctx, const short *data, int count)
    {
        Fixture &f = *static_cast<Fixture *>(ctx);
        f.samples += count;
        for (int i = 0; i < count; ++i)
            if (abs(data[i]) > f.peak)
                f.peak = abs(data[i]);
    }
};

int main()
{
    char path[1024], name[256];
    int base, size;
    int tested = 0;
    while (scanf("%1023s %d %d %255s", path, &base, &size, name) == 4)
    {
        Fixture f{fopen(path, "rb"), base};
        if (!f.file)
            return 1;
        Movie::Info info{};
        Movie::Source source{&f, size, Fixture::read};
        Movie::Decoder *d = Movie::open(source, info);
        if (!d || info.width != 1024 || info.height != 768 || !info.channels)
            return 2;
        std::vector<unsigned char> pixels(info.width * info.height * 4);
        for (int i = 0; i < info.frames; ++i)
        {
            if (!Movie::next(d, Fixture::audio, &f) ||
                !Movie::copy(d, pixels.data(), info.width * 4, 32))
            {
                fprintf(stderr, "%s failed at %d\n", name, i);
                return 3;
            }
        }
        double seconds = info.frames * info.secondsPerFrame;
        double audio = double(f.samples) / info.channels / info.sampleRate;
        printf("%s %d frames %.3fs PCM %.3fs peak %d\n", name, info.frames, seconds, audio, f.peak);
        fflush(stdout);
        if (!f.peak || fabs(seconds - audio) > 0.25 || Movie::next(d, Fixture::audio, &f))
            return 4;
        Movie::close(d);
        d = Movie::open(source, info);
        if (!d || !Movie::next(d, nullptr, nullptr))
            return 5;
        Movie::close(d);
        Movie::Player *player = Movie::create(source, info);
        if (!player)
            return 7;
        Movie::volume(player, 0);
        int loops = 0;
        bool changed = false;
        if (!Movie::update(player, false, loops, changed) || !changed ||
            !Movie::render(player, pixels.data(), info.width * 4, 32))
            return 8;
        Movie::pause(player, true);
        changed = false;
        std::this_thread::sleep_for(std::chrono::milliseconds(55));
        if (!Movie::update(player, false, loops, changed) || changed)
            return 9;
        Movie::pause(player, false);
        std::this_thread::sleep_for(std::chrono::milliseconds(55));
        if (!Movie::update(player, false, loops, changed) || !changed || loops)
            return 10;
        bool submitted = Movie::audioSubmitted(player);
        Movie::destroy(player);
        if (!submitted)
        {
            fprintf(stderr, "%s no audio buffer accepted by Windows\n", name);
            return 11;
        }
        fclose(f.file);
        ++tested;
    }
    return tested ? 0 : 6;
}
