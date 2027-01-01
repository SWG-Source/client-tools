#pragma once

// Private migration boundary for clientAudio. No SDK headers or runtime imports.
// Keep opaque handles so existing Sound2 and sample maps can own their lifetimes.
#if !defined(_WIN32) && !defined(__stdcall)
#define __stdcall
#endif

struct GameMixer;
struct GameVoice;
typedef GameMixer *HDIGDRIVER;
typedef GameVoice *HSAMPLE;
typedef GameVoice *HSTREAM;
typedef unsigned int U32;
// The x64 audio client uses pointer-sized Miles integers for file handles.
typedef __PTRDIFF_TYPE__ SINTa;
typedef unsigned __PTRDIFF_TYPE__ UINTa;
typedef int S32;
typedef float F32;
typedef int HPROVIDER;
typedef void (__stdcall *GameEndCallback)(GameVoice *);

enum { SMP_DONE, SMP_PLAYING };
enum { AIL_FILE_SEEK_BEGIN, AIL_FILE_SEEK_CURRENT, AIL_FILE_SEEK_END };
// Speaker configurations: the values of Mss.h (7.2a), so options and logs match the Miles build.
enum MSS_MC_SPEC
{
    MSS_MC_INVALID = 0, MSS_MC_MONO = 1, MSS_MC_STEREO = 2, MSS_MC_USE_SYSTEM_CONFIG = 0x10,
    MSS_MC_HEADPHONES = 0x20, MSS_MC_DOLBY_SURROUND = 0x30, MSS_MC_SRS_CIRCLE_SURROUND = 0x40,
    MSS_MC_40_DTS = 0x48, MSS_MC_40_DISCRETE = 0x50, MSS_MC_51_DTS = 0x58, MSS_MC_51_DISCRETE = 0x60,
    MSS_MC_61_DISCRETE = 0x70, MSS_MC_71_DISCRETE = 0x80, MSS_MC_81_DISCRETE = 0x90,
    MSS_MC_DIRECTSOUND3D = 0xA0, MSS_MC_EAX2 = 0xC0, MSS_MC_EAX3 = 0xD0, MSS_MC_EAX4 = 0xE0
};

// Miles room types (same values as mss.h; they are the EAX 1.0 environments).
enum
{
    ENVIRONMENT_GENERIC, ENVIRONMENT_PADDEDCELL, ENVIRONMENT_ROOM, ENVIRONMENT_BATHROOM,
    ENVIRONMENT_LIVINGROOM, ENVIRONMENT_STONEROOM, ENVIRONMENT_AUDITORIUM, ENVIRONMENT_CONCERTHALL,
    ENVIRONMENT_CAVE, ENVIRONMENT_ARENA, ENVIRONMENT_HANGAR, ENVIRONMENT_CARPETEDHALLWAY,
    ENVIRONMENT_HALLWAY, ENVIRONMENT_STONECORRIDOR, ENVIRONMENT_ALLEY, ENVIRONMENT_FOREST,
    ENVIRONMENT_CITY, ENVIRONMENT_MOUNTAINS, ENVIRONMENT_QUARRY, ENVIRONMENT_PLAIN,
    ENVIRONMENT_PARKINGLOT, ENVIRONMENT_SEWERPIPE, ENVIRONMENT_UNDERWATER, ENVIRONMENT_DRUGGED,
    ENVIRONMENT_DIZZY, ENVIRONMENT_PSYCHOTIC, ENVIRONMENT_COUNT
};

struct GameSoundInfo
{
    int bits, block_size, channels, data_len, format, rate, samples;
};

#if defined(__EMSCRIPTEN__) || defined(SWG_MOVIE_AUDIO_HOOKS)
// Movie (Bink/FFmpeg) audio for the wasm build, replacing Heron's waveOut queue there.
// 16-bit PCM in, mixed by GameAudio at unity gain; not an AIL voice, so category, music
// and silenceAllNonBackgroundMusic volumes never touch it. On Win32 movies keep waveOut.
extern "C"
{
    void *swg_movie_audio_open(int rate, int channels);
    int swg_movie_audio_write(void *stream, const short *pcm, int count);
    void swg_movie_audio_pause(void *stream, int paused);
    void swg_movie_audio_reset(void *stream);
    void swg_movie_audio_close(void *stream);
    void swg_movie_audio_sync(void *stream, long long frame);
}
#endif

