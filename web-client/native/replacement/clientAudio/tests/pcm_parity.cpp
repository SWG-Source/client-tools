// Renders the first 6x1024 frames of every archive input (same framing as audiotest) through the
// replacement GameAudio mixer, offline, and prints one FNV-1a hash of the float bit patterns per
// input class plus a total, so host x64 and wasm output can be compared bit for bit.
#include "GameAudio.h"
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>
#include <stdint.h>
int main()
{
    HDIGDRIVER driver = GameAudio::start(true);
    if (!driver) return 2;
    uint64_t total = 1469598103934665603ULL; unsigned size; int count = 0;
    std::vector<uint64_t> per;
    while (fread(&size, sizeof(size), 1, stdin) == 1 && size)
    {
        std::vector<unsigned char> data(size);
        if (fread(data.data(), 1, size, stdin) != size) return 3;
        HSAMPLE v = AIL_allocate_sample_handle(driver);
        uint64_t h = 1469598103934665603ULL;
        if (AIL_set_named_sample_file(v, nullptr, data.data(), size, 0))
        {
            AIL_set_sample_3D_position(v, 3.0f, 0.0f, 4.0f);   // exercise the spatial pan path too
            AIL_start_sample(v);
            float pcm[2048];
            for (int i = 0; i < 6; ++i)
            {
                GameAudio::mix(pcm, 1024);
                for (float f : pcm) { uint32_t b; memcpy(&b, &f, 4); for (int k = 0; k < 4; ++k) { h ^= (b >> (8*k)) & 0xff; h *= 1099511628211ULL; } }
            }
        }
        AIL_release_sample_handle(v);
        total ^= h; total *= 1099511628211ULL; per.push_back(h); ++count;
    }
    printf("inputs=%d pcmhash=%016llx\n", count, (unsigned long long)total);
    FILE *f = fopen(getenv("PARITY_OUT") ? getenv("PARITY_OUT") : "/dev/null", "w");
    if (f) { for (size_t i = 0; i < per.size(); ++i) fprintf(f, "%zu %016llx\n", i, (unsigned long long)per[i]); fclose(f); }
    GameAudio::shutdown();
    return 0;
}
