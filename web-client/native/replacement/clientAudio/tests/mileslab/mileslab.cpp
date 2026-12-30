// Miles 7.2a measurement harness (Win32, run under a sandboxed Wine; see sandbox.sh).
// Loads the game's own mss32.dll copy, never the game folder. Functions resolve by their stdcall
// export names, typed from the SDK's Mss.h. <spec> is an MSS_MC_SPEC (0x60 = 5.1). Modes:
//   mileslab calc <spec>              positioner/Doppler/room tables from documented API calls
//   mileslab grid|gridmc <spec>       AIL_calculate_3D_channel_levels on a sphere grid (stereo / every speaker)
//   mileslab levels <spec>            AIL_sample_output_levels for 2D mono, 2D stereo and 3D voices over volume levels
//   mileslab play <spec> key=value... one scripted scene through the real Miles mixer (chans=2: stereo source)
#include <windows.h>
#include "Mss.h"
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

static HMODULE mss;
static FARPROC find(const char *name)
{
    char buf[128];
    for (int n = 0; n <= 128; n += 4)
    {
        snprintf(buf, sizeof buf, "_%s@%d", name, n);
        if (FARPROC p = GetProcAddress(mss, buf)) return p;
    }
    if (FARPROC p = GetProcAddress(mss, name)) return p;
    fprintf(stderr, "missing export %s\n", name); exit(3);
}
#define M(fn) (reinterpret_cast<decltype(&fn)>(find(#fn)))

static float arg(int argc, char **argv, const char *key, float def)
{
    size_t k = strlen(key);
    for (int i = 0; i < argc; ++i)
        if (!strncmp(argv[i], key, k) && argv[i][k] == '=') return float(atof(argv[i] + k + 1));
    return def;
}
static std::string sarg(int argc, char **argv, const char *key, const char *def)
{
    size_t k = strlen(key);
    for (int i = 0; i < argc; ++i)
        if (!strncmp(argv[i], key, k) && argv[i][k] == '=') return argv[i] + k + 1;
    return def;
}

// Mono 16-bit WAV image. noise: white noise (LCG); tone: sine; burst: 100 ms noise then silence.
static std::vector<unsigned char> wav(const std::string &kind, int rate, float seconds, float freq, float amp, int channels = 1)
{
    int frames = int(rate*seconds);
    std::vector<short> pcm(frames*channels);
    unsigned s = 12345;
    for (int i = 0; i < frames*channels; ++i)
    {
        double v;
        // Stereo: left carries the signal, right a tone at 3x the frequency (distinguishes routing).
        if (channels == 2 && (i & 1)) { pcm[i] = short(lrint(amp*32767*sin(2*M_PI*freq*3*(i/2)/rate))); continue; }
        int const k = channels == 2 ? i/2 : i;
        if (kind == "tone") v = sin(2*M_PI*freq*k/rate);
        else if (kind == "click") v = k == 0 ? 1.0/amp : 0;     // full-scale single sample
        else
        {
            s = s*1664525u + 1013904223u;
            v = ((s >> 8) & 0xffff)/32768.0 - 1.0;
            if (kind == "burst" && k > rate/10) v = 0;
        }
        pcm[i] = short(lrint(v*amp*32767));
    }
    std::vector<unsigned char> w(44 + frames*2*channels);
    auto put32 = [&](int o, unsigned v){ memcpy(&w[o], &v, 4); };
    auto put16 = [&](int o, unsigned short v){ memcpy(&w[o], &v, 2); };
    memcpy(&w[0], "RIFF", 4); put32(4, 36 + frames*2*channels); memcpy(&w[8], "WAVEfmt ", 8);
    put32(16, 16); put16(20, 1); put16(22, channels); put32(24, rate); put32(28, rate*2*channels); put16(32, 2*channels); put16(34, 16);
    memcpy(&w[36], "data", 4); put32(40, frames*2*channels);
    memcpy(&w[44], pcm.data(), frames*2*channels);
    return w;
}

