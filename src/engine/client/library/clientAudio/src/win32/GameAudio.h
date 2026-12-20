#pragma once

// Private migration boundary for clientAudio. No SDK headers or runtime imports.
// Keep opaque handles so existing Sound2 and sample maps can own their lifetimes.
struct GameMixer;
struct GameVoice;
typedef GameMixer *HDIGDRIVER;
typedef GameVoice *HSAMPLE;
typedef GameVoice *HSTREAM;
typedef unsigned int U32;
typedef int S32;
typedef float F32;
typedef int HPROVIDER;
typedef void (__stdcall *GameEndCallback)(GameVoice *);

enum { SMP_DONE, SMP_PLAYING };
enum { AIL_FILE_SEEK_BEGIN, AIL_FILE_SEEK_CURRENT, AIL_FILE_SEEK_END };
enum MSS_MC_SPEC { MSS_MC_USE_SYSTEM_CONFIG, MSS_MC_HEADPHONES, MSS_MC_STEREO,
    MSS_MC_40_DISCRETE, MSS_MC_51_DISCRETE, MSS_MC_61_DISCRETE, MSS_MC_71_DISCRETE,
    MSS_MC_81_DISCRETE, MSS_MC_DOLBY_SURROUND };

struct GameSoundInfo
{
    int bits, block_size, channels, data_len, format, rate, samples;
};

namespace GameAudio
{
    HDIGDRIVER start(bool offline = false);
    void shutdown();
    void mix(float *output, unsigned frames);
    bool describe(const void *data, unsigned bytes, GameSoundInfo &info);
    const char *version();
    void listener(float x, float y, float z, float fx, float fy, float fz, float ux, float uy, float uz);
    void service();
    int latency();
    int cpu();
    int delay();
    void lock();
    void unlock();
}

// Shared operations for resident samples and incrementally decoded music.
HSAMPLE AIL_allocate_sample_handle(HDIGDRIVER);
void AIL_release_sample_handle(HSAMPLE);
int AIL_set_named_sample_file(HSAMPLE, const char *, const void *, unsigned bytes, int);
void AIL_start_sample(HSAMPLE);
void AIL_stop_sample(HSAMPLE);
int AIL_sample_status(HSAMPLE);
void AIL_register_EOS_callback(HSAMPLE, GameEndCallback);
void AIL_set_sample_volume_levels(HSAMPLE, float left, float right);
void AIL_sample_volume_levels(HSAMPLE, float *left, float *right);
int AIL_sample_playback_rate(HSAMPLE);
void AIL_set_sample_playback_rate(HSAMPLE, int rate);
void AIL_set_sample_loop_count(HSAMPLE, int count);
void AIL_set_sample_loop_block(HSAMPLE, int begin, int end);
void AIL_sample_ms_position(HSAMPLE, int *total, int *current);
void AIL_set_sample_ms_position(HSAMPLE, int ms);
int AIL_sample_position(HSAMPLE);
void AIL_set_sample_position(HSAMPLE, int offset);
void AIL_set_sample_3D_position(HSAMPLE, float x, float y, float z);
void AIL_set_sample_obstruction(HSAMPLE, float value);
void AIL_set_sample_occlusion(HSAMPLE, float value);
void AIL_set_sample_reverb_levels(HSAMPLE, float dry, float wet);
void AIL_sample_reverb_levels(HSAMPLE, float *dry, float *wet);
inline HSAMPLE AIL_stream_sample_handle(HSTREAM s) { return s; }
inline void AIL_close_stream(HSTREAM s) { AIL_release_sample_handle(s); }
inline void AIL_start_stream(HSTREAM s) { AIL_start_sample(s); }
inline void AIL_end_sample(HSAMPLE s) { AIL_stop_sample(s); }
inline int AIL_stream_status(HSTREAM s) { return AIL_sample_status(s); }
inline void AIL_register_stream_callback(HSTREAM s, GameEndCallback cb) { AIL_register_EOS_callback(s, cb); }
inline void AIL_stream_ms_position(HSTREAM s, int *total, int *pos) { AIL_sample_ms_position(s, total, pos); }
inline void AIL_set_stream_ms_position(HSTREAM s, int ms) { AIL_set_sample_ms_position(s, ms); }
inline void AIL_set_stream_loop_count(HSTREAM s, int n) { AIL_set_sample_loop_count(s, n); }
inline void AIL_set_stream_loop_block(HSTREAM s, int a, int b) { AIL_set_sample_loop_block(s, a, b); }
