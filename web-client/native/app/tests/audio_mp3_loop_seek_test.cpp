// AV-01: an MP3 voice looping back to a nonzero loop start must not re-decode the file from
// frame 0 inside the mixer (under the mixer lock). Includes GameAudio.cpp to reach the voice's decoder.
// Input: argv[1] = an MP3 (the .sh encodes a 150 s tone with lame), so the wrap distance is ~2.2 MB like
// mus_title_lp.mp3 (loop start byte 2579397).
// Checks: (1) the mixer quantum that wraps costs < 8 ms
// (brute force from frame 0 costs hundreds of ms on host, seconds on wasm64); (2) the PCM fill() returns at
// the loop start equals a continuous decode of the file at that frame (sample accuracy of the seek).
#include "GameAudio.cpp"
#include <chrono>
#include <cstdio>
#include <vector>
static int checks = 0, failures = 0;
static void check(bool ok, const char *what, double v = 0)
{
    ++checks; failures += ok ? 0 : 1;
    printf("%s %s (%.6g)\n", ok ? "ok  " : "FAIL", what, v);
}
static double nowMs() { return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count(); }
static int runFile(const char *path);
int main(int argc, char **argv)
{
    if (argc < 2) { printf("usage: test file.mp3...\n"); return 2; }
    for (int i = 1; i < argc; ++i) if (runFile(argv[i]) == 2) return 2;
    printf("audio_mp3_loop_seek_test: %d checks, %d failures\n", checks, failures);
    return failures ? 1 : 0;
}
static int runFile(const char *path)
{
    printf("-- %s\n", path);
    FILE *f = fopen(path, "rb");
    if (!f) { printf("cannot open %s\n", path); return 2; }
    std::vector<unsigned char> data;
    unsigned char chunk[65536]; size_t got;
    while ((got = fread(chunk, 1, sizeof chunk, f)) > 0) data.insert(data.end(), chunk, chunk + got);
    fclose(f);
    unsigned const bytes = unsigned(data.size());
    HDIGDRIVER d = GameAudio::start(true);
    check(d != nullptr, "offline mixer");
    HSAMPLE s = AIL_allocate_sample_handle(d);
    double t0 = nowMs();
    check(AIL_set_named_sample_file(s, "loop.mp3", data.data(), bytes, 0) == 1, "MP3 loads", bytes);
    double const loadMs = nowMs() - t0;
#ifdef GAMEAUDIO_SOURCE
    GameSource *F = s->source;               // AV-05: the decoder side of a voice
#define FILL(at) F->fill(at, s->loopBegin)
#else
    GameVoice *F = s;
#define FILL(at) s->fill(at)
#endif
    printf("load %.1f ms, %u bytes, %llu frames at %u Hz\n", loadMs, bytes, (unsigned long long)F->length, F->sampleRate);

    // Loop from 90% of the file to its end, forever; start 0.25 s before the loop end.
    int const loopByte = int(bytes * 0.9);
    AIL_set_sample_loop_count(s, 0);
    AIL_set_sample_loop_block(s, loopByte, 0);
    ma_uint64 const loopBegin = s->loopBegin, loopEnd = s->loopEnd;
    AIL_start_sample(s);
    AIL_set_sample_ms_position(s, int((loopEnd - F->sampleRate / 4) * 1000 / F->sampleRate));
    float out[128 * 2];
    GameAudio::mix(out, 128);   // the initial (forward) seek; not the wrap
    double worst = 0; int quanta = 0; bool wrapped = false; double previous = s->cursor;
    while (quanta < 48000 / 128 && !wrapped)
    {
        double a = nowMs();
        GameAudio::mix(out, 128);
        double const ms = nowMs() - a;
        ++quanta;
        if (s->cursor < previous) { wrapped = true; worst = ms; }
        previous = s->cursor;
    }
    check(wrapped && s->playing, "voice wrapped to the loop start and keeps playing", s->cursor);
    check(wrapped && worst < 8.0, "wrap quantum under 8 ms (no decode from frame 0 under the mixer lock)", worst);

    // Sample accuracy: fill(loopBegin) after a seek == continuous decode at loopBegin.
    ma_decoder ref;
    ma_decoder_config cfg = ma_decoder_config_init(ma_format_f32, 2, 0);
    ma_decoder_init_memory(data.data(), bytes, &cfg, &ref);
    std::vector<float> skip(4096 * 2);
    ma_uint64 left = loopBegin;
    while (left) { ma_uint64 n = left < 4096 ? left : 4096, r = 0; ma_decoder_read_pcm_frames(&ref, skip.data(), n, &r); if (!r) break; left -= r; }
    std::vector<float> want(blockSize * 2);
    ma_uint64 r = 0; ma_decoder_read_pcm_frames(&ref, want.data(), blockSize, &r);
    ma_decoder_uninit(&ref);
    F->count = 0; F->blockBegin = 0;   // force a real seek
    FILL(5000);                     // decoder somewhere else first
    F->count = 0; F->blockBegin = 0;
    bool const filled = FILL(loopBegin);
    double diff = 0;
    for (unsigned i = 0; filled && i < r * 2 && i < F->count * 2; ++i) diff = fmax(diff, fabs(double(F->buffer[i]) - want[i]));
    check(filled && r == blockSize && F->count == blockSize, "fill at the loop start returns a whole block", double(F->count));
    check(filled && diff <= 1e-6, "seek PCM at the loop start equals the continuous decode", diff);
    // Every seek (backward, forward, near the start, near the end) equals the continuous decode.
    {
        ma_decoder all;
        ma_decoder_init_memory(data.data(), bytes, &cfg, &all);
        std::vector<float> pcm(size_t(F->length) * 2 + 2);
        ma_uint64 got = 0; ma_decoder_read_pcm_frames(&all, pcm.data(), F->length, &got);
        ma_decoder_uninit(&all);
        ma_uint64 const at[] = {loopBegin, 7, 1500, 4000, 50000, F->length / 2, 1234567, F->length - 700, 3000, F->length - 1};
        double worstDiff = 0; bool all_ok = got == F->length;
        for (ma_uint64 a : at)
        {
            F->count = 0; F->blockBegin = ~ma_uint64(0) / 2;
            if (!FILL(a)) { all_ok = false; continue; }
            for (ma_uint64 i = 0; i < F->count && a + i < got; ++i)
                for (int c = 0; c < 2; ++c) worstDiff = fmax(worstDiff, fabs(double(F->buffer[i*2 + c]) - pcm[(a + i)*2 + c]));
        }
        check(all_ok && worstDiff == 0, "10 seeks (back, forward, start, end) bit-identical to the continuous decode", worstDiff);
    }
    printf("loopBegin %llu loopEnd %llu (byte %d)\n", (unsigned long long)loopBegin, (unsigned long long)loopEnd, loopByte);
    AIL_release_sample_handle(s);
    GameAudio::shutdown();
    return 0;
}