static HDIGDRIVER open(int spec)
{
    M(AIL_set_redist_directory)("miles");
    M(AIL_startup)();
    HDIGDRIVER dig = M(AIL_open_digital_driver)(22050, 16, spec, 0);   // Audio.cpp getFrequency/getBits
    if (!dig) { printf("open failed: %s\n", M(AIL_last_error)()); exit(4); }
    S32 phys = 0, logical = 0; F32 falloff = 0; MSS_MC_SPEC chosen = MSS_MC_INVALID;
    MSSVECTOR3D *spk = M(AIL_speaker_configuration)(dig, &phys, &logical, &falloff, &chosen);
    printf("driver rate=%d hw_format=%d spec=0x%x physical=%d logical=%d falloff_power=%g\n",
           dig->DMA_rate, dig->hw_format, chosen, phys, logical, falloff);
    for (int i = 0; spk && i < logical; ++i)
        printf("speaker %d at (%.4f %.4f %.4f)\n", i, spk[i].x, spk[i].y, spk[i].z);
    printf("rolloff=%g doppler=%g distance_factor=%g room=%d master dry=%g wet=%g\n",
           M(AIL_3D_rolloff_factor)(dig), M(AIL_3D_doppler_factor)(dig), M(AIL_3D_distance_factor)(dig),
           M(AIL_room_type)(dig), dig->master_dry, dig->master_wet);
    return dig;
}

static int calcp(HDIGDRIVER dig)
{
    // Panning law versus falloff power, on a sphere grid (az 0..355 step 15, elevation -60..60 step 30).
    MSSVECTOR3D up{0,1,0}, face{0,0,1}, origin{0,0,0}, sface{0,0,-1};
    F32 lv[MAX_SPEAKERS]; MSS_SPEAKER const *arr = nullptr;
    const float powers[] = {1, 2, 3, 4};
    for (float pw : powers)
    {
        M(AIL_set_speaker_configuration)(dig, nullptr, 0, pw);
        for (int e = -60; e <= 60; e += 30)
            for (int a = 0; a < 360; a += 15)
            {
                MSSVECTOR3D p{float(cos(e*M_PI/180)*sin(a*M_PI/180)), float(sin(e*M_PI/180)), float(cos(e*M_PI/180)*cos(a*M_PI/180))};
                M(AIL_calculate_3D_channel_levels)(dig, lv, &arr, &p, &sface, &up, 360, 360, 1, 1000, 1, &origin, &face, &up, 0, nullptr, nullptr);
                printf("pw=%g e=%d a=%d %.6f %.6f\n", pw, e, a, lv[0], lv[1]);
            }
    }
    return 0;
}

static int grid(HDIGDRIVER dig)
{
    // Default (falloff power 3) stereo positioner on a dense sphere grid; az step 1 deg, elevation step 5 deg.
    MSSVECTOR3D up{0,1,0}, face{0,0,1}, origin{0,0,0}, sface{0,0,-1};
    F32 lv[MAX_SPEAKERS]; MSS_SPEAKER const *arr = nullptr;
    for (int e = -90; e <= 90; e += 5)
        for (int a = 0; a < 360; a += 1)
        {
            MSSVECTOR3D p{float(cos(e*M_PI/180)*sin(a*M_PI/180)), float(sin(e*M_PI/180)), float(cos(e*M_PI/180)*cos(a*M_PI/180))};
            M(AIL_calculate_3D_channel_levels)(dig, lv, &arr, &p, &sface, &up, 360, 360, 1, 1000, 1, &origin, &face, &up, 0, nullptr, nullptr);
            printf("g %d %d %.7f %.7f\n", e, a, lv[0], lv[1]);
        }
    // Off-grid checks (az, el in tenths) and the degenerate source-at-listener case.
    for (int i = 0; i < 400; ++i)
    {
        float a = float((i*7919) % 3600)/10, e = float(((i*104729) % 1800) - 900)/10;
        MSSVECTOR3D p{float(cos(e*M_PI/180)*sin(a*M_PI/180))*3, float(sin(e*M_PI/180))*3, float(cos(e*M_PI/180)*cos(a*M_PI/180))*3};
        M(AIL_calculate_3D_channel_levels)(dig, lv, &arr, &p, &sface, &up, 360, 360, 1, 1000, 1, &origin, &face, &up, 0, nullptr, nullptr);
        printf("c %.1f %.1f %.7f %.7f\n", e, a, lv[0], lv[1]);
    }
    M(AIL_calculate_3D_channel_levels)(dig, lv, &arr, &origin, &sface, &up, 360, 360, 1, 1000, 1, &origin, &face, &up, 0, nullptr, nullptr);
    printf("origin %.7f %.7f\n", lv[0], lv[1]);
    // Rotated listener: facing +x, up +y; source at +x (ahead) and +z (left of listener in left-handed coords?).
    MSSVECTOR3D lf{1,0,0}, px{1,0,0}, pz{0,0,1}, pmz{0,0,-1};
    M(AIL_calculate_3D_channel_levels)(dig, lv, &arr, &px, &sface, &up, 360, 360, 1, 1000, 1, &origin, &lf, &up, 0, nullptr, nullptr);
    printf("rot ahead %.7f %.7f\n", lv[0], lv[1]);
    M(AIL_calculate_3D_channel_levels)(dig, lv, &arr, &pz, &sface, &up, 360, 360, 1, 1000, 1, &origin, &lf, &up, 0, nullptr, nullptr);
    printf("rot +z %.7f %.7f\n", lv[0], lv[1]);
    M(AIL_calculate_3D_channel_levels)(dig, lv, &arr, &pmz, &sface, &up, 360, 360, 1, 1000, 1, &origin, &lf, &up, 0, nullptr, nullptr);
    printf("rot -z %.7f %.7f\n", lv[0], lv[1]);
    return 0;
}