namespace GameAudio
{
    // spec: the MSS_MC_SPEC the game asks Miles for (Audio.cpp getProviderSpec). Specs GameAudio does not
    // model open as MSS_MC_STEREO, as Audio.cpp's Miles fallback does. Offline mixers (tests) output the
    // spec's physical channels; a device gets them directly or through the Windows downmix (GameAudio.cpp).
    HDIGDRIVER start(bool offline = false, int spec = MSS_MC_STEREO);
    int channels();   // floats per frame that mix() writes
    int speakers();   // the MSS_MC_SPEC in use (never MSS_MC_USE_SYSTEM_CONFIG)
    void shutdown();
    void mix(float *output, unsigned frames);
    void tagBackpack(HSAMPLE sample, unsigned ticket);
    unsigned heardBackpack();
    bool describe(const void *data, unsigned bytes, GameSoundInfo &info);
    const char *version();
    void listener(float x, float y, float z, float fx, float fy, float fz, float ux, float uy, float uz);
    void service();
    int latency();
    int cpu();
    int delay();
    void lock();
    void unlock();
    // Sounds started between the two begin in the same mixing step (game thread only).
    void beginStarts();
    void endStarts();
    // Unchanged settings and questions about a voice do not wait for the mixer (default on).
    void setQuickCalls(bool on);
    // A stream read and indexed on another thread. prepareStream takes data (new unsigned char[]) in every case and
    // returns NULL when it is not a sound; the result goes to attachStream (deleted when that returns false) or to
    // discardStream.
    HSTREAM prepareStream(unsigned char *data, unsigned bytes);
    bool attachStream(HDIGDRIVER driver, HSTREAM stream);
    void discardStream(HSTREAM stream);
    HSTREAM copyStream(HSTREAM stream);   // of a prepared stream that is not attached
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

// Miles 7.2a 3D/environment model (MSS_MC_STEREO software mixer), measured against the game's own
// mss32.dll; see tests/miles_parity.py and NOTES-audio.md. Distances in Miles units (meters),
// velocities in units per millisecond.
void AIL_set_sample_3D_distances(HSAMPLE, float max_dist, float min_dist, int auto_3D_wet_atten);
void AIL_sample_3D_distances(HSAMPLE, float *max_dist, float *min_dist, int *auto_3D_wet_atten);
void AIL_set_sample_3D_velocity_vector(HSAMPLE, float dx_per_ms, float dy_per_ms, float dz_per_ms);
void AIL_set_sample_exclusion(HSAMPLE, float exclusion);
void AIL_set_sample_low_pass_cut_off(HSAMPLE, float cut_off);
float AIL_sample_obstruction(HSAMPLE);
float AIL_sample_occlusion(HSAMPLE);
void AIL_set_listener_3D_velocity_vector(HDIGDRIVER, float dx_per_ms, float dy_per_ms, float dz_per_ms);
void AIL_set_3D_rolloff_factor(HDIGDRIVER, float factor);
float AIL_3D_rolloff_factor(HDIGDRIVER);
void AIL_set_3D_doppler_factor(HDIGDRIVER, float factor);
float AIL_3D_doppler_factor(HDIGDRIVER);
void AIL_set_3D_distance_factor(HDIGDRIVER, float factor);
float AIL_3D_distance_factor(HDIGDRIVER);
void AIL_speaker_configuration(HDIGDRIVER, S32 *physical_channels, S32 *logical_channels, F32 *falloff_power, MSS_MC_SPEC *spec);
void AIL_set_room_type(HDIGDRIVER, int room_type);
int AIL_room_type(HDIGDRIVER);
void AIL_set_digital_master_reverb(HDIGDRIVER, float reverb_time, float reverb_predelay, float reverb_damping);
void AIL_digital_master_reverb(HDIGDRIVER, float *reverb_time, float *reverb_predelay, float *reverb_damping);
void AIL_set_digital_master_reverb_levels(HDIGDRIVER, float dry_level, float wet_level);
void AIL_digital_master_reverb_levels(HDIGDRIVER, float *dry_level, float *wet_level);
inline HSAMPLE AIL_stream_sample_handle(HSTREAM s) { return s; }
inline void AIL_close_stream(HSTREAM s) { AIL_release_sample_handle(s); }
inline void AIL_start_stream(HSTREAM s) { AIL_start_sample(s); }
inline void AIL_end_sample(HSAMPLE s) { AIL_stop_sample(s); }
inline int AIL_stream_status(HSTREAM s) { return AIL_sample_status(s); }
inline void AIL_register_stream_callback(HSTREAM s, GameEndCallback cb) { AIL_register_EOS_callback(s, cb); }
inline void AIL_stream_ms_position(HSTREAM s, int *total, int *pos) { AIL_sample_ms_position(s, total, pos); }
inline void AIL_set_stream_ms_position(HSTREAM s, int ms) { AIL_set_sample_ms_position(s, ms); }
inline void AIL_set_stream_loop_count(HSTREAM s, int n) { AIL_set_sample_loop_count(s, n); }
void AIL_set_stream_loop_block(HSTREAM, int begin, int end);
