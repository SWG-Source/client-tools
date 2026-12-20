// Built separately from STLport. All TreeFile access and game callbacks stay on
// the game thread. The device reads private encoded data in bounded PCM blocks.
#include "GameAudio.h"
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <cmath>
#include <cstdlib>
#include <cstring>
#define MA_NO_ENCODING
#define MA_NO_ENGINE
#define MA_NO_RESOURCE_MANAGER
#define MA_NO_NODE_GRAPH
#define MA_NO_GENERATION
#define MA_NO_FLAC
#define MA_NO_NULL
#define MINIAUDIO_IMPLEMENTATION
#include <miniaudio.h>

namespace
{
    constexpr unsigned outputRate = 48000;
    constexpr unsigned blockSize = 512;
    struct Point { float x, y, z; };
    GameMixer *mixer = nullptr;
    float clampGain(float x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
}

struct GameVoice
{
    GameVoice *next = nullptr;
    GameEndCallback callback = nullptr;
    ma_decoder decoder{};
    void *encoded = nullptr;
    unsigned bytes = 0, sampleRate = 0;
    ma_uint64 length = 0, loopBegin = 0, loopEnd = 0, blockBegin = 0;
    ma_uint64 count = 0;
    float buffer[(blockSize + 1) * 2];
    double cursor = 0;
    int rate = 0, repeats = 1, remaining = 1;
    float left = 1, right = 1, dry = 1, obstruction = 0, occlusion = 0;
    Point pos{};
    bool playing = false, pending = false, spatial = false;

    void clear()
    {
        if (encoded)
        {
            ma_decoder_uninit(&decoder);
            free(encoded);
            encoded = nullptr;
        }
        length = count = blockBegin = loopBegin = loopEnd = 0;
        cursor = 0;
        rate = bytes = sampleRate = 0;
    }

    ~GameVoice() { clear(); }

    bool load(const void *data, unsigned size)
    {
        clear();
        if (!data || !size || !(encoded = malloc(size)))
            return false;
        memcpy(encoded, data, size);
        ma_decoder_config cfg = ma_decoder_config_init(ma_format_f32, 2, 0);
        if (ma_decoder_init_memory(encoded, size, &cfg, &decoder) != MA_SUCCESS)
        {
            free(encoded);
            encoded = nullptr;
            return false;
        }
        if (ma_decoder_get_length_in_pcm_frames(&decoder, &length) != MA_SUCCESS ||
            !length || !decoder.outputSampleRate)
        {
            clear();
            return false;
        }
        bytes = size;
        rate = sampleRate = decoder.outputSampleRate;
        loopEnd = length;
        return true;
    }

    bool fill(ma_uint64 frame)
    {
        if (frame >= blockBegin && frame < blockBegin + count)
            return true;
        if (frame != blockBegin + count &&
            ma_decoder_seek_to_pcm_frame(&decoder, frame) != MA_SUCCESS)
            return false;
        blockBegin = frame;
        count = 0;
        ma_decoder_read_pcm_frames(&decoder, buffer, blockSize, &count);
        if (!count)
            return false;
        // Duplicate the last point for interpolation at a block boundary.
        buffer[count*2] = buffer[count*2-2];
        buffer[count*2+1] = buffer[count*2-1];
        return true;
    }

    void render(float *out, unsigned frames, const Point &listener, const Point &rightAxis)
    {
        float gain = dry * (1 - clampGain(obstruction)) * (1 - clampGain(occlusion));
        float l = left * gain, r = right * gain;
        if (spatial)
        {
            float x = pos.x - listener.x, y = pos.y - listener.y, z = pos.z - listener.z;
            float distance = sqrtf(x*x + y*y + z*z);
            // Sound2 already calculates distance attenuation. Apply only direction here.
            if (distance > 0.001f)
            {
                float pan = (x*rightAxis.x + y*rightAxis.y + z*rightAxis.z) / distance;
                l *= sqrtf(clampGain(1-pan));
                r *= sqrtf(clampGain(1+pan));
            }
        }
        double step = double(rate) / outputRate;
        for (unsigned i = 0; i < frames; ++i)
        {
            if (cursor >= loopEnd && remaining != 1 && loopEnd > loopBegin)
            {
                if (remaining > 1)
                    --remaining;
                cursor = double(loopBegin) + fmod(cursor - loopEnd, double(loopEnd - loopBegin));
            }
            ma_uint64 index = static_cast<ma_uint64>(cursor);
            if (index >= length || !fill(index))
            {
                cursor = double(length);
                playing = false;
                pending = callback != nullptr;
                break;
            }
            float frac = static_cast<float>(cursor - index);
            const float *p = buffer + (index - blockBegin)*2;
            out[2*i] += l * (p[0] + frac * (p[2] - p[0]));
            out[2*i+1] += r * (p[1] + frac * (p[3] - p[1]));
            cursor += step;
        }
    }
};

struct GameMixer
{
    ma_device device{};
    CRITICAL_SECTION mutex{};
    GameVoice *head = nullptr;
    Point listener{}, right{1,0,0};
    bool online = false;
    int cpu = 0, delay = 0, latency = 0;
    LONGLONG previous = 0;
    GameMixer() { InitializeCriticalSection(&mutex); }
    ~GameMixer() { DeleteCriticalSection(&mutex); }
};

namespace
{
    struct Guard
    {
        Guard() { GameAudio::lock(); }
        ~Guard() { GameAudio::unlock(); }
    };