static int probe(HDIGDRIVER dig)
{
    // Defaults of a fresh 3D sample, and Doppler as the real sample path computes it (S3D.doppler_shift)
    // for several velocities and driver Doppler/distance factors.
    std::vector<unsigned char> image = wav("tone", 22050, 2, 1000, 0.1f);
    HSAMPLE s = M(AIL_allocate_sample_handle)(dig);
    M(AIL_set_named_sample_file)(s, ".wav", image.data(), (U32)image.size(), 0);
    F32 mx = 0, mn = 0; S32 aw = -1;
    M(AIL_sample_3D_distances)(s, &mx, &mn, &aw);
    F32 dry = 0, wet = 0; M(AIL_sample_reverb_levels)(s, &dry, &wet);
    printf("defaults max=%g min=%g auto_wet=%d dry=%g wet=%g obstruction=%g occlusion=%g\n", mx, mn, aw, dry, wet,
           M(AIL_sample_obstruction)(s), M(AIL_sample_occlusion)(s));
    M(AIL_set_listener_3D_position)(dig, 0, 0, 0);
    M(AIL_set_listener_3D_orientation)(dig, 0, 0, 1, 0, 1, 0);
    M(AIL_set_sample_3D_position)(s, 0, 0, 10);
    M(AIL_set_sample_3D_distances)(s, 1000, 1, 1);
    M(AIL_set_sample_volume_levels)(s, 0.01f, 0.01f);   // audible-path processing; volume 0 freezes 3D state
    M(AIL_set_sample_loop_count)(s, 0);
    M(AIL_start_sample)(s);
    const float vs[] = {-1.0f, -0.36f, -0.35f, -0.3f, -0.05f, 0.05f, 0.3f, 0.36f, 1.0f};
    const float fs[][2] = {{1,1},{2,1},{0,1},{1,2},{1,0.5f}};
    for (auto &f : fs)
        for (float v : vs)
        {
            M(AIL_set_3D_doppler_factor)(dig, f[0]);
            M(AIL_set_3D_distance_factor)(dig, f[1]);
            M(AIL_set_sample_3D_velocity_vector)(s, 0, 0, v);
            M(AIL_set_listener_3D_velocity_vector)(dig, 0, 0, 0);
            Sleep(120);
            printf("probe dopf=%g distf=%g v=%g valid=%d shift=%.6f rate=%d\n", f[0], f[1], v, s->S3D.doppler_valid, s->S3D.doppler_shift, M(AIL_sample_playback_rate)(s));
        }
    M(AIL_set_3D_doppler_factor)(dig, 1); M(AIL_set_3D_distance_factor)(dig, 1);
    M(AIL_set_sample_3D_velocity_vector)(s, 0, 0, 0);
    M(AIL_set_listener_3D_velocity_vector)(dig, 0, 0, 0.05f);
    Sleep(120);
    printf("probe listener v=0.05 shift=%.6f\n", s->S3D.doppler_shift);
    M(AIL_set_sample_3D_velocity_vector)(s, 0, 0, 0.05f);
    Sleep(120);
    printf("probe both v=0.05 shift=%.6f\n", s->S3D.doppler_shift);
    M(AIL_release_sample_handle)(s);
    return 0;
}

