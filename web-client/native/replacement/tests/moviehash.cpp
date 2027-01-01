// Decode-parity tool for Heron's Movie API (test only). Same stdin rows as movietest:
//   <tre path> <offset> <size> <name>
// For each movie: Movie::open, then Movie::next + Movie::copy(32-bit) per frame, exactly as
// movietest/BinkVideo do; writes <out>/<name>.frames (index md5-of-BGRA) and <out>/<name>.pcm (s16le).
#include "MovieDecoder.h"
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>
extern "C" {
#include <libavutil/md5.h>
}

struct Fixture
{
    FILE *file; long long base; FILE *pcm;
    static int read(void *ctx, int pos, unsigned char *out, int bytes)
    {
        Fixture &f = *static_cast<Fixture *>(ctx);
        if (fseeko(f.file, f.base + pos, SEEK_SET))
            return 0;
        return static_cast<int>(fread(out, 1, bytes, f.file));
    }
    static void audio(void *ctx, const short *data, int count)
    {
        fwrite(data, sizeof(short), count, static_cast<Fixture *>(ctx)->pcm);
    }
};

int main(int argc, char **argv)
{
    if (argc < 2) return 2;
    std::string out = argv[1];
    char path[1024], name[256];
    long long base; int size;
    while (scanf("%1023s %lld %d %255s", path, &base, &size, name) == 4)
    {
        std::string stem = name; for (char &c : stem) if (c == '/') c = '_';
        Fixture f{fopen(path, "rb"), base, fopen((out + "/" + stem + ".pcm").c_str(), "wb")};
        if (!f.file || !f.pcm) return 1;
        Movie::Info info{};
        Movie::Source source{&f, size, Fixture::read};
        Movie::Decoder *d = Movie::open(source, info);
        if (!d) { fprintf(stderr, "%s open failed\n", name); return 3; }
        FILE *fr = fopen((out + "/" + stem + ".frames").c_str(), "w");
        std::vector<unsigned char> pixels(info.width * info.height * 4);
        int n = 0;
        for (; n < info.frames; ++n)
        {
            if (!Movie::next(d, Fixture::audio, &f) || !Movie::copy(d, pixels.data(), info.width * 4, 32))
                break;
            unsigned char md5[16];
            av_md5_sum(md5, pixels.data(), static_cast<int>(pixels.size()));
            fprintf(fr, "%d ", n);
            for (int i = 0; i < 16; ++i) fprintf(fr, "%02x", md5[i]);
            fputc('\n', fr);
        }
        printf("%s %dx%d frames %d/%d spf %.6f audio %dHz %dch\n", name, info.width, info.height, n, info.frames,
               info.secondsPerFrame, info.sampleRate, info.channels);
        fflush(stdout);
        Movie::close(d);
        fclose(fr); fclose(f.pcm); fclose(f.file);
    }
    return 0;
}