    void playback(ma_device *, void *out, const void *, ma_uint32 frames)
    {
        LARGE_INTEGER start, end, frequency;
        QueryPerformanceFrequency(&frequency);
        QueryPerformanceCounter(&start);
        GameAudio::mix(static_cast<float *>(out), frames);
        QueryPerformanceCounter(&end);
        Guard guard;
        mixer->delay = mixer->previous ?
            int((start.QuadPart - mixer->previous) * 1000 / frequency.QuadPart) : 0;
        mixer->previous = start.QuadPart;
        if (frames)
            mixer->cpu = int((end.QuadPart - start.QuadPart) * 100LL * outputRate /
                (frequency.QuadPart * frames));
    }
}

namespace GameAudio
{
    void lock() { if (mixer) EnterCriticalSection(&mixer->mutex); }
    void unlock() { if (mixer) LeaveCriticalSection(&mixer->mutex); }
    int latency() { return mixer ? mixer->latency : 0; }
    int cpu() { Guard guard; return mixer ? mixer->cpu : 0; }
    int delay() { Guard guard; return mixer ? mixer->delay : 0; }
    const char *version() { return "miniaudio " MA_VERSION_STRING; }

    HDIGDRIVER start(bool offline)
    {
        if (mixer)
            return nullptr;
        mixer = new GameMixer;
        if (offline)
            return mixer;
        ma_device_config cfg = ma_device_config_init(ma_device_type_playback);
        cfg.playback.format = ma_format_f32;
        cfg.playback.channels = 2;
        cfg.sampleRate = outputRate;
        cfg.dataCallback = playback;
        if (ma_device_init(nullptr, &cfg, &mixer->device) != MA_SUCCESS)
        {
            shutdown();
            return nullptr;
        }
        mixer->online = true;
        const auto &p = mixer->device.playback;
        if (p.internalSampleRate)
            mixer->latency = int(1000ULL*p.internalPeriodSizeInFrames*p.internalPeriods/p.internalSampleRate);
        if (ma_device_start(&mixer->device) != MA_SUCCESS)
            shutdown();
        return mixer;
    }

    void shutdown()
    {
        if (!mixer)
            return;
        if (mixer->online)
            ma_device_uninit(&mixer->device);
        while (mixer->head)
            AIL_release_sample_handle(mixer->head);
        delete mixer;
        mixer = nullptr;
    }

    void listener(float x, float y, float z, float fx, float fy, float fz, float ux, float uy, float uz)
    {
        Guard guard;
        if (!mixer) return;
        mixer->listener = {x,y,z};
        mixer->right = {uy*fz-uz*fy, uz*fx-ux*fz, ux*fy-uy*fx};
    }

    void mix(float *out, unsigned frames)
    {
        memset(out, 0, frames*2*sizeof(float));
        Guard guard;
        if (!mixer) return;
        for (GameVoice *s = mixer->head; s; s = s->next)
            if (s->playing)
                s->render(out, frames, mixer->listener, mixer->right);
        for (unsigned i = 0; i < frames*2; ++i)
            out[i] = out[i] > 1 ? 1 : out[i] < -1 ? -1 : out[i];
    }

    void service()
    {
        // Completion may delete this voice or another one. Re-scan after each callback.
        while (mixer)
        {
            GameVoice *s;
            GameEndCallback cb;
            {
                Guard guard;
                s = mixer->head;
                while (s && !s->pending) s = s->next;
                if (!s) break;
                s->pending = false;
                cb = s->callback;
            }
            if (cb) cb(s);
        }
    }