static int gridmc(HDIGDRIVER dig)
{
    // Every logical speaker of the open configuration, on the same sphere grid as `grid`.
    MSSVECTOR3D up{0,1,0}, face{0,0,1}, origin{0,0,0}, sface{0,0,-1};
    F32 lv[MAX_SPEAKERS]; MSS_SPEAKER const *arr = nullptr;
    int n = 0;
    for (int e = -90; e <= 90; e += 5)
        for (int a = 0; a < 360; a += 1)
        {
            MSSVECTOR3D p{float(cos(e*M_PI/180)*sin(a*M_PI/180)), float(sin(e*M_PI/180)), float(cos(e*M_PI/180)*cos(a*M_PI/180))};
            n = M(AIL_calculate_3D_channel_levels)(dig, lv, &arr, &p, &sface, &up, 360, 360, 1, 1000, 1, &origin, &face, &up, 0, nullptr, nullptr);
            printf("g %d %d", e, a); for (int i = 0; i < n; ++i) printf(" %.7f", lv[i]); printf("\n");
        }
    printf("speakers"); for (int i = 0; i < n && arr; ++i) printf(" %d", (int)arr[i]); printf("\n");
    for (int i = 0; i < 400; ++i)
    {
        float a = float((i*7919) % 3600)/10, e = float(((i*104729) % 1800) - 900)/10;
        MSSVECTOR3D p{float(cos(e*M_PI/180)*sin(a*M_PI/180))*3, float(sin(e*M_PI/180))*3, float(cos(e*M_PI/180)*cos(a*M_PI/180))*3};
        n = M(AIL_calculate_3D_channel_levels)(dig, lv, &arr, &p, &sface, &up, 360, 360, 1, 1000, 1, &origin, &face, &up, 0, nullptr, nullptr);
        printf("c %.1f %.1f", e, a); for (int k = 0; k < n; ++k) printf(" %.7f", lv[k]); printf("\n");
    }
    n = M(AIL_calculate_3D_channel_levels)(dig, lv, &arr, &origin, &sface, &up, 360, 360, 1, 1000, 1, &origin, &face, &up, 0, nullptr, nullptr);
    printf("origin"); for (int k = 0; k < n; ++k) printf(" %.7f", lv[k]); printf("\n");
    return 0;
}

static int levels(HDIGDRIVER dig)
{
    // Final per-speaker output levels (AIL_sample_output_levels) of a playing 2D mono, 2D stereo and 3D
    // mono sample for a grid of AIL_set_sample_volume_levels values.
    S32 phys = 0, logical = 0; F32 fp = 0; MSS_MC_SPEC chosen = MSS_MC_INVALID;
    MSSVECTOR3D *spk = M(AIL_speaker_configuration)(dig, &phys, &logical, &fp, &chosen);
    (void)spk;
    MSSVECTOR3D up{0,1,0}, face{0,0,1}, origin{0,0,0}, sface{0,0,-1}, ahead{0,0,1};
    F32 tmp[MAX_SPEAKERS]; MSS_SPEAKER const *order = nullptr;
    M(AIL_calculate_3D_channel_levels)(dig, tmp, &order, &ahead, &sface, &up, 360, 360, 1, 1000, 1, &origin, &face, &up, 0, nullptr, nullptr);
    printf("speakers"); for (int i = 0; i < logical; ++i) printf(" %d", (int)order[i]); printf("\n");
    const float vs[] = {0, 0.1f, 0.25f, 0.5f, 0.75f, 1};
    for (int kind = 0; kind < 3; ++kind)
    {
        std::vector<unsigned char> image = wav("noise", 22050, 1, 1000, 0.1f, kind == 1 ? 2 : 1);
        HSAMPLE s = M(AIL_allocate_sample_handle)(dig);
        M(AIL_set_named_sample_file)(s, ".wav", image.data(), (U32)image.size(), 0);
        if (kind == 2) { M(AIL_set_sample_3D_position)(s, 0, 0, 1); M(AIL_set_sample_3D_distances)(s, 1000, 1, 1); }
        M(AIL_set_sample_loop_count)(s, 0);
        M(AIL_set_sample_volume_levels)(s, 1, 1);
        M(AIL_start_sample)(s);
        for (float l : vs)
            for (float r : vs)
            {
                M(AIL_set_sample_volume_levels)(s, l, r);
                Sleep(60);
                MSS_SPEAKER src[2*MAX_SPEAKERS], dst[2*MAX_SPEAKERS]; F32 lv[2*MAX_SPEAKERS];
                for (int c = 0; c < 2; ++c)
                    for (int i = 0; i < logical; ++i) { src[c*logical+i] = (MSS_SPEAKER)c; dst[c*logical+i] = order[i]; }
                M(AIL_sample_output_levels)(s, src, dst, lv, 2*logical);
                printf("lv %s l=%g r=%g", kind == 0 ? "mono2d" : kind == 1 ? "stereo2d" : "mono3d", l, r);
                for (int i = 0; i < 2*logical; ++i) printf(" %.6f", lv[i]);
                printf("\n");
            }
        M(AIL_release_sample_handle)(s);
    }
    return 0;
}

static int calc(HDIGDRIVER dig)
{
    MSSVECTOR3D up{0,1,0}, face{0,0,1}, origin{0,0,0}, sface{0,0,-1};
    F32 lv[MAX_SPEAKERS]; MSS_SPEAKER const *arr = nullptr;
    // Panning law: unit distance (min 1), every 5 degrees; 0 = ahead (+z), 90 = right (+x).
    for (int roll = 0; roll <= 1; ++roll)
        for (int a = 0; a < 360; a += 5)
        {
            MSSVECTOR3D p{float(sin(a*M_PI/180)), 0, float(cos(a*M_PI/180))};
            int n = M(AIL_calculate_3D_channel_levels)(dig, lv, &arr, &p, &sface, &up, 360, 360, 1, 1000, 1, &origin, &face, &up, float(roll), nullptr, nullptr);
            printf("pan roll=%d angle=%d n=%d", roll, a, n);
            for (int i = 0; i < n; ++i) printf(" %.6f", lv[i]);
            printf("\n");
        }
    // Elevation: straight up / down.
    for (int e = -90; e <= 90; e += 45)
    {
        MSSVECTOR3D p{0, float(sin(e*M_PI/180)), float(cos(e*M_PI/180))};
        int n = M(AIL_calculate_3D_channel_levels)(dig, lv, &arr, &p, &sface, &up, 360, 360, 1, 1000, 1, &origin, &face, &up, 0, nullptr, nullptr);
        printf("elev angle=%d n=%d", e, n); for (int i = 0; i < n; ++i) printf(" %.6f", lv[i]); printf("\n");
    }
    // Distance: ahead, min 2, max 8 (SWG: max = min * 2^(fallOffPower-1), power 3), rolloff 0 and 1, and 0.5/2.
    const float ds[] = {0.5f,1,2,3,4,6,7.9f,8,8.1f,16,32,100};
    const float rolls[] = {0, 0.5f, 1, 2};
    for (float roll : rolls)
        for (float d : ds)
        {
            MSSVECTOR3D p{0, 0, d};
            int n = M(AIL_calculate_3D_channel_levels)(dig, lv, &arr, &p, &sface, &up, 360, 360, 1, 8, 2, &origin, &face, &up, roll, nullptr, nullptr);
            printf("dist roll=%g d=%g n=%d", roll, d, n); for (int i = 0; i < n; ++i) printf(" %.6f", lv[i]); printf("\n");
        }
    // Doppler: relative velocity (source - listener) in m/ms along the line of sight; source 10 m ahead.
    const float vs[] = {-0.2f,-0.1f,-0.05f,-0.0343f,-0.01f,0,0.01f,0.0343f,0.05f,0.1f,0.2f};
    for (float v : vs)
    {
        MSSVECTOR3D p{0,0,10}, vel{0,0,v}; F32 shift = -1;
        M(AIL_calculate_3D_channel_levels)(dig, lv, &arr, &p, &sface, &up, 360, 360, 1, 1000, 1, &origin, &face, &up, 0, &vel, &shift);
        MSSVECTOR3D vx{v,0,0}; F32 shiftx = -1;   // perpendicular motion
        M(AIL_calculate_3D_channel_levels)(dig, lv, &arr, &p, &sface, &up, 360, 360, 1, 1000, 1, &origin, &face, &up, 0, &vx, &shiftx);
        printf("doppler v=%g shift_radial=%.6f shift_perp=%.6f\n", v, shift, shiftx);
    }
    // Room types: documented getters after AIL_set_room_type.
    for (int r = 0; r < ENVIRONMENT_COUNT; ++r)
    {
        M(AIL_set_room_type)(dig, r);
        F32 t = 0, pre = 0, damp = 0, dry = 0, wet = 0;
        M(AIL_digital_master_reverb)(dig, &t, &pre, &damp);
        M(AIL_digital_master_reverb_levels)(dig, &dry, &wet);
        printf("room %d type=%d time=%.6f predelay=%.6f damping=%.6f dry=%.6f wet=%.6f\n", r, M(AIL_room_type)(dig), t, pre, damp, dry, wet);
    }
    return 0;
}