    bool describe(const void *data, unsigned size, GameSoundInfo &info)
    {
        ma_decoder decoder;
        if (ma_decoder_init_memory(data, size, nullptr, &decoder) != MA_SUCCESS)
            return false;
        ma_uint64 frames = 0;
        ma_decoder_get_length_in_pcm_frames(&decoder, &frames);
        int bytes = ma_get_bytes_per_sample(decoder.outputFormat);
        int channels = decoder.outputChannels;
        info = {bytes*8, bytes*channels, channels, int(frames*channels*bytes),
                size >= 4 && !memcmp(data, "RIFF", 4) ? 1 : 85,
                int(decoder.outputSampleRate), int(frames)};
        ma_decoder_uninit(&decoder);
        return frames != 0;
    }
}

HSAMPLE AIL_allocate_sample_handle(HDIGDRIVER driver)
{
    if (!driver || driver != mixer) return nullptr;
    GameVoice *s = new GameVoice;
    Guard guard;
    s->next = driver->head;
    driver->head = s;
    return s;
}

void AIL_release_sample_handle(HSAMPLE s)
{
    if (!mixer || !s) return;
    {
        Guard guard;
        GameVoice **link = &mixer->head;
        while (*link && *link != s) link = &(*link)->next;
        if (!*link) return;
        *link = s->next;
    }
    delete s;
}

int AIL_set_named_sample_file(HSAMPLE s, const char *, const void *data, unsigned bytes, int)
{
    if (!s) return 0;
    AIL_stop_sample(s);
    return s->load(data, bytes);
}

void AIL_start_sample(HSAMPLE s)
{
    Guard guard;
    if (!s || !s->encoded) return;
    s->cursor = 0;
    s->remaining = s->repeats;
    s->pending = false;
    s->playing = true;
}

void AIL_stop_sample(HSAMPLE s)
{
    Guard guard;
    if (s) s->playing = s->pending = false;
}

int AIL_sample_status(HSAMPLE s)
{
    Guard guard;
    return s && s->playing ? SMP_PLAYING : SMP_DONE;
}

void AIL_register_EOS_callback(HSAMPLE s, GameEndCallback cb)
{
    Guard guard;
    if (s) s->callback = cb;
}

void AIL_set_sample_volume_levels(HSAMPLE s, float l, float r)
{
    Guard guard;
    if (s) { s->left = l; s->right = r; }
}

void AIL_sample_volume_levels(HSAMPLE s, float *l, float *r)
{
    Guard guard;
    *l = s ? s->left : 0;
    *r = s ? s->right : 0;
}

int AIL_sample_playback_rate(HSAMPLE s)
{
    Guard guard;
    return s ? s->rate : 0;
}

void AIL_set_sample_playback_rate(HSAMPLE s, int rate)
{
    Guard guard;
    if (s && rate > 0) s->rate = rate;
}

void AIL_set_sample_loop_count(HSAMPLE s, int count)
{
    Guard guard;
    if (s) s->repeats = s->remaining = count;
}

void AIL_set_sample_loop_block(HSAMPLE s, int begin, int end)
{
    Guard guard;
    if (!s || begin < 0 || !s->bytes) return;
    // Music table offsets are encoded bytes. Proportional for variable-rate files.
    ma_uint64 a = s->length * begin / s->bytes;
    ma_uint64 b = end <= 0 || unsigned(end) >= s->bytes ? s->length : s->length * end / s->bytes;
    if (a < b) { s->loopBegin = a; s->loopEnd = b; }
}

void AIL_sample_ms_position(HSAMPLE s, int *total, int *current)
{
    Guard guard;
    *total = *current = 0;
    if (!s || !s->sampleRate) return;
    *total = int(s->length * 1000 / s->sampleRate);
    *current = s->cursor >= s->length ? *total : int(s->cursor * 1000 / s->sampleRate);
}

void AIL_set_sample_ms_position(HSAMPLE s, int ms)
{
    Guard guard;
    if (s && ms >= 0) s->cursor = double(ms) * s->sampleRate / 1000;
}

int AIL_sample_position(HSAMPLE s)
{
    Guard guard;
    return s && s->length ? int(s->cursor * s->bytes / s->length) : 0;
}

void AIL_set_sample_position(HSAMPLE s, int offset)
{
    Guard guard;
    if (s && offset >= 0 && s->bytes) s->cursor = double(offset) * s->length / s->bytes;
}

void AIL_set_sample_3D_position(HSAMPLE s, float x, float y, float z)
{
    Guard guard;
    if (s) { s->spatial = true; s->pos = {x,y,z}; }
}

void AIL_set_sample_obstruction(HSAMPLE s, float value)
{
    Guard guard;
    if (s) s->obstruction = value;
}

void AIL_set_sample_occlusion(HSAMPLE s, float value)
{
    Guard guard;
    if (s) s->occlusion = value;
}

void AIL_set_sample_reverb_levels(HSAMPLE s, float dry, float)
{
    Guard guard;
    if (s) s->dry = dry;
}

void AIL_sample_reverb_levels(HSAMPLE s, float *dry, float *wet)
{
    Guard guard;
    *dry = s ? s->dry : 0;
    *wet = 0;
}