static int play(HDIGDRIVER dig, int argc, char **argv)
{
    std::string sig = sarg(argc, argv, "sig", "noise");
    float const seconds = arg(argc, argv, "dur", 2000)/1000, tail = arg(argc, argv, "tail", 1000);
    float const rate = arg(argc, argv, "rate", 22050);
    std::vector<unsigned char> image = wav(sig, int(rate), seconds, arg(argc, argv, "freq", 1000), arg(argc, argv, "amp", 0.25f), int(arg(argc, argv, "chans", 1)));
    M(AIL_set_3D_rolloff_factor)(dig, arg(argc, argv, "roll", 0));          // Audio.cpp s_rollOffFactor = 0
    M(AIL_set_3D_doppler_factor)(dig, arg(argc, argv, "dopf", 1));
    M(AIL_set_3D_distance_factor)(dig, arg(argc, argv, "distf", 1));
    int room = int(arg(argc, argv, "room", 0));
    M(AIL_set_room_type)(dig, room);                                         // Audio.cpp setRoomType(RT_generic)
    M(AIL_set_listener_3D_position)(dig, 0, 0, 0);
    M(AIL_set_listener_3D_orientation)(dig, 0, 0, 1, 0, 1, 0);               // SoundObject3d: K forward, J up
    M(AIL_set_listener_3D_velocity_vector)(dig, 0, 0, arg(argc, argv, "vlz", 0));
    HSAMPLE s = M(AIL_allocate_sample_handle)(dig);
    if (!M(AIL_set_named_sample_file)(s, ".wav", image.data(), (U32)image.size(), 0)) { printf("load failed\n"); return 5; }
    bool const is3d = arg(argc, argv, "is3d", 1) != 0;
    float const ang = arg(argc, argv, "ang", 0), dist = arg(argc, argv, "dist", 1), elev = arg(argc, argv, "elev", 0);
    if (is3d)
    {
        float const x = dist*cosf(elev*float(M_PI)/180)*sinf(ang*float(M_PI)/180);
        float const y = dist*sinf(elev*float(M_PI)/180);
        float const z = dist*cosf(elev*float(M_PI)/180)*cosf(ang*float(M_PI)/180);
        M(AIL_set_sample_3D_position)(s, x, y, z);                           // Audio.cpp order
        M(AIL_set_sample_3D_velocity_vector)(s, 0, 0, arg(argc, argv, "vsz", 0));
        M(AIL_set_sample_3D_distances)(s, arg(argc, argv, "max", 1000), arg(argc, argv, "min", 1), 1);
    }
    M(AIL_set_sample_volume_levels)(s, arg(argc, argv, "vol", 1), arg(argc, argv, "vol", 1));
    M(AIL_set_sample_reverb_levels)(s, arg(argc, argv, "dry", 1), arg(argc, argv, "wet", 0));   // Audio.cpp 1, 0
    M(AIL_set_sample_occlusion)(s, arg(argc, argv, "occ", 0));
    M(AIL_set_sample_obstruction)(s, arg(argc, argv, "obs", 0));
    if (arg(argc, argv, "lpf", -1) >= 0) M(AIL_set_sample_low_pass_cut_off)(s, arg(argc, argv, "lpf", 1));
    Sleep(DWORD(arg(argc, argv, "lead", 500)));                              // leading silence for onset detection
    M(AIL_start_sample)(s);
    Sleep(200);
    printf("sample rate=%d is3d=%d atten_3D=%.6f doppler_valid=%d doppler_shift=%.6f obstruction=%.3f occlusion=%.3f dry=%.3f wet=%.3f lp=%p cutoff_param=%.6f calculated_cut=%.6f\n",
           M(AIL_sample_playback_rate)(s), int(is3d), s->S3D.atten_3D, s->S3D.doppler_valid, s->S3D.doppler_shift,
           M(AIL_sample_obstruction)(s), M(AIL_sample_occlusion)(s), s->dry_level, s->wet_level, (void *)s->lp,
           s->cutoff_param, s->calculated_cut);
    if (s->lp)
        printf("lowpass A=%d B0=%d B1=%d cutoff=%.6f on=%d\n", (int)s->lp->c.A, (int)s->lp->c.B0, (int)s->lp->c.B1, s->lp->cutoff, (int)s->lp->on);
    {
        S32 phys = 0, logical = 0; F32 fp = 0; MSS_MC_SPEC chosen = MSS_MC_INVALID;
        M(AIL_speaker_configuration)(dig, &phys, &logical, &fp, &chosen);
        printf("auto_3D_channel_levels");
        for (int i = 0; i < logical; ++i) printf(" %.6f", s->auto_3D_channel_levels[i]);
        MSS_SPEAKER src[2*MAX_SPEAKERS], dst[2*MAX_SPEAKERS]; F32 lv[2*MAX_SPEAKERS];
        for (int c = 0; c < 2; ++c)
            for (int i = 0; i < logical; ++i) { src[c*logical+i] = (MSS_SPEAKER)c; dst[c*logical+i] = (MSS_SPEAKER)i; }
        M(AIL_sample_output_levels)(s, src, dst, lv, 2*logical);
        printf("\noutput_levels FL-> FR-> (%d speakers)", logical);
        for (int i = 0; i < 2*logical; ++i) printf(" %.6f", lv[i]);
        F32 *wa = nullptr, *da = nullptr; MSS_SPEAKER const *sa = nullptr;
        int nr = M(AIL_speaker_reverb_levels)(dig, &wa, &da, &sa);
        printf("\nspeaker_reverb n=%d", nr);
        for (int i = 0; i < nr && wa && da; ++i) printf(" [%d wet %.4f dry %.4f]", sa ? (int)sa[i] : i, wa[i], da[i]);
    }
    printf("\nmaster room=%d dry=%.4f wet=%.4f decay=%.4f predelay=%.4f damping=%.4f reverb_on=%d\n", dig->room_type, dig->master_dry,
           dig->master_wet, dig->reverb_decay_time_s, dig->reverb_predelay_s, dig->reverb_damping, dig->reverb_on);
    fflush(stdout);
    Sleep(DWORD(seconds*1000 - 200 + tail));
    M(AIL_release_sample_handle)(s);
    Sleep(300);
    return 0;
}

int main(int argc, char **argv)
{
    if (argc < 3) { puts("usage: mileslab calc|play <spec> [key=value...]"); return 2; }
    mss = LoadLibraryA("mss32.dll");
    if (!mss) { puts("mss32.dll not loaded"); return 3; }
    printf("Miles header %s\n", MSS_VERSION);
    HDIGDRIVER dig = open(int(strtol(argv[2], nullptr, 0)));
    int rc = !strcmp(argv[1], "calc") ? calc(dig) : !strcmp(argv[1], "calcp") ? calcp(dig) : !strcmp(argv[1], "grid") ? grid(dig) : !strcmp(argv[1], "probe") ? probe(dig) : !strcmp(argv[1], "gridmc") ? gridmc(dig) : !strcmp(argv[1], "levels") ? levels(dig) : play(dig, argc - 3, argv + 3);
    M(AIL_close_digital_driver)(dig);
    M(AIL_shutdown)();
    return rc;
}
