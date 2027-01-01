// Built separately from STLport. All TreeFile access and game callbacks stay on
// the game thread. The device reads private encoded data in bounded PCM blocks.
#include "GameAudio.h"
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#else
// x64 Linux / Emscripten: the same mixer with POSIX equivalents of the two Win32
// facilities it uses (a recursive CRITICAL_SECTION and QueryPerformanceCounter).
#include <pthread.h>
#include <time.h>
#endif
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <cfloat>
#include <cerrno>
#include <atomic>
#define MA_NO_ENCODING
#define MA_NO_ENGINE
#define MA_NO_RESOURCE_MANAGER
#define MA_NO_NODE_GRAPH
#define MA_NO_GENERATION
#define MA_NO_FLAC
#ifndef SWG_GAMEAUDIO_NULL_DEVICE
#define MA_NO_NULL
#endif
#define MINIAUDIO_IMPLEMENTATION
#include <miniaudio.h>
// Browser builds that run the game on a pthread (-sPROXY_TO_PTHREAD) render through an AudioWorklet
// (link with -sAUDIO_WORKLET=1 -sWASM_WORKERS=1): Web Audio exists only on the browser main thread, and
// miniaudio's own worklet path needs ASYNCIFY. See NOTES-audio.md "Browser device on a pthread".
#if defined(__EMSCRIPTEN__) && defined(SWG_WEB_AUDIO_WORKLET) && !defined(SWG_GAMEAUDIO_NULL_DEVICE)
#define SWG_WEB_WORKLET 1
#include "GameAudioWebAudio.h"
#include <emscripten/threading.h>
#include <emscripten/proxying.h>
#include <semaphore.h>
#include <atomic>
// Weak: the worklet calls come from GameAudioWebAudio.o only when the app links it in (see GameAudioWebAudio.h).
#pragma weak swg_gameaudio_webaudio
#endif
// AV-06/AV-07: service() keeps the sound clock running while an open device is not rendering (GameMixer::keeper).
#define GAMEAUDIO_KEEPER 1
// AV-05: a voice's decoder lives in GameSource, and mix() decodes without the mixer lock.
#define GAMEAUDIO_SOURCE 1
#include "GameAudioMilesPan.h"
#include "GameAudioMilesSpeakers.h"

namespace
{
    constexpr unsigned outputRate = 48000;
    constexpr double pi = 3.14159265358979323846;   // M_PI is not in MSVC's <cmath> without _USE_MATH_DEFINES
    constexpr unsigned blockSize = 512;
    struct Point { float x, y, z; };
    GameMixer *mixer = nullptr;
    float clampGain(float x) { return x < 0 ? 0 : x > 1 ? 1 : x; }

    // ---- Miles 7.2a 3D model (MSS_MC_STEREO software mixer), measured with the game's mss32.dll ----
    // Doppler: shift = c/(c + v), v = radial (source - listener) velocity * doppler * distance factor,
    // clamped to [0.25, 4]; at or beyond Mach 1 receding the shift is 0.25 (all measured).
    constexpr float soundSpeed = 0.355f;            // meters per millisecond
    // Miles mixes at the driver rate Audio.cpp opens (22050 Hz, 16-bit stereo); the device resamples that
    // mix. GameAudio does the same: voices and reverb run on a 22050 Hz bus, then one band-limited
    // resampler takes the bus to the 48 kHz device. The bus keeps Miles' 11 kHz bandwidth and gives
    // 22050 Hz samples (most of SWG's) a step of exactly 1, so Heron's linear interpolation is exact.
    constexpr unsigned mixRate = 22050;

    float dot(const Point &a, const Point &b) { return a.x*b.x + a.y*b.y + a.z*b.z; }
    Point normalized(Point p)
    {
        float l = sqrtf(dot(p, p));
        return l > 0 ? Point{p.x/l, p.y/l, p.z/l} : p;
    }

    // Left-speaker level of the stereo positioner (table measured from AIL_calculate_3D_channel_levels).
    float panLevel(float elevation, float azimuth)
    {
        using namespace GameAudioMilesPan;
        float e = elevation / 5;
        int e0 = int(e);
        if (e0 >= elevationRows - 1) { e0 = elevationRows - 2; }
        float te = e - e0;
        azimuth = fmodf(azimuth, 360.0f);
        if (azimuth < 0) azimuth += 360;
        int a0 = int(azimuth) % azimuthColumns, a1 = (a0 + 1) % azimuthColumns;
        float ta = azimuth - floorf(azimuth);
        float lo = left[e0][a0] + ta * (left[e0][a1] - left[e0][a0]);
        float hi = left[e0+1][a0] + ta * (left[e0+1][a1] - left[e0+1][a0]);
        return lo + te * (hi - lo);
    }

    // ---- Speaker configurations (MSS_MC_SPEC), measured with the game's mss32.dll under Wine ----
    // Miles positions every 3D voice with AIL_calculate_3D_channel_levels for the logical speakers of the
    // configuration (tables in GameAudioMilesSpeakers.h; stereo keeps GameAudioMilesPan.h), then applies the
    // sample's volume levels per speaker (AIL_sample_output_levels, measured): speakers on the left take the
    // left level, on the right the right level, FC and LFE the p-norm of both (p = log2 10, so equal levels
    // give 1.2311x; FC clamped to 1), BC their mean. 2D mono samples play on every speaker by the same rule
    // (7.2a; the 7.2d changelog moved them to FL/FR); 2D stereo samples play on FL/FR only; 3D stereo
    // samples are downmixed to mono. LFE is a constant 1/sqrt(3 x logical speakers), not low-passed.
    // There is no per-configuration scale on the dry mix (2D voices play at 1.0 on every speaker); the reverb
    // is 1.8 dB lower from 5.1 up (wetDb below, measured against stereo).
    // Dolby Surround (FL, FR, BC on two wires): Lt = 0.5 FL + 0.5 BC', Rt = 0.5 FR - 0.5 BC', where BC' is BC
    // delayed by 32 samples (fitted to the capture with 0.0003 residual). Headphones are plain level panning
    // with the speakers at +-90 degrees: no HRTF (identical spectra, zero inter-channel delay, measured).
    constexpr int maxSpeakers = 9, maxOutputs = 16, dolbyDelay = 32;
    enum { speakerFL, speakerFR, speakerFC, speakerLFE, speakerBL, speakerBR, speakerBC = 8, speakerSL, speakerSR };
    enum { sideLeft, sideRight, sideFront, sideBack };
    int speakerSide(int id)
    {
        switch (id)
        {
        case speakerFL: case speakerBL: case speakerSL: return sideLeft;
        case speakerFR: case speakerBR: case speakerSR: return sideRight;
        case speakerBC: return sideBack;
        default: return sideFront;
        }
    }
    struct Layout
    {
        int spec, logical, physical;
        const uint16_t *table;                       // [logical][rows][columns]; null: stereo (GameAudioMilesPan.h)
        const unsigned char *ids, *mirror;
        const float *origin;                         // levels of a source at the listener
        float lfe;                                   // the constant LFE level
        float dryDb, wetDb;                          // output scales of the dry mix and of the reverb (dB)
        const unsigned char *physicalIds;
    };
    constexpr unsigned char stereoIds[2] = {speakerFL, speakerFR}, stereoMirror[2] = {1, 0};
    constexpr float stereoOrigin[2] = {0.70710678f, 0.70710678f};
    namespace S = GameAudioMilesSpeakers;
    // dry/wet dB: 3D and 2D level captures (all speakers) and room 3's reverb against stereo, both measured on the
    // gap-free parts of the Wine captures (tests/miles_parity.py --mc). 8.1 reuses 7.1's reverb scale.
    const Layout layouts[] =
    {
        {MSS_MC_STEREO, 2, 2, nullptr, stereoIds, stereoMirror, stereoOrigin, 0, 0, 0, stereoIds},
        {MSS_MC_MONO, 1, 1, &S::mono[0][0][0], S::monoIds, S::monoMirror, S::monoOrigin, S::monoLfe, 0, 0, S::monoIds},
        {MSS_MC_HEADPHONES, 2, 2, &S::headphones[0][0][0], S::headphonesIds, S::headphonesMirror, S::headphonesOrigin, S::headphonesLfe, 0, 0, S::headphonesIds},
        {MSS_MC_DOLBY_SURROUND, 3, 2, &S::dolby[0][0][0], S::dolbyIds, S::dolbyMirror, S::dolbyOrigin, S::dolbyLfe, 0, 0, stereoIds},
        {MSS_MC_40_DISCRETE, 4, 4, &S::quad[0][0][0], S::quadIds, S::quadMirror, S::quadOrigin, S::quadLfe, 0, 0, S::quadIds},
        {MSS_MC_51_DISCRETE, 6, 6, &S::surround51[0][0][0], S::surround51Ids, S::surround51Mirror, S::surround51Origin, S::surround51Lfe, 0, -1.84f, S::surround51Ids},
        {MSS_MC_61_DISCRETE, 7, 7, &S::surround61[0][0][0], S::surround61Ids, S::surround61Mirror, S::surround61Origin, S::surround61Lfe, 0, -1.83f, S::surround61Ids},
        {MSS_MC_71_DISCRETE, 8, 8, &S::surround71[0][0][0], S::surround71Ids, S::surround71Mirror, S::surround71Origin, S::surround71Lfe, 0, -1.44f, S::surround71Ids},
        {MSS_MC_81_DISCRETE, 9, 9, &S::surround81[0][0][0], S::surround81Ids, S::surround81Mirror, S::surround81Origin, S::surround81Lfe, 0, -1.44f, S::surround81Ids},
    };
    const Layout *findLayout(int spec)
    {
        for (const Layout &l : layouts)
            if (l.spec == spec) return &l;
        return nullptr;
    }
    // MSS_MC_USE_SYSTEM_CONFIG: Miles maps the OS speaker setup (IDirectSound::GetSpeakerConfig); GameAudio
    // maps the device's channel count the same way (mono, stereo, quad, 5.1, 6.1, 7.1).
    int systemSpec(int channels)
    {
        return channels <= 1 ? MSS_MC_MONO : channels < 4 ? MSS_MC_STEREO : channels < 6 ? MSS_MC_40_DISCRETE :
            channels == 6 ? MSS_MC_51_DISCRETE : channels == 7 ? MSS_MC_61_DISCRETE : MSS_MC_71_DISCRETE;
    }

    float speakerLevel(const Layout &layout, int k, float elevation, float azimuth)
    {
        using namespace GameAudioMilesSpeakers;
        if (layout.ids[k] == speakerLFE) return layout.lfe;
        azimuth = fmodf(azimuth, 360.0f);
        if (azimuth < 0) azimuth += 360;
        if (azimuth > 180) { k = layout.mirror[k]; azimuth = 360 - azimuth; }
        float const e = elevation / elevationStep, a = azimuth / azimuthStep;
        int e0 = int(e), a0 = int(a);
        if (e0 > elevationRows - 2) e0 = elevationRows - 2;
        if (a0 > azimuthColumns - 2) a0 = azimuthColumns - 2;
        float const te = e - e0, ta = a - a0;
        const uint16_t *t = layout.table + k*elevationRows*azimuthColumns + e0*azimuthColumns + a0;
        float const scale = 1.0f / 65535;
        float const v00 = t[0] * scale, v01 = t[1] * scale, v10 = t[azimuthColumns] * scale, v11 = t[azimuthColumns + 1] * scale;
        float const lo = v00 + ta * (v01 - v00), hi = v10 + ta * (v11 - v10);
        return lo + te * (hi - lo);
    }

    // FC/LFE level from the sample's left/right volume levels (AIL_sample_output_levels, measured).
    float frontLevel(float l, float r)
    {
        double const p = 3.321928094887362;   // log2(10)
        return float(pow(pow(double(l), p) + pow(double(r), p), 1 / p));
    }

    // Windows downmix when the device has fewer channels than the configuration (Miles hands its speaker
    // buffer to DirectSound, which folds it down). Measured with Wine's dsound, whose fold-down Wine fitted to
    // recordings of Windows' dsound (tests/mileslab dstest): 5.1/7.1 -> stereo: L = FL + 0.7 FC + 0.24 BL
    // (+ 0.24 SL), R likewise, LFE dropped; quad -> stereo: L = 0.9 FL + 0.1 BL. Derived (not measured): BC
    // splits into BL/BR (or SL/SR) at 0.7071, or into L/R at 0.24 x 0.7071; side and back pairs stand in for
    // each other; FC goes to L/R at 0.7; a mono device takes 0.5 (L + R) of the stereo fold-down.
    void buildRoute(const Layout &layout, const ma_channel *device, int outputs, float route[maxOutputs][maxSpeakers])
    {
        for (int d = 0; d < maxOutputs; ++d)
            for (int s = 0; s < maxSpeakers; ++s) route[d][s] = 0;
        auto toMss = [](ma_channel c) -> int
        {
            switch (c)
            {
            case MA_CHANNEL_MONO: return 100;
            case MA_CHANNEL_FRONT_LEFT: return speakerFL;
            case MA_CHANNEL_FRONT_RIGHT: return speakerFR;
            case MA_CHANNEL_FRONT_CENTER: return speakerFC;
            case MA_CHANNEL_LFE: return speakerLFE;
            case MA_CHANNEL_BACK_LEFT: return speakerBL;
            case MA_CHANNEL_BACK_RIGHT: return speakerBR;
            case MA_CHANNEL_BACK_CENTER: return speakerBC;
            case MA_CHANNEL_SIDE_LEFT: return speakerSL;
            case MA_CHANNEL_SIDE_RIGHT: return speakerSR;
            default: return -1;
            }
        };
        int at[11]; for (int &a : at) a = -1;
        int mono = -1;
        for (int d = 0; d < outputs && d < maxOutputs; ++d)
        {
            int const id = toMss(device[d]);
            if (id == 100) mono = d;
            else if (id >= 0 && at[id] < 0) at[id] = d;
        }
        bool const anyBack = at[speakerBL] >= 0 || at[speakerSL] >= 0;
        bool const quad = layout.physical == 4;
        int const P = layout.physical;
        if (P == 1)
        {
            // A one-channel buffer plays centred: full level on both front speakers (DirectSound pan 0).
            bool const front = at[speakerFL] >= 0 || at[speakerFR] >= 0;
            if (front) { if (at[speakerFL] >= 0) route[at[speakerFL]][0] = 1; if (at[speakerFR] >= 0) route[at[speakerFR]][0] = 1; }
            else route[mono >= 0 ? mono : at[speakerFC] >= 0 ? at[speakerFC] : 0][0] = 1;
            return;
        }
        float stereo[2][maxSpeakers] = {};                 // fold-down to L/R for channels the device lacks
        for (int s = 0; s < P; ++s)
        {
            int const id = layout.physicalIds[s];
            auto put = [&](int target, float v) { if (at[target] >= 0) { route[at[target]][s] += v; return true; } return false; };
            auto pair = [&](int a, int b, float v) { bool const x = put(a, v), y = put(b, v); return x || y; };
            if (id != speakerFL && id != speakerFR && put(id, 1)) continue;
            if ((id == speakerFL || id == speakerFR) && at[id] >= 0)
            {
                route[at[id]][s] += quad && !anyBack ? 0.9f : 1;
                continue;
            }
            switch (id)
            {
            case speakerFL: stereo[0][s] = 1; break;
            case speakerFR: stereo[1][s] = 1; break;
            case speakerFC: stereo[0][s] = stereo[1][s] = 0.7f; break;
            case speakerLFE: break;
            case speakerBL: if (!put(speakerSL, 1)) stereo[0][s] = quad ? 0.1f : 0.24f; break;
            case speakerBR: if (!put(speakerSR, 1)) stereo[1][s] = quad ? 0.1f : 0.24f; break;
            case speakerSL: if (!put(speakerBL, 1)) stereo[0][s] = 0.24f; break;
            case speakerSR: if (!put(speakerBR, 1)) stereo[1][s] = 0.24f; break;
            case speakerBC:
                if (!pair(speakerBL, speakerBR, 0.70710678f) && !pair(speakerSL, speakerSR, 0.70710678f))
                    stereo[0][s] = stereo[1][s] = 0.24f * 0.70710678f;
                break;
            }
        }
        for (int s = 0; s < P; ++s)
        {
            if (at[speakerFL] >= 0 || at[speakerFR] >= 0)
            {
                if (at[speakerFL] >= 0) route[at[speakerFL]][s] += stereo[0][s];
                if (at[speakerFR] >= 0) route[at[speakerFR]][s] += stereo[1][s];
            }
            else
            {
                int const m = mono >= 0 ? mono : at[speakerFC] >= 0 ? at[speakerFC] : 0;
                route[m][s] += 0.5f * (stereo[0][s] + stereo[1][s]);
            }
        }
    }

    ma_channel maChannel(int id)
    {
        switch (id)
        {
        case speakerFL: return MA_CHANNEL_FRONT_LEFT;
        case speakerFR: return MA_CHANNEL_FRONT_RIGHT;
        case speakerFC: return MA_CHANNEL_FRONT_CENTER;
        case speakerLFE: return MA_CHANNEL_LFE;
        case speakerBL: return MA_CHANNEL_BACK_LEFT;
        case speakerBR: return MA_CHANNEL_BACK_RIGHT;
        case speakerBC: return MA_CHANNEL_BACK_CENTER;
        case speakerSL: return MA_CHANNEL_SIDE_LEFT;
        default: return MA_CHANNEL_SIDE_RIGHT;
        }
    }

    // Second-order Butterworth low-pass, bilinear transform. Miles' per-sample low-pass (occlusion)
    // measures as exactly this at the sample's own rate with cutoff = fraction * Nyquist; the reverb
    // damping filter measures as this at the 22050 Hz mix rate with cutoff = damping * rate / 8.
    struct Biquad
    {
        float b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
        void lowPass(float cutoff, float rate)
        {
            float const k = float(tan(pi * cutoff / rate)), q = 1.41421356f;
            float const n = 1 / (1 + q*k + k*k);
            b0 = b2 = k*k*n; b1 = 2*b0;
            a1 = 2*(k*k - 1)*n; a2 = (1 - q*k + k*k)*n;
        }
        void quantize()
        {
            // Miles' integer form: y = (A*(x0 + 2*x1 + x2) - B0*y1 - B1*y2) / 4096.
            auto q = [](float v) { return float(lrint(double(v) * 4096)) / 4096; };
            b0 = b2 = q(b0); b1 = 2*b0; a1 = q(a1); a2 = q(a2);
        }
    };
    struct BiquadState
    {
        float x1 = 0, x2 = 0, y1 = 0, y2 = 0;
        float run(const Biquad &f, float x)
        {
            float y = f.b0*x + f.b1*x1 + f.b2*x2 - f.a1*y1 - f.a2*y2;
            x2 = x1; x1 = x; y2 = y1; y1 = y;
            return y;
        }
    };

    // Miles room types (AIL_set_room_type): reverb time (s), predelay (s), damping and master wet
    // level, read back from the game's mss32.dll with the documented getters (dry is 1 for all).
    // trim (dB) corrects the two rooms whose wet energy the fitted reverb misses by more than 0.5 dB.
    struct Room { float time, predelay, damping, wet, trim; };
    constexpr Room rooms[ENVIRONMENT_COUNT] =
    {
        {1.493f, 0.011f, 0.500f, 0.000f,  0.00f},   // 0 generic
        {0.100f, 0.002f, 0.100f, 0.250f,  0.00f},   // 1 padded cell
        {0.400f, 0.003f, 0.666f, 0.417f,  0.00f},   // 2 room
        {1.499f, 0.011f, 0.166f, 0.750f,  0.00f},   // 3 bathroom
        {0.478f, 0.004f, 0.100f, 0.208f,  0.00f},   // 4 living room
        {2.309f, 0.017f, 0.680f, 0.300f,  0.00f},   // 5 stone room
        {4.279f, 0.030f, 0.500f, 0.403f,  0.00f},   // 6 auditorium
        {3.961f, 0.029f, 0.500f, 0.500f,  0.00f},   // 7 concert hall
        {2.886f, 0.022f, 1.304f, 0.500f,  0.00f},   // 8 cave
        {7.284f, 0.030f, 0.332f, 0.361f,  0.00f},   // 9 arena
        {10.000f, 0.030f, 0.300f, 0.500f,  0.00f},   // 10 hangar
        {0.259f, 0.030f, 0.550f, 0.153f,  0.00f},   // 11 carpeted hallway
        {1.493f, 0.011f, 0.500f, 0.361f,  0.00f},   // 12 hallway
        {2.697f, 0.020f, 0.638f, 0.444f,  0.00f},   // 13 stone corridor
        {1.752f, 0.011f, 0.776f, 0.250f,  0.00f},   // 14 alley
        {3.145f, 0.088f, 0.472f, 0.111f,  0.00f},   // 15 forest
        {2.767f, 0.011f, 0.224f, 0.111f,  0.00f},   // 16 city
        {0.800f, 0.300f, 0.200f, 0.200f,  0.00f},   // 17 mountains
        {3.000f, 0.043f, 0.550f, 0.550f,  0.00f},   // 18 quarry
        {0.800f, 0.100f, 0.180f, 0.120f,  0.00f},   // 19 plain
        {1.652f, 0.012f, 1.500f, 0.208f,  0.00f},   // 20 parking lot
        {2.886f, 0.021f, 0.250f, 0.652f,  0.00f},   // 21 sewer pipe
        {1.499f, 0.011f, 0.100f, 1.000f, -1.63f},   // 22 underwater
        {8.392f, 0.011f, 1.388f, 0.875f, -0.66f},   // 23 drugged
        {10.000f, 0.011f, 1.500f, 0.139f,  0.00f},   // 24 dizzy
        {7.563f, 0.011f, 2.500f, 0.486f,  0.00f},   // 25 psychotic
    };

    // Mono reverb bus. Miles 7.2 documents six delay lines and a low-pass ("damping") on the reverb
    // input; its algorithm is proprietary. This is a Schroeder reverb fitted to the measured responses:
    // damping low-pass (cutoff = damping * 22050 / 8 Hz, 2nd-order Butterworth) after the predelay,
    // four parallel delayed-output combs (29.7/37.1/41.1/43.7 ms, the periodicities in the measured
    // impulse responses) whose feedback gives a -60 dB decay over the reverb time, two series allpasses
    // (5.0 and 1.7 ms, the measured early tap spacing); the output goes to both channels (Miles' wet
    // output measures L/R correlation 0.97).
    struct Reverb
    {
        static constexpr int maxPredelay = mixRate / 2;          // mss.h DEFAULT_MPDMS = 500 ms
        static constexpr int combCount = 4, allpassCount = 2;
        static constexpr float combSeconds[combCount] = {0.0297f, 0.0371f, 0.0411f, 0.0437f};
        static constexpr float allpassSeconds[allpassCount] = {0.0050f, 0.0017f};
        static constexpr int combMax = 1024, allpassMax = 128;
        static constexpr float outputGain = 0.2823f;               // fitted, -10.99 dB
        float predelayLine[maxPredelay] = {};
        float comb[combCount][combMax] = {}, allpass[allpassCount][allpassMax] = {};
        int combLength[combCount] = {}, allpassLength[allpassCount] = {};
        int predelayAt = 0, combAt[combCount] = {}, allpassAt[allpassCount] = {};
        float feedback[combCount] = {};
        int predelay = 0;
        Biquad damping; BiquadState dampingState;
        float time = -1, predelaySeconds = -1, dampingValue = -1;
        Reverb()
        {
            for (int i = 0; i < combCount; ++i) combLength[i] = int(combSeconds[i] * mixRate + 0.5f);
            for (int i = 0; i < allpassCount; ++i) allpassLength[i] = int(allpassSeconds[i] * mixRate + 0.5f);
        }
        void configure(float t, float pre, float damp)
        {
            if (t == time && pre == predelaySeconds && damp == dampingValue) return;
            time = t; predelaySeconds = pre; dampingValue = damp;
            for (int i = 0; i < combCount; ++i)
                feedback[i] = t > 0 ? float(pow(10.0, -3.0 * combLength[i] / (double(t) * mixRate))) : 0;
            predelay = int(pre * mixRate + 0.5f);
            predelay = predelay < 0 ? 0 : predelay >= maxPredelay ? maxPredelay - 1 : predelay;
            float cut = damp * mixRate / 8;
            cut = cut < 20 ? 20 : cut > 0.45f * mixRate ? 0.45f * mixRate : cut;
            damping.lowPass(cut, float(mixRate));
        }
        float run(float x)
        {
            predelayLine[predelayAt] = x;
            int read = predelayAt - predelay;
            if (read < 0) read += maxPredelay;
            predelayAt = predelayAt + 1 == maxPredelay ? 0 : predelayAt + 1;
            float const in = dampingState.run(damping, predelayLine[read]);
            float y = 0;
            for (int i = 0; i < combCount; ++i)
            {
                // Output taken after the delay: y[n] = x[n-L] + g*y[n-L] (no coherent direct spike,
                // matching the slow build-up of the measured responses).
                float &cell = comb[i][combAt[i]];
                float const delayed = cell;
                cell = in + feedback[i] * delayed;
                y += delayed;
                combAt[i] = combAt[i] + 1 == combLength[i] ? 0 : combAt[i] + 1;
            }
            for (int i = 0; i < allpassCount; ++i)
            {
                // y[n] = -g x[n] + x[n-L] + g y[n-L], kept as the direct-form-II delay w.
                float &cell = allpass[i][allpassAt[i]];
                float const w = y + 0.7f * cell;
                float const out = cell - 0.7f * w;
                cell = w;
                y = out;
                allpassAt[i] = allpassAt[i] + 1 == allpassLength[i] ? 0 : allpassAt[i] + 1;
            }
            return y;
        }
    };

    // Bus (22050 Hz) to device (48 kHz): Kaiser-windowed sinc, 48 taps, cutoff 10.4 kHz, 512 phases with
    // linear interpolation between neighbouring phases. Coefficients are computed in double and rounded,
    // so the x64 and wasm tables are identical.
    struct OutputResampler
    {
        static constexpr int half = 24, taps = 2*half, phases = 512;
        static constexpr double cutoff = 10400.0 / mixRate, beta = 8.0;
        float kernel[phases + 1][taps];
        static double besselI0(double x)
        {
            double sum = 1, term = 1;
            for (int k = 1; k < 40; ++k) { term *= (x / (2*k)) * (x / (2*k)); sum += term; }
            return sum;
        }
        OutputResampler()
        {
            double const norm = besselI0(beta);
            for (int p = 0; p <= phases; ++p)
            {
                double const frac = double(p) / phases;
                double sum = 0;
                for (int k = 0; k < taps; ++k)
                {
                    double const x = (k - half + 1) - frac;              // tap position relative to the output time
                    double const w = x / half;
                    double const window = fabs(w) >= 1 ? 0 : besselI0(beta * sqrt(1 - w*w)) / norm;
                    double const sinc = x == 0 ? 1 : sin(2 * pi * cutoff * x) / (2 * pi * cutoff * x);
                    kernel[p][k] = float(2 * cutoff * sinc * window);
                    sum += 2 * cutoff * sinc * window;
                }
                for (int k = 0; k < taps; ++k) kernel[p][k] = float(kernel[p][k] / sum);   // unity DC gain
            }
        }
        // Output position between bus frames n and n+1 (frac = busTime - n, in [0, 1) as a double) -> the two kernel
        // rows to blend (r0, r1) and the blend t. float(frac) rounds up to 1.0f for frac >= 1 - 2^-25, which made the
        // row index phases and read kernel[phases + 1], one row past the table (E5-419/06). Row phases is exactly
        // position 1, so that case uses it alone (r0 = r1 = phases, t = 0): the coefficients the float phase names.
        // Every other phase gives the same rows and t as before.
        static void phaseOf(double frac, int &r0, int &r1, float &t)
        {
            float const phase = float(frac) * phases;
            int const p = int(phase);
            t = phase - float(p);
            if (p >= phases) { r0 = r1 = phases; t = 0.0f; }
            else if (p < 0) { r0 = r1 = 0; t = 0.0f; }
            else { r0 = p; r1 = p + 1; }
        }
    };

    // Listener and driver-wide 3D state, read by every voice during a mix.
    struct Scene
    {
        Point position{}, forward{0,0,1}, up{0,1,0}, right{1,0,0}, velocity{};
        float rolloff = 1, doppler = 1, distance = 1;   // Miles driver defaults
    };

#ifdef _WIN32
    typedef CRITICAL_SECTION Mutex;
    typedef LONGLONG Ticks;
    void mutexInit(Mutex &m) { InitializeCriticalSection(&m); }
    void mutexDestroy(Mutex &m) { DeleteCriticalSection(&m); }
    void mutexLock(Mutex &m) { EnterCriticalSection(&m); }
    void mutexUnlock(Mutex &m) { LeaveCriticalSection(&m); }
    Ticks ticksNow() { LARGE_INTEGER t; QueryPerformanceCounter(&t); return t.QuadPart; }
    Ticks ticksPerSecond() { LARGE_INTEGER f; QueryPerformanceFrequency(&f); return f.QuadPart; }
#else
    typedef pthread_mutex_t Mutex;
    typedef long long Ticks;
    void mutexInit(Mutex &m)
    {
        // CRITICAL_SECTION is recursive; Audio::lock() callers re-enter through AIL_* calls.
        pthread_mutexattr_t a;
        pthread_mutexattr_init(&a);
        pthread_mutexattr_settype(&a, PTHREAD_MUTEX_RECURSIVE);
        pthread_mutex_init(&m, &a);
        pthread_mutexattr_destroy(&a);
    }
    void mutexDestroy(Mutex &m) { pthread_mutex_destroy(&m); }
    void mutexLock(Mutex &m) { pthread_mutex_lock(&m); }
    void mutexUnlock(Mutex &m) { pthread_mutex_unlock(&m); }
    // 0 when there is no clock: an AudioWorkletGlobalScope has no performance object, so Emscripten's
    // CLOCK_MONOTONIC fails there (ENOSYS) and leaves t unwritten.
    Ticks ticksNow()
    {
        timespec t = {};
        return clock_gettime(CLOCK_MONOTONIC, &t) == 0 ? Ticks(t.tv_sec) * 1000000000LL + t.tv_nsec : 0;
    }
    Ticks ticksPerSecond() { return 1000000000LL; }
#endif
}

// AV-05: one loaded sound: its encoded bytes and decoder. load() runs on the game thread before the mixer can see it;
// after that only the mixing thread decodes from it, without the mixer lock. bytes, length, sampleRate and
// sourceChannels never change after load.
struct GameSource
{
    ma_decoder decoder{};
    void *encoded = nullptr;
    std::atomic<int> *holders = nullptr;   // of an adopted file image: the last source that has it frees it
    bool encodedIsArray = false;   // from new byte[] (adopted file image), otherwise from malloc
    unsigned bytes = 0, sampleRate = 0;
    ma_uint64 length = 0, blockBegin = 0;
    ma_uint64 count = 0;
    int sourceChannels = 1;
    // R2-AV-01: fill() decodes one frame ahead, so buffer[count] is the real next frame (not a copy of the last):
    // interpolation crosses a block edge as Miles does on one continuous sample. ahead: the decoder is at
    // blockBegin + count + 1 (that frame is in buffer[count]); otherwise it is at blockBegin + count.
    bool ahead = false;
    float buffer[(blockSize + 1) * 2];
    // R2-AV-01: the first frame of the loop block, for interpolating across the loop wrap (loopHeadAt: its frame).
    float loopHead[2] = {};
    ma_uint64 loopHeadAt = ~ma_uint64(0);
    // AV-01: MP3 voices keep a frame index (end byte and end raw PCM frame of every MP3 frame, from one
    // header-only walk at load), so a loop wrap or position change decodes a few frames before the target
    // instead of the whole file from frame 0 under the mixer lock. (dr_mp3's own seek table is not used: with a
    // bit reservoir its first leading frame fails to decode and is skipped, landing one frame late.)
    ma_mp3 *mp3 = nullptr;
    ma_uint64 mp3Delay = 0;           // encoder delay (LAME tag) dr_mp3 skips: raw frame = our frame + delay
    ma_uint64 *mp3Index = nullptr;    // [2*i] end byte of MP3 frame i, [2*i+1] its end raw PCM frame
    ma_uint32 mp3Frames = 0;

    void clear()
    {
        if (encoded)
        {
            ma_decoder_uninit(&decoder);
            freeEncoded();
        }
        length = count = blockBegin = 0;
        ahead = false;
        loopHeadAt = ~ma_uint64(0);
        mp3 = nullptr;
        mp3Delay = 0;
        free(mp3Index);
        mp3Index = nullptr;
        mp3Frames = 0;
        bytes = sampleRate = 0;
    }

    ~GameSource() { clear(); }

    void freeEncoded()
    {
        if (!holders || holders->fetch_sub(1) == 1)
        {
            if (encodedIsArray) delete[] static_cast<unsigned char *>(encoded);
            else free(encoded);
            delete holders;
        }
        holders = nullptr;
        encoded = nullptr;
        encodedIsArray = false;
    }

    bool load(const void *data, unsigned size)
    {
        clear();
        if (!data || !size || !(encoded = malloc(size)))
            return false;
        memcpy(encoded, data, size);
        return decode(size);
    }

    // Takes a file image made with new unsigned char[], so a long sound is held once, not copied.
    bool adopt(unsigned char *data, unsigned size)
    {
        clear();
        encoded = data;
        encodedIsArray = true;
        if (!data || !size) { freeEncoded(); return false; }
        holders = new std::atomic<int>(1);
        return decode(size);
    }

    // The file image of another source, which nobody writes to, with a decoder and position of its own.
    bool share(GameSource const &other)
    {
        clear();
        if (!other.holders) return false;
        if (other.mp3Frames)
        {
            size_t const size = sizeof(ma_uint64) * 2 * other.mp3Frames;
            mp3Index = static_cast<ma_uint64 *>(malloc(size));
            if (!mp3Index) return false;
            memcpy(mp3Index, other.mp3Index, size);
            mp3Frames = other.mp3Frames;
        }
        encoded = other.encoded;
        encodedIsArray = true;
        holders = other.holders;
        ++*holders;
        return decode(other.bytes);
    }

    bool decode(unsigned size)
    {
        ma_decoder_config cfg = ma_decoder_config_init(ma_format_f32, 2, 0);
        if (ma_decoder_init_memory(encoded, size, &cfg, &decoder) != MA_SUCCESS)
        {
            freeEncoded();
            return false;
        }
        if (decoder.pBackendVTable == &g_ma_decoding_backend_vtable_mp3)
        {
            mp3 = static_cast<ma_mp3 *>(decoder.pBackend);
            mp3Delay = mp3->dr.delayInPCMFrames;
            if (!mp3Frames) indexMp3();
        }
        // MP3: the index walk gives the length dr_mp3 would compute (its own walk is skipped, so AV-01 adds no
        // second pass over the file at load).
        if (mp3 && mp3Frames)
        {
            ma_dr_mp3 const &dr = mp3->dr;
            length = dr.totalPCMFrameCount != MA_UINT64_MAX ? dr.totalPCMFrameCount : mp3Index[2*(mp3Frames - 1) + 1];
            if (dr.totalPCMFrameCount != MA_UINT64_MAX)
            {
                if (length >= dr.delayInPCMFrames) length -= dr.delayInPCMFrames;
                if (length >= dr.paddingInPCMFrames) length -= dr.paddingInPCMFrames;
            }
        }
        else if (ma_decoder_get_length_in_pcm_frames(&decoder, &length) != MA_SUCCESS)
            length = 0;
        if (!length || !decoder.outputSampleRate)
        {
            clear();
            return false;
        }
        bytes = size;
        sourceChannels = int(decoder.converter.channelsIn);
        sampleRate = decoder.outputSampleRate;
        return true;
    }

    // Header-only walk (dr_mp3's own frame counting), then back to the start.
    void indexMp3()
    {
        ma_dr_mp3 &dr = mp3->dr;
        ma_uint32 capacity = 0;
        ma_uint64 pcm = 0;
        if (!ma_dr_mp3_seek_to_start_of_stream(&dr)) return;
        for (;;)
        {
            ma_uint32 const n = ma_dr_mp3_decode_next_frame_ex(&dr, nullptr, nullptr, nullptr);
            if (!n) break;
            if (mp3Frames == capacity)
            {
                capacity = capacity ? capacity * 2 : 1024;
                ma_uint64 *grown = static_cast<ma_uint64 *>(realloc(mp3Index, sizeof(ma_uint64) * 2 * capacity));
                if (!grown) { free(mp3Index); mp3Index = nullptr; mp3Frames = 0; break; }
                mp3Index = grown;
            }
            pcm += n;
            mp3Index[2*mp3Frames] = dr.streamCursor - dr.dataSize;
            mp3Index[2*mp3Frames + 1] = pcm;
            ++mp3Frames;
        }
        ma_dr_mp3_seek_to_start_of_stream(&dr);
    }

    static bool skipMp3(ma_dr_mp3 &dr, ma_uint64 frames)
    {
#if defined(MA_DR_MP3_FLOAT_OUTPUT)
        return ma_dr_mp3_read_pcm_frames_f32(&dr, frames, nullptr) == frames;
#else
        return ma_dr_mp3_read_pcm_frames_s16(&dr, frames, nullptr) == frames;   // NULL output: skip
#endif
    }

    // MP3 frame whose end byte is pos (-1 if none).
    long mp3FrameEndingAt(ma_uint64 pos) const
    {
        ma_uint32 lo = 0, hi = mp3Frames;
        while (lo < hi) { ma_uint32 const mid = (lo + hi) / 2; if (mp3Index[2*mid] < pos) lo = mid + 1; else hi = mid; }
        return lo < mp3Frames && mp3Index[2*lo] == pos ? long(lo) : -1;
    }

    // Decode from lead frames before frame j up to and including j; true when j decoded after at least one
    // earlier frame (so reservoir, overlap and synthesis history equal a continuous decode).
    bool decodeUpTo(ma_dr_mp3 &dr, ma_uint32 j, ma_uint32 lead)
    {
        ma_uint32 const s = j - lead;   // >= 1
        if (!ma_dr_mp3__on_seek_64(&dr, mp3Index[2*(s - 1)], MA_DR_MP3_SEEK_SET)) return false;
        ma_dr_mp3_reset(&dr);
        bool warmed = false;
        for (;;)
        {
            if (!ma_dr_mp3_decode_next_frame(&dr)) return false;
            long const e = mp3FrameEndingAt(dr.streamCursor - dr.dataSize);
            if (e < 0 || e > long(j)) return false;
            if (e == long(j)) return warmed;
            warmed = true;
        }
    }

    // Position the decoder at our frame index (the frame a continuous decode would be at). dr_mp3's raw cursor
    // counts the encoder delay it skips, so the target raw frame is frame + delay (miniaudio's own forward seek
    // passes our index through unchanged and lands early by the delay); near the start, restart and read forward.
    bool seek(ma_uint64 frame)
    {
        if (!mp3 || !mp3Frames)
            return ma_decoder_seek_to_pcm_frame(&decoder, frame) == MA_SUCCESS;
        ma_dr_mp3 &dr = mp3->dr;
        ma_uint64 const raw = frame + mp3Delay;
        ma_uint32 lo = 0, hi = mp3Frames;   // first frame ending after raw
        while (lo < hi) { ma_uint32 const mid = (lo + hi) / 2; if (mp3Index[2*mid + 1] <= raw) lo = mid + 1; else hi = mid; }
        ma_uint32 const j = lo;
        bool placed = false;
        if (frame && j < mp3Frames && j >= 8 && mp3Index[2*(j - 1) + 1] >= mp3Delay)
        {
            placed = decodeUpTo(dr, j, 3) || decodeUpTo(dr, j, 8);
            if (placed)
            {
                dr.currentPCMFrame = mp3Index[2*(j - 1) + 1];   // start of frame j, its PCM is loaded
                placed = skipMp3(dr, raw - dr.currentPCMFrame);
            }
        }
        if (!placed)
        {
            // Near the start (or an index mismatch): restart and read forward, which handles the delay itself.
            if (!ma_dr_mp3_seek_to_start_of_stream(&dr)) return false;
            if (frame && !skipMp3(dr, frame)) return false;
        }
        decoder.readPointerInPCMFrames = frame;
        ma_data_converter_reset(&decoder.converter);
        return true;
    }

    bool fill(ma_uint64 frame, ma_uint64 loopBegin)
    {
        if (frame >= blockBegin && frame < blockBegin + count)
            return true;
        ma_uint64 got = 0, avail = 0;
        if (ahead && frame == blockBegin + count)
        {
            // Contiguous: the look-ahead frame becomes this block's first frame.
            buffer[0] = buffer[count*2];
            buffer[1] = buffer[count*2+1];
            ma_decoder_read_pcm_frames(&decoder, buffer + 2, blockSize, &got);
            avail = 1 + got;
        }
        else
        {
            if (frame != blockBegin + count + (ahead ? 1 : 0) && !seek(frame))
            {
                count = 0;
                ahead = false;
                return false;
            }
            ma_decoder_read_pcm_frames(&decoder, buffer, blockSize + 1, &got);
            avail = got;
        }
        blockBegin = frame;
        if (!avail)
        {
            count = 0;
            ahead = false;
            return false;
        }
        if (frame <= loopBegin && loopBegin < frame + avail)
        {
            loopHead[0] = buffer[(loopBegin - frame)*2];
            loopHead[1] = buffer[(loopBegin - frame)*2+1];
            loopHeadAt = loopBegin;
        }
        ahead = avail == blockSize + 1;
        count = ahead ? blockSize : avail;
        if (!ahead)
        {
            // End of the sound: hold the last point (no frame follows it).
            buffer[count*2] = buffer[count*2-2];
            buffer[count*2+1] = buffer[count*2-1];
        }
        return true;
    }
};

// What the mixer needs of a voice for one mix() call. The game's calls change a GameVoice's own copy under the mixer
// lock; mix() copies it to the voice's render side, renders without the lock, and writes the position back.
struct GameVoiceSettings
{
    GameSource *source = nullptr;
    unsigned backpackTicket = 0;
    ma_uint64 loopBegin = 0, loopEnd = 0;
    double cursor = 0;
    int rate = 0, remaining = 1;
    float left = 1, right = 1, dry = 1, obstruction = 0, occlusion = 0;
    // Miles sample defaults (AIL_sample_3D_distances / reverb levels on a fresh handle).
    float wet = 0, exclusion = 0, lowPass = 1, minDistance = 1, maxDistance = 200;
    bool autoWet = true;
    Point pos{}, velocity{};
    bool spatial = false;
};

struct GameVoiceRender : GameVoiceSettings
{
    bool playing = false;
    Biquad filter; BiquadState filterState[2]; float filterCut = 2; int filterRate = 0; bool filtering = false;

    // Miles: occlusion is implemented with the sample low-pass (cutoff_param = 1.01 - occlusion), so the
    // two are exclusive; >= 1 means no filter.
    float cutoff() const { return occlusion > 0 ? 1.01f - clampGain(occlusion) : lowPass; }

    void render(float *out, float *send, unsigned frames, const Scene &scene, const Layout &layout)
    {
        // Miles: obstruction is a volume control on the sample; occlusion is the low-pass in fill().
        float gain = dry * (1 - clampGain(obstruction));
        float l = left * gain, r = right * gain;
        float sendGain = wet * (1 - clampGain(obstruction)) * (1 - clampGain(exclusion)) * 0.5f * (left + right);
        double shift = 1;
        bool const stereoLayout = layout.table == nullptr;
        int const n = layout.logical;
        float levels[maxSpeakers];
        float attenuation = 1;
        if (spatial)
        {
            Point const rel{pos.x - scene.position.x, pos.y - scene.position.y, pos.z - scene.position.z};
            float const distance = sqrtf(dot(rel, rel));
            float panL = 0.70710678f, panR = 0.70710678f;   // source at the listener
            for (int k = 0; k < n; ++k) levels[k] = layout.origin[k];
            // Miles plays a 3D sample silently when its geometry is not finite (NaN/Inf source position, or a
            // distance that overflows float), measured with the game's mss32.dll (tests/mileslab, scenes nanpos,
            // infpos, nanang, nanelev, huge: all-zero output). E5-419: the same input reached panLevel/speakerLevel
            // with a NaN direction (int(NaN) indexes outside the tables on x64).
            bool silent = !(distance <= FLT_MAX);
            if (!silent && distance > 1e-6f)
            {
                float const x = dot(rel, scene.right) / distance;
                float const y = dot(rel, scene.up) / distance;
                float const z = dot(rel, scene.forward) / distance;
                // A non-finite listener orientation gives the same NaN direction: silent too (not measured
                // separately; it is the same non-finite geometry).
                silent = !(fabsf(x) <= FLT_MAX && fabsf(y) <= FLT_MAX && fabsf(z) <= FLT_MAX);
            }
            if (!silent && distance > 1e-6f)
            {
                float const x = dot(rel, scene.right) / distance;
                float const y = dot(rel, scene.up) / distance;
                float const z = dot(rel, scene.forward) / distance;
                // Double-precision libm then rounded, so x64 and wasm give the same bits.
                float const azimuth = float(atan2(double(x), double(z)) * (180 / pi));
                float const elevation = float(fabs(asin(y < -1 ? -1.0 : y > 1 ? 1.0 : double(y))) * (180 / pi));
                if (stereoLayout)
                {
                    panL = panLevel(elevation, azimuth);
                    panR = panLevel(elevation, 360 - azimuth);
                }
                else
                    for (int k = 0; k < n; ++k) levels[k] = speakerLevel(layout, k, elevation, azimuth);
                // Doppler from the relative radial velocity.
                if (scene.doppler != 0)
                {
                    Point const v{velocity.x - scene.velocity.x, velocity.y - scene.velocity.y, velocity.z - scene.velocity.z};
                    float const radial = dot(v, rel) / distance * scene.doppler * scene.distance;
                    if (radial >= soundSpeed) shift = 0.25;
                    else
                    {
                        float const denominator = soundSpeed + radial;
                        shift = denominator <= 0 ? 4 : soundSpeed / denominator;
                        shift = shift < 0.25 ? 0.25 : shift > 4 ? 4 : shift;
                    }
                }
            }
            // Distance: full level within min, min/(min + rolloff*(d - min)) beyond, silent past max.
            if (silent) attenuation = 0;
            else if (maxDistance > 0 && distance > maxDistance) attenuation = 0;
            else if (distance > minDistance && scene.rolloff > 0)
                attenuation = minDistance / (minDistance + scene.rolloff * (distance - minDistance));
            if (stereoLayout)
            {
                l *= panL * attenuation;
                r *= panR * attenuation;
            }
            if (autoWet) sendGain *= attenuation;
            if (silent) sendGain = 0;   // the whole voice, reverb send included
        }
        // Per-speaker gains for the other configurations (rules at Layout).
        float gains[maxSpeakers] = {};
        bool fromRight[maxSpeakers] = {};
        if (!stereoLayout)
        {
            float const front = frontLevel(l, r), back = 0.5f * (l + r);
            float const scale = float(pow(10.0, double(layout.dryDb) / 20));
            for (int k = 0; k < n; ++k)
            {
                int const id = layout.ids[k], side = speakerSide(id);
                fromRight[k] = side == sideRight;
                float g;
                if (!spatial && source->sourceChannels != 1)
                    g = id == speakerFL ? l : id == speakerFR ? r : 0;
                else
                {
                    float const v = spatial ? levels[k] * attenuation : 1;
                    g = side == sideLeft ? v * l : side == sideRight ? v * r : side == sideBack ? v * back :
                        (v * front > 1 ? 1 : v * front);
                }
                gains[k] = g * scale;
            }
        }
        if (!send) sendGain = 0;
        // Miles runs the sample low-pass on the resampled data at the mix rate, with the cutoff a
        // fraction of the sample's Nyquist (a 44.1 kHz sample at occlusion 0.95 cuts at 1323 Hz,
        // measured with fs = 22050), and quantizes the coefficients to 1/4096 (LOWPASS_CONSTANT_INFO
        // A, B0, B1 read back from mss32.dll). Cutoffs at or above the bus Nyquist leave it off.
        float const cut = cutoff();
        if (cut != filterCut || rate != filterRate)
        {
            filterCut = cut;
            filterRate = rate;
            float const hz = cut * rate / 2;
            bool const was = filtering;
            filtering = cut < 1 && hz > 0 && hz < 0.5f * mixRate;
            if (filtering)
            {
                filter.lowPass(hz, float(mixRate));
                filter.quantize();
            }
            if (filtering && !was)
                filterState[0] = filterState[1] = BiquadState();
        }
        double step = double(rate) * shift / mixRate;
        for (unsigned i = 0; i < frames; ++i)
        {
            if (cursor >= loopEnd && remaining != 1 && loopEnd > loopBegin)
            {
                if (remaining > 1)
                    --remaining;
                cursor = double(loopBegin) + fmod(cursor - loopEnd, double(loopEnd - loopBegin));
            }
            ma_uint64 index = static_cast<ma_uint64>(cursor);
            if (index >= source->length || !source->fill(index, loopBegin))
            {
                cursor = double(source->length);
                playing = false;
                break;
            }
            float frac = static_cast<float>(cursor - index);
            const float *p = source->buffer + (index - source->blockBegin)*2;
            float a0 = p[0], b0 = p[1], a1 = p[2], b1 = p[3];
            // R2-AV-01: on the last frame of a loop that wraps again, the next point is the loop's first frame.
            if (index + 1 == loopEnd && remaining != 1 && loopEnd > loopBegin && frac != 0)
            {
                if (source->loopHeadAt != loopBegin) source->fill(loopBegin, loopBegin);   // first wrap after the loop was set past its head
                if (source->loopHeadAt == loopBegin) { a1 = source->loopHead[0]; b1 = source->loopHead[1]; }
            }
            float a = a0 + frac * (a1 - a0), b = b0 + frac * (b1 - b0);
            if (filtering)
            {
                a = filterState[0].run(filter, a);
                b = filterState[1].run(filter, b);
            }
            if (stereoLayout)
            {
                out[2*i] += l * a;
                out[2*i+1] += r * b;
            }
            else
            {
                float *o = out + i*n;
                // 3D voices are mono (stereo sources downmixed); a one-speaker configuration downmixes 2D
                // stereo too (measured 0.5 (L + R)).
                float const m = 0.5f * (a + b);
                bool const mono = spatial || n == 1;
                for (int k = 0; k < n; ++k)
                    o[k] += gains[k] * (mono ? m : fromRight[k] ? b : a);
            }
            if (sendGain != 0) send[i] += sendGain * 0.5f * (a + b);
            cursor += step;
        }
    }
};

struct GameVoice : GameVoiceSettings
{
    GameVoice *next = nullptr;                             // allocated voices, or the retired list
    GameVoice *nextLive = nullptr;                         // voices of the mix() in progress
    GameEndCallback callback = nullptr;
    int repeats = 1;
    std::atomic<bool> playing{false};                      // written under the lock
    std::atomic<double> shown{0};                          // cursor after the last mix(), for the game thread without the lock
    bool armed = false;                                    // game thread only: started inside beginStarts()/endStarts(), plays from endStarts()
    bool pending = false;
    bool fresh = false;                                    // started since the last mix(): clear the filter history
    // Changed by the game while mix() rendered: the game's value wins over the write-back.
    bool movedCursor = false, movedRun = false, movedRepeats = false;
    GameVoiceRender live;                                  // mixing thread only
    ~GameVoice() { delete source; }

    void moveTo(double to)
    {
        cursor = to;
        shown.store(to, std::memory_order_release);
        movedCursor = true;
    }
    // A sound just loaded, not yet known to the mixer or put in under its lock.
    void take(GameSource *loaded)
    {
        source = loaded;
        backpackTicket = 0;
        moveTo(0);
        movedRun = true;
        rate = source ? int(source->sampleRate) : 0;
        loopBegin = 0;
        loopEnd = source ? source->length : 0;
    }
};

#if defined(__EMSCRIPTEN__) || defined(SWG_MOVIE_AUDIO_HOOKS)
struct GameMovieStream
{
    // Heron's waveOut queue: 128 buffers of at most 4096 interleaved samples.
    static constexpr int maxWrite = 4096;
    static constexpr int capacity = 128*maxWrite;
    short *ring = new short[capacity];
    int channels = 2, readAt = 0, queued = 0;   // in samples
    double step = 1, phase = 0;
    bool paused = false;
    // R2-AV-02: soundtrack position, in frames taken off the queue (played or skipped), and whether the sound already
    // broke off (the queue ran empty, or the device was suspended), so a resync costs no extra click.
    long long played = 0;
    bool broken = false;
    GameMovieStream *next = nullptr;
    ~GameMovieStream() { delete[] ring; }
    void drop(int frames)
    {
        readAt = (readAt + frames*channels) % capacity;
        queued -= frames*channels;
        played += frames;
    }
    float sample(int frame, int channel) const
    {
        return ring[(readAt + frame*channels + (channels == 2 ? channel : 0)) % capacity] * (1.0f/32768.0f);
    }
    // AV-10/AV-11: Bink's soundtrack is a Miles 2D sample on the 22050 Hz digital driver, so the stream renders on the
    // bus like a 2D GameVoice at full volume: linear interpolation from the movie rate to the bus rate (the bus
    // resampler then band-limits it as Miles' driver does), a stereo track on FL/FR, a mono track by the 2D mono rule
    // (GameVoice::render, !spatial). An empty queue outputs silence and resumes where it stopped.
    void renderBus(float *mix, unsigned frames, const Layout &layout)
    {
        if (paused) return;
        int const n = layout.logical;
        bool const stereoLayout = layout.table == nullptr;
        float gains[maxSpeakers] = {};
        bool fromRight[maxSpeakers] = {};
        if (!stereoLayout)
        {
            float const front = frontLevel(1, 1), back = 1;
            float const scale = float(pow(10.0, double(layout.dryDb) / 20));
            for (int k = 0; k < n; ++k)
            {
                int const id = layout.ids[k], side = speakerSide(id);
                fromRight[k] = side == sideRight;
                float const g = channels != 1 ? (id == speakerFL || id == speakerFR ? 1.0f : 0.0f) :
                    side == sideLeft || side == sideRight ? 1.0f : side == sideBack ? back : (front > 1 ? 1 : front);
                gains[k] = g * scale;
            }
        }
        for (unsigned i = 0; i < frames; ++i)
        {
            if (queued < 2*channels) { broken = broken || played > 0; return; }
            float const t = float(phase);
            float const a0 = sample(0, 0), a1 = sample(1, 0), b0 = sample(0, 1), b1 = sample(1, 1);
            float const a = a0 + (a1 - a0)*t, b = b0 + (b1 - b0)*t;
            if (stereoLayout)
            {
                mix[2*i] += a;
                mix[2*i+1] += b;
            }
            else
            {
                float *o = mix + i*n;
                float const m = 0.5f * (a + b);
                for (int k = 0; k < n; ++k) o[k] += gains[k] * (n == 1 ? m : fromRight[k] ? b : a);
            }
            phase += step;
            while (phase >= 1 && queued >= 2*channels)
            {
                drop(1);
                phase -= 1;
            }
        }
    }
};
namespace { GameMovieStream *movies = nullptr; }
#endif

struct GameMixer
{
    ma_device device{};
    // mutex: everything the game's calls change; held briefly. renderMutex: one mix() at a time (the device thread, or
    // the keeper on the game thread); taken before mutex, never while holding it.
    Mutex mutex{}, renderMutex{};
    GameVoice *head = nullptr;
    // Released voices (and voices wrapping a replaced sound) a running mix() may still read. service() and the sample
    // calls free them on the game thread once no mix() is running.
    GameVoice *retired = nullptr;
    GameVoice *live = nullptr;                             // voices of the mix() in progress
    bool rendering = false;
    Scene scene;
    Reverb reverb;
    OutputResampler resampler;
    static constexpr int busBlock = 256;
    // Owned by the rendering side, protected by renderMutex. Never allocate
    // on the worklet or call back into the game from the audio thread.
    float beforeCue[busBlock * maxSpeakers];
    unsigned renderedCue = 0;
    const Layout *layout = &layouts[0];
    int outputs = 2;                                       // device (or offline) channels
    bool direct = true;                                    // outputs carry the physical channels in order
    float route[maxOutputs][maxSpeakers] = {};
    float wetScale = 1;
    float dolbyLine[dolbyDelay] = {};
    int dolbyAt = 0;
    float bus[(busBlock + OutputResampler::taps)*maxSpeakers] = {};
    int busCount = OutputResampler::taps;                   // starts with silent history
    double busTime = OutputResampler::half - 1;
    int room = ENVIRONMENT_GENERIC;
    float reverbTime = rooms[0].time, reverbPredelay = rooms[0].predelay, reverbDamping = rooms[0].damping;
    float masterDry = 1, masterWet = 1, roomTrim = 1;   // Miles: master wet is 1 until a room type is set
    // The mix() in progress renders with this copy.
    struct Room { Scene scene; float time, predelay, damping, dry, wet, trim; } now{};
    bool online = false;
    int cpu = 0, delay = 0;
    std::atomic<int> latency{0};
    Ticks previous = 0;
    // AV-06/AV-07: a browser device can be open but not rendering (AudioContext suspended until the first user
    // gesture; the browser may also suspend it later). Native plays from launch, so voices advance, EOS fires and
    // movie audio is consumed in real time. While the device has not rendered for keeperStall, service() renders
    // the owed time on the game thread and discards it (nothing audible), so nothing piles up to burst out on
    // unlock and the movie soundtrack stays on the picture's wall clock.
    bool keeper = false;                 // a real device is open (not the offline mixer)
    // Render callbacks so far. The device thread only counts: in a browser AudioWorklet it has no monotonic clock,
    // and a bad time stamp here made the keeper mix beside a running device (all sound at twice the speed).
    // The game thread stamps its own time in keeperFrom when it sees the count change.
    std::atomic<unsigned> renders{0};
    unsigned rendersSeen = 0;            // game thread only
    bool keeperRan = false;              // game thread only: the keeper has rendered since the device last did
    Ticks keeperFrom = 0;                // ticks already accounted for (device open time, last seen render or keeper)
    GameMixer() { mutexInit(mutex); mutexInit(renderMutex); }
    ~GameMixer() { mutexDestroy(renderMutex); mutexDestroy(mutex); }
};

namespace
{
    struct Guard
    {
        Guard() { GameAudio::lock(); }
        ~Guard() { GameAudio::unlock(); }
    };

    // Hand a voice to the retired list (under the lock), and free that list when no mix() can still read it.
    void retire(GameVoice *s) { s->next = mixer->retired; mixer->retired = s; }
    void freeRetired()
    {
        GameVoice *s = nullptr;
        {
            Guard guard;
            if (!mixer || mixer->rendering) return;
            s = mixer->retired;
            mixer->retired = nullptr;
        }
        while (s) { GameVoice *n = s->next; delete s; s = n; }
    }

    // The device's data callback: mix plus the latency/cpu statistics.
    void render(float *out, unsigned frames)
    {
        Ticks const frequency = ticksPerSecond();
        Ticks const start = ticksNow();
        GameAudio::mix(out, frames);
        Ticks const end = ticksNow();
        if (mixer) mixer->renders.fetch_add(1, std::memory_order_release);
        Guard guard;
        mixer->delay = mixer->previous ?
            int((start - mixer->previous) * 1000 / frequency) : 0;
        mixer->previous = start;
        if (frames)
            mixer->cpu = int((end - start) * 100LL * outputRate /
                (frequency * frames));
    }

    void playback(ma_device *, void *out, const void *, ma_uint32 frames)
    {
        render(static_cast<float *>(out), frames);
    }
}

namespace GameAudio
{
    static std::atomic<unsigned> heardTicket{0};

    unsigned heardBackpack() { return heardTicket.load(std::memory_order_acquire); }

    static void mixFrames(float *, unsigned, bool device);
    void lock() { if (mixer) mutexLock(mixer->mutex); }
    void unlock() { if (mixer) mutexUnlock(mixer->mutex); }
    int latency() { return mixer ? mixer->latency.load(std::memory_order_acquire) : 0; }
    int cpu() { Guard guard; return mixer ? mixer->cpu : 0; }
    int delay() { Guard guard; return mixer ? mixer->delay : 0; }
    const char *version() { return "miniaudio " MA_VERSION_STRING; }

    static void setLayout(const Layout &layout)
    {
        mixer->layout = &layout;
        mixer->wetScale = float(pow(10.0, double(layout.wetDb) / 20));
        mixer->outputs = layout.physical;
        mixer->direct = true;
    }

    // Route the physical channels to the device's channel map: in order when it matches, else the
    // Windows fold-down (buildRoute).
    static void routeTo(const ma_channel *map, int outputs)
    {
        GameMixer &g = *mixer;
        Layout const &l = *g.layout;
        g.outputs = outputs;
        g.direct = outputs == l.physical;
        for (int c = 0; g.direct && c < outputs; ++c)
            g.direct = l.physical == 1 ? true : map[c] == maChannel(l.physicalIds[c]);
        if (!g.direct)
            buildRoute(l, map, outputs, g.route);
    }

    static bool openDevice(int channels, const ma_channel *map)
    {
        ma_device_config cfg = ma_device_config_init(ma_device_type_playback);
        cfg.playback.format = ma_format_f32;
        cfg.playback.channels = ma_uint32(channels);
        cfg.playback.pChannelMap = const_cast<ma_channel *>(map);
        cfg.sampleRate = outputRate;
        cfg.dataCallback = playback;
#ifdef SWG_GAMEAUDIO_NULL_DEVICE
        static ma_context nullContext;
        ma_backend const nullBackend = ma_backend_null;
        static bool nullContextReady = ma_context_init(&nullBackend, 1, nullptr, &nullContext) == MA_SUCCESS;
        return nullContextReady && ma_device_init(&nullContext, &cfg, &mixer->device) == MA_SUCCESS;
#else
        if (ma_device_init(nullptr, &cfg, &mixer->device) != MA_SUCCESS) return false;
#ifdef __EMSCRIPTEN__
        // miniaudio resumes its AudioContext only on touchend/click. A keyboard-first player should hear the
        // game after the first key, as on native where sound starts at once: add keydown, mousedown and
        // pointerdown to its unlock events (miniaudio.unlock removes every listed type once it runs).
        // (JS bodies sit in an IIFE: the preprocessor would split EM_ASM's argument at top-level commas.)
        EM_ASM({(function() {
            var m = typeof window !== 'undefined' ? window.miniaudio : undefined;
            if (!m || typeof document === 'undefined') return;
            ['keydown', 'mousedown', 'pointerdown'].forEach(function(t) {
                if (m.unlock_event_types.indexOf(t) < 0) {
                    m.unlock_event_types.push(t);
                    document.addEventListener(t, m.unlock, true);
                }
            });
        })();});
#if defined(__wasm64__)
        // Memory64: miniaudio's ScriptProcessor callback passes the device and buffer pointers to its exported
        // ma_device_process_pcm_frames_playback__webaudio as JS Numbers, but a wasm64 export takes them as BigInt
        // ("Cannot convert ... to a BigInt", measured). miniaudio.h stays pinned, so rebind the export once to
        // convert. (The shipped client never takes this main-thread path: it runs main on a pthread and uses the
        // AudioWorklet device; this keeps the path working for main-thread builds and tests.)
        EM_ASM({(function() {
            if (typeof _ma_device_process_pcm_frames_playback__webaudio !== 'function' || _ma_device_process_pcm_frames_playback__webaudio.swg64) return;
            var f = _ma_device_process_pcm_frames_playback__webaudio;
            var g = function(d, n, p) { return f(BigInt(d), n, BigInt(p)); };
            g.swg64 = true;
            _ma_device_process_pcm_frames_playback__webaudio = g;
        })();});
#endif
#endif
        return true;
#endif
    }

    // Open with the device's own channel layout as the client layout too, so miniaudio passes channels
    // through unchanged (its converter would otherwise remix, e.g. side to back) and buildRoute does the
    // whole fold-down. channels 0: the device's native count.
    static bool openNative(int channels)
    {
        if (!openDevice(channels, nullptr)) return false;
        const auto &p = mixer->device.playback;
        bool same = p.channels == p.internalChannels;
        for (ma_uint32 c = 0; same && c < p.channels; ++c) same = p.channelMap[c] == p.internalChannelMap[c];
        if (same) return true;
        ma_channel map[MA_MAX_CHANNELS];
        ma_uint32 const n = p.internalChannels;
        memcpy(map, p.internalChannelMap, n*sizeof(ma_channel));
        ma_device_uninit(&mixer->device);
        return openDevice(int(n), map);
    }

#ifdef __EMSCRIPTEN__
    // The Web Audio destination of the open device: returns maxChannelCount (2 if the browser does not say)
    // and, when want > 0 fits, switches it to want discrete channels so the browser does not upmix or
    // downmix our speakers itself.
    static int webDestination(int want)
    {
        int const max = EM_ASM_INT({
            var device = window.miniaudio.get_device_by_index($0);
            var destination = device.webaudio.destination;
            var max = destination.maxChannelCount | 0;
            if ($1 > 0 && $1 <= max) {
                destination.channelCount = $1;
                destination.channelCountMode = 'explicit';
                destination.channelInterpretation = 'discrete';
            }
            return max;
        }, mixer->device.webaudio.deviceIndex, want);
        return max > 0 ? max : 2;
    }
#endif

#ifdef SWG_WEB_WORKLET
    // ---- Browser device when the game runs on a pthread (the shipped -sPROXY_TO_PTHREAD build) ----
    // Web Audio exists only on the browser main thread, so miniaudio's context init fails on the game
    // thread (typeof window === 'undefined'). The context and an AudioWorklet node are created on the
    // main thread (proxied); the game thread waits for them. The worklet's process() runs GameAudio::mix
    // on the browser's audio rendering thread, the counterpart of miniaudio's device thread on native:
    // the same lock, the same mixer, 128-frame quanta, nothing on the busy main thread.
    struct WebOut
    {
        EMSCRIPTEN_WEBAUDIO_T context = 0, node = 0;
        int channels = 2, max = 2, rate = 0, latencyMs = 0;
        std::atomic<int> active{0}, busy{0}, result{0};   // result: 0 pending, 1 running node, -1 failed after thread start, -2 thread start failed
        sem_t done;
        float *scratch = nullptr;
        int scratchFrames = 0;
        void *stack = nullptr;
    };
    // A WebOut is never freed: the audio thread may still hold it after the node is destroyed.
    static WebOut *web = nullptr;
    static const SwgWebAudioApi *webApi = nullptr;
    constexpr uint32_t webStackSize = 1u << 20;   // dr_mp3 needs more than 64 KiB (see tests); 16-byte aligned
    constexpr int webMaxFrames = 4096;            // render quantum is 128 (Web Audio 1.0); room for larger hints

    static bool webProcess(int, const AudioSampleFrame *, int numOutputs, AudioSampleFrame *outputs, int,
        const AudioParamFrame *, void *userData)
    {
        if (!userData || numOutputs < 1 || !outputs) return true;
        WebOut &w = *static_cast<WebOut *>(userData);
        AudioSampleFrame &o = outputs[0];
        int const n = o.numberOfChannels, frames = o.samplesPerChannel;
        if (n <= 0 || frames <= 0 || !o.data) return true;
        // busy/active (sequentially consistent) let shutdown wait until no callback is inside the mixer.
        w.busy.store(1);
        if (w.active.load() && n == w.channels && frames <= w.scratchFrames && w.scratch)
        {
            // Not render(): no clock on this thread, so no cpu/delay statistics (both stay 0; debug text only).
            mixFrames(w.scratch, unsigned(frames), true);
            mixer->renders.fetch_add(1, std::memory_order_release);
            for (int c = 0; c < n; ++c)
                for (int i = 0; i < frames; ++i)
                    o.data[c*frames + i] = w.scratch[i*n + c];
        }
        else
            memset(o.data, 0, size_t(n)*size_t(frames)*sizeof(float));
        w.busy.store(0);
        return true;
    }

    // Main thread: the context (48 kHz, interactive latency) and what the destination offers.
    static void webCreate(WebOut *w)
    {
        // No device (as before) when the app did not link the worklet runtime in (GameAudioWebAudio.h).
        if (!webApi)
            return;
        if (!EM_ASM_INT({ return typeof AudioContext !== 'undefined' && typeof AudioWorkletNode !== 'undefined'; }))
            return;
        EmscriptenWebAudioCreateAttributes attributes = {"interactive", outputRate, AUDIO_CONTEXT_RENDER_SIZE_DEFAULT};
        w->context = webApi->createContext(&attributes);
        if (!w->context) return;
        w->rate = webApi->sampleRate(w->context);
        w->max = EM_ASM_INT({ return emscriptenGetAudioObject($0).destination.maxChannelCount | 0; }, w->context);
        // One quantum plus the context's own buffering (baseLatency); the output device's latency is not known
        // until it runs.
        w->latencyMs = EM_ASM_INT({
            var c = emscriptenGetAudioObject($0);
            return Math.round(1000 * (128 / c.sampleRate + (c.baseLatency || 0)));
        }, w->context);
    }

    static void webFinish(WebOut *w, int result)
    {
        w->result.store(result);
        sem_post(&w->done);
    }

    static void webNodeReady(EMSCRIPTEN_WEBAUDIO_T context, bool success, void *userData)
    {
        WebOut *w = static_cast<WebOut *>(userData);
        if (!w->context) return;   // closed after a timed-out start
        if (!success) { webFinish(w, -1); return; }
        int outputChannels[1] = {w->channels};
        EmscriptenAudioWorkletNodeCreateOptions options = {};
        options.numberOfInputs = 0;
        options.numberOfOutputs = 1;
        options.outputChannelCounts = outputChannels;
        w->node = webApi->createNode(context, "swg-gameaudio", &options, webProcess, w);
        if (!w->node) { webFinish(w, -1); return; }
        webApi->connect(w->node, context, 0, 0);
        // A discrete destination passes our channels to the device in order (Windows WAVE order), as in the
        // ScriptProcessor path; mono and stereo leave it alone (mono keeps the browser's up-mix).
        // Autoplay: the context starts suspended until the page has a user gesture. Resume now (allowed once
        // the page was activated) and on the first keydown, mousedown, pointerdown, touchend or click.
        EM_ASM({(function(c, channels) {
            if (channels > 2 && channels <= c.destination.maxChannelCount) {
                c.destination.channelCount = channels;
                c.destination.channelCountMode = 'explicit';
                c.destination.channelInterpretation = 'discrete';
            }
            var types = ['keydown', 'mousedown', 'pointerdown', 'touchend', 'click'];
            var remove = function() {
                types.forEach(function(t) { document.removeEventListener(t, c.swgUnlock, true); });
            };
            c.swgUnlock = function() {
                if (c.state === 'closed') { remove(); return; }
                c.resume().then(function() { if (c.state === 'running') remove(); }, function() {});
            };
            var add = function() {
                if (typeof document !== 'undefined')
                    types.forEach(function(t) { document.addEventListener(t, c.swgUnlock, true); });
            };
            // R2-AV-07: the browser may suspend a running context later (output device lost, audio service restart).
            // Listen again, so the next key press or click brings the sound back.
            c.swgState = function() { if (c.state === 'running') remove(); else if (c.state !== 'closed') add(); };
            c.addEventListener('statechange', c.swgState);
            c.swgUnlockRemove = function() { c.removeEventListener('statechange', c.swgState); remove(); };
            add();
            c.resume().catch(function() {});
        })(emscriptenGetAudioObject($0), $1);}, context, w->channels);
        webFinish(w, 1);
    }

    static void webThreadReady(EMSCRIPTEN_WEBAUDIO_T context, bool success, void *userData)
    {
        WebOut *w = static_cast<WebOut *>(userData);
        if (!w->context) return;
        if (!success) { webFinish(w, -2); return; }
        static const WebAudioWorkletProcessorCreateOptions processor = {"swg-gameaudio", 0, nullptr};
        webApi->createProcessor(context, &processor, webNodeReady, w);
    }

    // Main thread: start the worklet's wasm thread, then the processor and the node (asynchronous; webFinish
    // wakes the game thread).
    static void webStart(WebOut *w)
    {
        webApi->startThread(w->context, w->stack, webStackSize, webThreadReady, w);
    }

    // Main thread: disconnect and close. Nothing in the mixer is touched after active is cleared.
    static void webClose(WebOut *w)
    {
        if (!w->context) return;
        // emscripten_destroy_audio_context only suspends; close it afterwards to release the output device.
        EM_ASM({
            var c = emscriptenGetAudioObject($0);
            if (c.swgUnlockRemove) c.swgUnlockRemove();
            setTimeout(function() { c.close().catch(function() {}); }, 0);
        }, w->context);
        if (w->node) webApi->destroyNode(w->node);
        webApi->destroyContext(w->context);
        w->node = 0;
        w->context = 0;
    }

    // Run f(w) on the browser main thread and wait. emscripten_proxy_sync is typed (void(*)(void *)), so it is
    // correct on wasm64 too; the legacy EM_FUNC_SIG_VI route passes the pointer as i32 and traps there with
    // "function signature mismatch".
    static void onMain(void (*f)(WebOut *), WebOut *w)
    {
        if (emscripten_is_main_runtime_thread()) { f(w); return; }
        struct Call { void (*f)(WebOut *); WebOut *w; } call = {f, w};
        emscripten_proxy_sync(emscripten_proxy_get_system_queue(), emscripten_main_runtime_thread_id(),
            [](void *arg) { Call *c = static_cast<Call *>(arg); c->f(c->w); }, &call);
    }

    static void webStop()
    {
        if (!web) return;
        web->active.store(0);
        while (web->busy.load()) {}
        onMain(webClose, web);
        web = nullptr;
    }

    // Release buffers owned by WebOut on failed opens. Under Emscripten pthreads,
    // emscripten_start_wasm_audio_worklet_thread_async() synchronously calls
    // _emscripten_init_pthread() (system/lib/wasm_worker/library_wasm_worker.c), which
    // links w->stack into musl's global thread list before addModule() runs, with no unlink
    // path on failure. So only free w->stack on pre-webStart failures.
    static void webReleaseResources(WebOut *w, bool freeStack)
    {
        if (w->scratch) { free(w->scratch); w->scratch = nullptr; w->scratchFrames = 0; }
        if (freeStack && w->stack) { free(w->stack); w->stack = nullptr; }
    }

    // Game thread: open the worklet device with the configuration's channels (same layout rules as the
    // ScriptProcessor path below), waiting up to 20 s for the asynchronous worklet start.
    static bool webOpen(bool system)
    {
        webApi = swg_gameaudio_webaudio ? swg_gameaudio_webaudio() : nullptr;
        WebOut *w = new WebOut;
        if (sem_init(&w->done, 0, 0) != 0)
        {
            delete w;
            return false;
        }
        onMain(webCreate, w);
        if (!w->context || w->rate != int(outputRate))
        {
            onMain(webClose, w);
            webReleaseResources(w, true);
            sem_destroy(&w->done);
            delete w;
            return false;
        }
        int const max = w->max > 0 ? w->max : 2;
        int channels;
        if (system)
        {
            const Layout *l = findLayout(systemSpec(max));
            if (l) setLayout(*l);
            channels = mixer->layout->physical;
        }
        else
        {
            channels = mixer->layout->physical;
            if (channels > 2 && max < channels)
            {
                int const fit = max >= 8 ? 8 : max >= 6 ? 6 : max >= 4 ? 4 : max >= 2 ? 2 : 1;
                ma_channel map[MA_MAX_CHANNELS];
                ma_channel_map_init_standard(ma_standard_channel_map_webaudio, map, MA_MAX_CHANNELS, ma_uint32(fit));
                routeTo(map, fit);
                channels = fit;
            }
        }
        w->channels = channels;
        w->scratchFrames = webMaxFrames;
        w->scratch = static_cast<float *>(malloc(sizeof(float)*size_t(webMaxFrames)*size_t(channels)));
        w->stack = aligned_alloc(16, webStackSize);
        if (!w->scratch || !w->stack)
        {
            onMain(webClose, w);
            webReleaseResources(w, true);
            sem_destroy(&w->done);
            delete w;
            return false;
        }
        mixer->latency.store(w->latencyMs, std::memory_order_release);
        w->active.store(1);   // the mixer is ready; the node may render as soon as it exists
        onMain(webStart, w);
        timespec deadline;
        clock_gettime(CLOCK_REALTIME, &deadline);
        deadline.tv_sec += 20;
        while (sem_timedwait(&w->done, &deadline) != 0 && errno == EINTR) {}
        if (w->result.load() != 1)
        {
            web = w;
            webStop();   // clears active, drains busy, closes context on main; late callbacks bail on !w->context
            // Keep w->stack leaked even when result == -2: _emscripten_init_pthread()
            // already linked it into musl's global thread list before addModule() ran.
            webReleaseResources(w, false);
            sem_destroy(&w->done);
            return false;
        }
        web = w;
        mixer->keeper = true;
        mixer->keeperFrom = ticksNow();
        return true;
    }
#endif

    HDIGDRIVER start(bool offline, int spec)
    {
        if (mixer)
            return nullptr;
        mixer = new GameMixer;
        bool const system = spec == MSS_MC_USE_SYSTEM_CONFIG;
        const Layout *wanted = findLayout(system ? MSS_MC_STEREO : spec);
        setLayout(wanted ? *wanted : layouts[0]);
        if (offline)
            return mixer;
        ma_channel map[maxSpeakers];
        bool opened;
#ifdef SWG_WEB_WORKLET
        // Game on a pthread: Web Audio is out of reach of miniaudio here; use the AudioWorklet device.
        if (!emscripten_is_main_browser_thread())
        {
            if (!webOpen(system))
            {
                shutdown();
                return nullptr;
            }
            return mixer;
        }
#endif
#ifdef __EMSCRIPTEN__
        // Browser: open with the configuration's channels; keep them if destination.maxChannelCount allows,
        // otherwise reopen with the largest standard layout that fits and fold down as Windows would.
        if (system)
        {
            opened = openDevice(2, nullptr);
            if (opened)
            {
                const Layout *l = findLayout(systemSpec(webDestination(0)));
                if (l && l->physical != 2)
                {
                    ma_device_uninit(&mixer->device);
                    setLayout(*l);
                    ma_channel_map_init_standard(ma_standard_channel_map_webaudio, map, maxSpeakers, ma_uint32(l->physical));
                    opened = openDevice(l->physical, map);
                    if (opened && l->physical > 2) webDestination(l->physical);
                }
            }
        }
        else
        {
            // A discrete destination passes channels to the device in order, so the speakers go out in their
            // Windows (WAVE) order, labelled with miniaudio's Web Audio map so it passes them through as they
            // are (the two agree for 1, 2, 4, 6 and 8 channels; Web Audio defines no 7-channel order).
            int const want = mixer->layout->physical;
            ma_channel_map_init_standard(ma_standard_channel_map_webaudio, map, maxSpeakers, ma_uint32(want));
            opened = openDevice(want, map);
            // Mono keeps the browser's speaker up-mix (one channel to both front speakers, as Windows plays it).
            if (opened && want > 2)
            {
                int const max = webDestination(want);
                if (max < want)
                {
                    int const fit = max >= 8 ? 8 : max >= 6 ? 6 : max >= 4 ? 4 : max >= 2 ? 2 : 1;
                    ma_device_uninit(&mixer->device);
                    opened = openNative(fit);
                    if (opened)
                    {
                        if (fit > 2) webDestination(fit);
                        routeTo(mixer->device.playback.channelMap, fit);
                    }
                }
            }
        }
#else
        // Native: ask miniaudio for the configuration's layout; if the device has fewer channels or another
        // map, reopen with the device's own layout and fold down as Windows would. USE_SYSTEM_CONFIG takes
        // the device's reported layout.
        if (system)
        {
            opened = openNative(0);
            if (opened)
            {
                const Layout *l = findLayout(systemSpec(int(mixer->device.playback.internalChannels)));
                setLayout(l ? *l : layouts[0]);
                routeTo(mixer->device.playback.channelMap, int(mixer->device.playback.channels));
            }
        }
        else
        {
            Layout const &l = *mixer->layout;
            int const want = l.physical;
            for (int c = 0; c < want; ++c) map[c] = want == 1 ? ma_channel(MA_CHANNEL_MONO) : maChannel(l.physicalIds[c]);
            opened = openDevice(want, map);
            if (opened && want != 2)
            {
                const auto &p = mixer->device.playback;
                bool fits = int(p.internalChannels) >= want;
                for (int c = 0; fits && c < want; ++c)
                {
                    bool found = false;
                    for (ma_uint32 d = 0; d < p.internalChannels; ++d) found = found || p.internalChannelMap[d] == map[c];
                    fits = found || want == 1;
                }
                if (!fits)
                {
                    ma_device_uninit(&mixer->device);
                    opened = openNative(0);
                    if (opened) routeTo(mixer->device.playback.channelMap, int(mixer->device.playback.channels));
                }
            }
        }
#endif
        if (!opened)
        {
            shutdown();
            return nullptr;
        }
        mixer->online = true;
        mixer->keeper = true;
        mixer->keeperFrom = ticksNow();
        const auto &p = mixer->device.playback;
        if (p.internalSampleRate)
            mixer->latency.store(int(1000ULL*p.internalPeriodSizeInFrames*p.internalPeriods/p.internalSampleRate), std::memory_order_release);
        if (ma_device_start(&mixer->device) != MA_SUCCESS)
            shutdown();
        return mixer;
    }

    void shutdown()
    {
        if (!mixer)
            return;
#ifdef SWG_WEB_WORKLET
        webStop();
#endif
        if (mixer->online)
            ma_device_uninit(&mixer->device);
        while (mixer->head)
            AIL_release_sample_handle(mixer->head);
        freeRetired();
        delete mixer;
        mixer = nullptr;
    }

    void listener(float x, float y, float z, float fx, float fy, float fz, float ux, float uy, float uz)
    {
        Guard guard;
        if (!mixer) return;
        // Miles (left-handed): right = up x forward; the measured positioner uses the orthonormal basis.
        Point const f = normalized({fx,fy,fz});
        Point const r = normalized({uy*fz-uz*fy, uz*fx-ux*fz, ux*fy-uy*fx});
        mixer->scene.position = {x,y,z};
        mixer->scene.forward = f;
        mixer->scene.right = r;
        mixer->scene.up = {f.y*r.z-f.z*r.y, f.z*r.x-f.x*r.z, f.x*r.y-f.y*r.x};
    }

    int channels() { Guard guard; return mixer ? mixer->outputs : 2; }
    int speakers() { Guard guard; return mixer ? mixer->layout->spec : MSS_MC_STEREO; }

    // One block of the 22050 Hz bus: voices (dry) plus the reverb of their sends, as Miles mixes, in the
    // configuration's physical channels (Dolby Surround is matrix-encoded here).
    static void renderBus(float *out, unsigned n)
    {
        GameMixer &g = *mixer;
        Layout const &layout = *g.layout;
        int const logical = layout.logical;
        float send[GameMixer::busBlock];
        float encode[GameMixer::busBlock*3];
        float *mix = layout.physical != logical ? encode : out;
        memset(mix, 0, n*logical*sizeof(float));
        GameMixer::Room const &now = g.now;
        bool const reverb = now.wet > 0;
        if (reverb)
        {
            g.reverb.configure(now.time, now.predelay, now.damping);
            memset(send, 0, n*sizeof(float));
        }
        for (GameVoice *s = g.live; s; s = s->nextLive)
            if (s->live.playing)
            {
                // Require a finite, nonzero *change* in the dry bus from the
                // tagged voice itself. Background music does not satisfy it.
                unsigned const ticket = s->live.backpackTicket;
                bool const inspect = ticket && ticket > g.renderedCue && now.dry > 0 &&
                    ticket > heardTicket.load(std::memory_order_relaxed);
                if (inspect) memcpy(g.beforeCue, mix, n*logical*sizeof(float));
                s->live.render(mix, reverb ? send : nullptr, n, now.scene, layout);
                if (inspect)
                    for (unsigned i = 0; i < n*logical; ++i)
                        if (std::isfinite(mix[i]) && mix[i] != g.beforeCue[i])
                        {
                            g.renderedCue = ticket;
                            break;
                        }
            }
#if defined(__EMSCRIPTEN__) || defined(SWG_MOVIE_AUDIO_HOOKS)
        {
            Guard guard;   // the game appends to these queues; reading them is a short copy, no decoding
            for (GameMovieStream *m = movies; m; m = m->next)
                m->renderBus(mix, n, layout);
        }
#endif
        if (now.dry != 1)
            for (unsigned i = 0; i < n*logical; ++i) mix[i] *= now.dry;
        if (reverb)
        {
            // Every speaker gets the reverb (Miles: speaker reverb levels 1/1), scaled per configuration. Miles'
            // two reverb outputs differ by 1.5 dB (left louder, measured in every configuration): speakers at even
            // logical indices (FL, FC, BL, ...) take +0.76 dB, odd ones (FR, LFE, BR, ...) -0.76 dB.
            float const wetGain = Reverb::outputGain * now.wet * now.trim * g.wetScale;
            float const even = 1.0914f, odd = 0.9162f;
            for (unsigned i = 0; i < n; ++i)
            {
                float const w = wetGain * g.reverb.run(send[i]);
                for (int k = 0; k < logical; ++k) mix[i*logical + k] += w * (k & 1 ? odd : even);
            }
        }
        if (mix == encode)
            for (unsigned i = 0; i < n; ++i)
            {
                float const bc = g.dolbyLine[g.dolbyAt];
                g.dolbyLine[g.dolbyAt] = encode[i*3 + 2];
                g.dolbyAt = g.dolbyAt + 1 == dolbyDelay ? 0 : g.dolbyAt + 1;
                out[2*i] = 0.5f * encode[i*3] + 0.5f * bc;
                out[2*i+1] = 0.5f * encode[i*3 + 1] - 0.5f * bc;
            }
    }

    // Resample the 22050 Hz bus to the device rate (physical channels, interleaved), rendering bus blocks
    // as the filter needs them.
    static void resample(float *out, unsigned frames)
    {
        GameMixer &g = *mixer;
        int const channels = g.layout->physical;
        double const busStep = double(mixRate) / outputRate;
        for (unsigned i = 0; i < frames; ++i)
        {
            int n = int(g.busTime);
            if (n + OutputResampler::half >= g.busCount)
            {
                int const keep = n - OutputResampler::half + 1;
                memmove(g.bus, g.bus + keep*channels, (g.busCount - keep)*channels*sizeof(float));
                g.busCount -= keep;
                g.busTime -= keep;
                n -= keep;
                // Render only what this call still needs (plus the filter's 24-frame lookahead), so
                // voice positions and parameter changes lag the device by about 1 ms, not a block.
                int need = int(g.busTime + (frames - 1 - i) * busStep) + OutputResampler::half + 1 - g.busCount;
                need = need < 1 ? 1 : need > GameMixer::busBlock ? GameMixer::busBlock : need;
                renderBus(g.bus + g.busCount*channels, unsigned(need));
                g.busCount += need;
            }
            int r0, r1;
            float t;
            OutputResampler::phaseOf(g.busTime - n, r0, r1, t);
            const float *k0 = g.resampler.kernel[r0], *k1 = g.resampler.kernel[r1];
            const float *src = g.bus + (n - OutputResampler::half + 1)*channels;
            if (channels == 2)
            {
                float l = 0, r = 0;
                for (int k = 0; k < OutputResampler::taps; ++k)
                {
                    float const c = k0[k] + t * (k1[k] - k0[k]);
                    l += c * src[2*k];
                    r += c * src[2*k + 1];
                }
                out[2*i] = l;
                out[2*i+1] = r;
            }
            else
            {
                float acc[maxSpeakers] = {};
                for (int k = 0; k < OutputResampler::taps; ++k)
                {
                    float const c = k0[k] + t * (k1[k] - k0[k]);
                    for (int ch = 0; ch < channels; ++ch) acc[ch] += c * src[k*channels + ch];
                }
                for (int ch = 0; ch < channels; ++ch) out[i*channels + ch] = acc[ch];
            }
            g.busTime += busStep;
        }
    }

    // AV-05: copy what the game set, then decode and render without the lock.
    static void beginMix()
    {
        Guard guard;
        GameMixer &g = *mixer;
        g.now = {g.scene, g.reverbTime, g.reverbPredelay, g.reverbDamping, g.masterDry, g.masterWet, g.roomTrim};
        GameVoice **link = &g.live;
        for (GameVoice *s = g.head; s; s = s->next)
        {
            if (!s->playing) continue;
            static_cast<GameVoiceSettings &>(s->live) = *s;
            s->live.playing = true;
            if (s->fresh) s->live.filterState[0] = s->live.filterState[1] = BiquadState();
            s->fresh = s->movedCursor = s->movedRun = s->movedRepeats = false;
            *link = s;
            link = &s->nextLive;
        }
        *link = nullptr;
        g.rendering = true;
    }
    static void endMix()
    {
        Guard guard;
        for (GameVoice *s = mixer->live; s; s = s->nextLive)
        {
            if (!s->movedCursor)
            {
                s->cursor = s->live.cursor;
                s->shown.store(s->cursor, std::memory_order_release);
            }
            if (!s->movedRepeats) s->remaining = s->live.remaining;
            if (!s->live.playing && !s->movedRun && !s->movedCursor)
            {
                s->pending = s->callback != nullptr;
                s->playing.store(false, std::memory_order_release);
            }
        }
        mixer->live = nullptr;
        mixer->rendering = false;
    }

    void tagBackpack(HSAMPLE sample, unsigned ticket)
    {
        Guard guard;
        if (sample && sample->source && !sample->spatial) sample->backpackTicket = ticket;
    }

    void mix(float *out, unsigned frames)
    {
        // This path also serves the suspended-device keeper, whose output
        // is discarded. Only the active WebAudio callback can post a cue.
        mixFrames(out, frames, false);
    }

    static void mixFrames(float *out, unsigned frames, bool device)
    {
        int const outputs = mixer ? mixer->outputs : 2;
        memset(out, 0, frames*outputs*sizeof(float));
        if (!mixer) return;
        GameMixer &g = *mixer;
        struct Turn
        {
            Mutex &m;
            Turn(Mutex &m) : m(m) { mutexLock(m); beginMix(); }
            ~Turn() { endMix(); mutexUnlock(m); }
        } turn(g.renderMutex);
        g.renderedCue = 0;
        int const physical = g.layout->physical;
        // Physical channels in chunks (movies are on the bus, AV-10), then routed to the device and clamped.
        constexpr unsigned chunk = 256;
        float buffer[chunk*maxSpeakers];
        for (unsigned done = 0; done < frames; done += chunk)
        {
            unsigned const count = frames - done < chunk ? frames - done : chunk;
            float *phys = g.direct ? out + done*outputs : buffer;
            resample(phys, count);
            float *o = out + done*outputs;
            if (!g.direct)
                for (unsigned i = 0; i < count; ++i)
                    for (int d = 0; d < outputs && d < maxOutputs; ++d)
                    {
                        float v = 0;
                        for (int s = 0; s < physical; ++s) v += g.route[d][s] * phys[i*physical + s];
                        o[i*outputs + d] = v;
                    }
            for (unsigned i = 0; i < count*outputs; ++i)
                o[i] = o[i] > 1 ? 1 : o[i] < -1 ? -1 : o[i];
            if (device && g.renderedCue)
                for (unsigned i = 0; i < count*outputs; ++i)
                    if (o[i] != 0 && std::isfinite(o[i]))
                    {
                        heardTicket.store(g.renderedCue, std::memory_order_release);
                        g.renderedCue = 0;
                        break;
                    }
        }
    }

    // AV-06/AV-07 (see GameMixer::keeper): render and discard the time the device owes while it is stalled.
    constexpr double keeperStallSeconds = 0.2;   // well above a 2.7 ms quantum or a GC pause; below one EOS-visible frame burst
    constexpr double keeperMaxSeconds = 1.0;     // per call; a longer game-thread stall drops the rest
    // Under the lock: the device was suspended, so movie sound may be late by the time not repaid (R2-AV-06).
    static void breakMovies()
    {
#if defined(__EMSCRIPTEN__) || defined(SWG_MOVIE_AUDIO_HOOKS)
        for (GameMovieStream *m = movies; m; m = m->next)
            if (!m->paused) m->broken = true;
#endif
    }
    static void keepAlive(Ticks now)
    {
        Ticks from;
        {
            Guard guard;
            if (!mixer || !mixer->keeper) return;
            Ticks const freq = ticksPerSecond();
            unsigned const renders = mixer->renders.load(std::memory_order_acquire);
            if (renders != mixer->rendersSeen)
            {
                mixer->rendersSeen = renders;
                mixer->keeperFrom = now;
                if (mixer->keeperRan) breakMovies();
                mixer->keeperRan = false;
                return;
            }
            if (now - mixer->keeperFrom < Ticks(keeperStallSeconds * freq)) return;
            Ticks const cap = Ticks(keeperMaxSeconds * freq);
            if (now - mixer->keeperFrom > cap) mixer->keeperFrom = now - cap;
            from = mixer->keeperFrom;
        }
        Ticks const freq = ticksPerSecond();
        unsigned long long frames = (unsigned long long)((now - from) * (long long)outputRate / freq);
        static float scratch[1024 * maxOutputs];
        while (frames)
        {
            unsigned const n = frames > 1024 ? 1024 : unsigned(frames);
            mix(scratch, n);   // takes the mixer lock per block; output discarded
            frames -= n;
        }
        Guard guard;
        if (mixer) { mixer->keeperRan = true; breakMovies(); }
        if (mixer && mixer->renders.load(std::memory_order_acquire) == mixer->rendersSeen)
            mixer->keeperFrom = from + Ticks((unsigned long long)((now - from) * (long long)outputRate / freq) * freq / outputRate);
    }

    void service()
    {
        keepAlive(ticksNow());
        freeRetired();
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

// The game thread is the only writer of a voice's settings and of the scene's, so it may compare and read them without
// the lock; only a changed value takes it. Without this every volume, pitch, position and muffling call of a frame
// waits for the running mixing step, changed or not.
namespace
{
    bool quickCalls = true;
    struct ReadGuard
    {
        ReadGuard() : locked(!quickCalls) { if (locked) GameAudio::lock(); }
        ~ReadGuard() { if (locked) GameAudio::unlock(); }
        bool const locked;
    };
}
void GameAudio::setQuickCalls(bool on) { quickCalls = on; }

// Native holds the Miles lock while it starts the queued sounds of a frame, so they begin in the same mixing step. Loading
// a sample here copies and indexes it, too long to keep the mixer waiting: the starts are collected instead and take
// effect together. Game thread only.
namespace { bool collectStarts = false; }
void GameAudio::beginStarts() { collectStarts = true; }
void GameAudio::endStarts()
{
    collectStarts = false;
    Guard guard;
    if (!mixer) return;
    for (GameVoice *s = mixer->head; s; s = s->next)
        if (s->armed) { s->armed = false; s->movedRun = true; s->playing = true; }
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

// A stream made ready away from the mixer's list, on any thread; the game thread attaches it. Takes data.
HSTREAM GameAudio::prepareStream(unsigned char *data, unsigned bytes)
{
    GameVoice *s = new GameVoice;
    GameSource *source = new GameSource;
    if (source->adopt(data, bytes)) { s->take(source); return s; }
    delete source;
    delete s;
    return nullptr;
}

bool GameAudio::attachStream(HDIGDRIVER driver, HSTREAM s)
{
    if (!s || !driver || driver != mixer) { delete s; return false; }
    Guard guard;
    s->next = driver->head;
    driver->head = s;
    return true;
}

void GameAudio::discardStream(HSTREAM s) { delete s; }

HSTREAM GameAudio::copyStream(HSTREAM s)
{
    if (!s || !s->source || !s->source->encoded) return nullptr;
    if (s->source->holders)
    {
        GameSource *source = new GameSource;
        if (!source->share(*s->source)) { delete source; return nullptr; }
        HSTREAM shared = new GameVoice;
        shared->take(source);
        return shared;
    }
    unsigned char *data = new unsigned char[s->source->bytes];
    memcpy(data, s->source->encoded, s->source->bytes);
    return prepareStream(data, s->source->bytes);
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
        s->playing = s->pending = false;
        s->movedRun = true;
        retire(s);
    }
    freeRetired();
}

int AIL_set_named_sample_file(HSAMPLE s, const char *, const void *data, unsigned bytes, int)
{
    if (!s) return 0;
    AIL_stop_sample(s);
    // Decode headers and index outside the lock, then swap the sound in; the old one goes once no mix() reads it.
    GameSource *source = new GameSource;
    if (!source->load(data, bytes)) { delete source; source = nullptr; }
    GameVoice *old = new GameVoice;
    {
        Guard guard;
        old->source = s->source;
        s->take(source);
        if (mixer) { retire(old); old = nullptr; }
    }
    delete old;
    freeRetired();
    return source != nullptr;
}

void AIL_start_sample(HSAMPLE s)
{
    Guard guard;
    if (!s || !s->source) return;
    s->cursor = 0;
    s->shown.store(0, std::memory_order_release);
    s->fresh = true;
    s->remaining = s->repeats;
    s->pending = false;
    s->movedCursor = s->movedRun = s->movedRepeats = true;
    if (collectStarts && !s->playing) s->armed = true;
    else s->playing = true;
}

void AIL_stop_sample(HSAMPLE s)
{
    Guard guard;
    if (!s) return;
    s->pending = s->armed = false;
    s->playing = false;
    s->movedRun = true;
}

int AIL_sample_status(HSAMPLE s)
{
    ReadGuard guard;
    return s && (s->playing || s->armed) ? SMP_PLAYING : SMP_DONE;
}

void AIL_register_EOS_callback(HSAMPLE s, GameEndCallback cb)
{
    Guard guard;
    if (s) s->callback = cb;
}

void AIL_set_sample_volume_levels(HSAMPLE s, float l, float r)
{
    if (quickCalls && s && s->left == l && s->right == r) return;
    Guard guard;
    if (s) { s->left = l; s->right = r; }
}

void AIL_sample_volume_levels(HSAMPLE s, float *l, float *r)
{
    ReadGuard guard;
    *l = s ? s->left : 0;
    *r = s ? s->right : 0;
}

int AIL_sample_playback_rate(HSAMPLE s)
{
    ReadGuard guard;
    return s ? s->rate : 0;
}

void AIL_set_sample_playback_rate(HSAMPLE s, int rate)
{
    if (quickCalls && s && s->rate == rate) return;
    Guard guard;
    if (s && rate > 0) s->rate = rate;
}

void AIL_set_sample_loop_count(HSAMPLE s, int count)
{
    Guard guard;
    if (s) { s->repeats = s->remaining = count; s->movedRepeats = true; }
}

void AIL_set_sample_loop_block(HSAMPLE s, int begin, int end)
{
    Guard guard;
    if (!s || begin < 0 || !s->source) return;
    ma_uint64 const length = s->source->length;
    unsigned const bytes = s->source->bytes;
    // Music table offsets are encoded bytes. Proportional for variable-rate files.
    ma_uint64 a = length * begin / bytes;
    ma_uint64 b = end <= 0 || unsigned(end) >= bytes ? length : length * end / bytes;
    if (a < b) { s->loopBegin = a; s->loopEnd = b; }
}

void AIL_set_stream_loop_block(HSTREAM s, int begin, int end)
{
    Guard guard;
    // AV-02, measured on Mss32.dll 7.2a: a stream whose loop end lies past the end of the file starts again from the
    // file's first frame, not from the loop start. All 18 looped tracks in music.iff are such files.
    if (s && s->source && end > 0 && unsigned(end) > s->source->bytes) begin = end = 0;
    AIL_set_sample_loop_block(s, begin, end);
}

void AIL_sample_ms_position(HSAMPLE s, int *total, int *current)
{
    ReadGuard guard;
    *total = *current = 0;
    if (!s || !s->source) return;
    GameSource const &f = *s->source;
    *total = int(f.length * 1000 / f.sampleRate);
    double const at = s->shown.load(std::memory_order_acquire);
    *current = at >= f.length ? *total : int(at * 1000 / f.sampleRate);
}

void AIL_set_sample_ms_position(HSAMPLE s, int ms)
{
    Guard guard;
    if (s && s->source && ms >= 0) s->moveTo(double(ms) * s->source->sampleRate / 1000);
}

int AIL_sample_position(HSAMPLE s)
{
    Guard guard;
    return s && s->source ? int(s->cursor * s->source->bytes / s->source->length) : 0;
}

void AIL_set_sample_position(HSAMPLE s, int offset)
{
    Guard guard;
    if (s && s->source && offset >= 0) s->moveTo(double(offset) * s->source->length / s->source->bytes);
}

void AIL_set_sample_3D_position(HSAMPLE s, float x, float y, float z)
{
    if (quickCalls && s && s->spatial && s->pos.x == x && s->pos.y == y && s->pos.z == z) return;
    Guard guard;
    if (s) { s->spatial = true; s->pos = {x,y,z}; }
}

void AIL_set_sample_obstruction(HSAMPLE s, float value)
{
    if (quickCalls && s && s->obstruction == value) return;
    Guard guard;
    if (s) s->obstruction = value;
}

void AIL_set_sample_occlusion(HSAMPLE s, float value)
{
    if (quickCalls && s && s->occlusion == value) return;
    Guard guard;
    if (s) s->occlusion = value;
}

void AIL_set_sample_reverb_levels(HSAMPLE s, float dry, float wet)
{
    if (quickCalls && s && s->dry == dry && s->wet == wet) return;
    Guard guard;
    if (s) { s->dry = dry; s->wet = wet; }
}

void AIL_sample_reverb_levels(HSAMPLE s, float *dry, float *wet)
{
    ReadGuard guard;
    *dry = s ? s->dry : 0;
    *wet = s ? s->wet : 0;
}

void AIL_set_sample_3D_distances(HSAMPLE s, float maxDistance, float minDistance, int autoWet)
{
    Guard guard;
    if (!s) return;
    s->maxDistance = maxDistance;
    s->minDistance = minDistance;
    s->autoWet = autoWet != 0;
}

void AIL_sample_3D_distances(HSAMPLE s, float *maxDistance, float *minDistance, int *autoWet)
{
    ReadGuard guard;
    if (maxDistance) *maxDistance = s ? s->maxDistance : 0;
    if (minDistance) *minDistance = s ? s->minDistance : 0;
    if (autoWet) *autoWet = s ? int(s->autoWet) : 0;
}

void AIL_set_sample_3D_velocity_vector(HSAMPLE s, float x, float y, float z)
{
    if (quickCalls && s && s->velocity.x == x && s->velocity.y == y && s->velocity.z == z) return;
    Guard guard;
    if (s) s->velocity = {x,y,z};
}

void AIL_set_sample_exclusion(HSAMPLE s, float value)
{
    Guard guard;
    if (s) s->exclusion = value;
}

void AIL_set_sample_low_pass_cut_off(HSAMPLE s, float value)
{
    Guard guard;
    if (s) s->lowPass = value;
}

float AIL_sample_obstruction(HSAMPLE s) { ReadGuard guard; return s ? s->obstruction : 0; }
float AIL_sample_occlusion(HSAMPLE s) { ReadGuard guard; return s ? s->occlusion : 0; }

void AIL_set_listener_3D_velocity_vector(HDIGDRIVER d, float x, float y, float z)
{
    Guard guard;
    if (d && d == mixer) d->scene.velocity = {x,y,z};
}

void AIL_set_3D_rolloff_factor(HDIGDRIVER d, float v) { Guard guard; if (d && d == mixer) d->scene.rolloff = v; }
float AIL_3D_rolloff_factor(HDIGDRIVER d) { Guard guard; return d && d == mixer ? d->scene.rolloff : 0; }
void AIL_set_3D_doppler_factor(HDIGDRIVER d, float v) { Guard guard; if (d && d == mixer) d->scene.doppler = v; }
float AIL_3D_doppler_factor(HDIGDRIVER d) { Guard guard; return d && d == mixer ? d->scene.doppler : 0; }
void AIL_set_3D_distance_factor(HDIGDRIVER d, float v) { Guard guard; if (d && d == mixer) d->scene.distance = v; }
float AIL_3D_distance_factor(HDIGDRIVER d) { Guard guard; return d && d == mixer ? d->scene.distance : 0; }

void AIL_speaker_configuration(HDIGDRIVER d, S32 *physical, S32 *logical, F32 *falloff, MSS_MC_SPEC *spec)
{
    Guard guard;
    bool const ok = d && d == mixer;
    if (physical) *physical = ok ? d->layout->physical : 0;
    if (logical) *logical = ok ? d->layout->logical : 0;
    if (falloff) *falloff = 3;   // Miles' default falloff power (measured)
    if (spec) *spec = ok ? MSS_MC_SPEC(d->layout->spec) : MSS_MC_INVALID;
}

void AIL_set_room_type(HDIGDRIVER d, int type)
{
    Guard guard;
    if (!d || d != mixer || type < 0 || type >= ENVIRONMENT_COUNT) return;
    Room const &r = rooms[type];
    d->room = type;
    d->reverbTime = r.time;
    d->reverbPredelay = r.predelay;
    d->reverbDamping = r.damping;
    d->masterDry = 1;
    d->masterWet = r.wet;
    d->roomTrim = powf(10.0f, r.trim / 20);
}

int AIL_room_type(HDIGDRIVER d) { Guard guard; return d && d == mixer ? d->room : -1; }

void AIL_set_digital_master_reverb(HDIGDRIVER d, float time, float predelay, float damping)
{
    Guard guard;
    if (!d || d != mixer) return;
    // Documented ranges: time 0..8 s (room presets go to 10), predelay 0..0.25 s, damping 0..1.
    d->reverbTime = time < 0 ? 0 : time;
    d->reverbPredelay = predelay < 0 ? 0 : predelay;
    d->reverbDamping = damping < 0 ? 0 : damping;
    d->roomTrim = 1;
}

void AIL_digital_master_reverb(HDIGDRIVER d, float *time, float *predelay, float *damping)
{
    Guard guard;
    bool const ok = d && d == mixer;
    if (time) *time = ok ? d->reverbTime : 0;
    if (predelay) *predelay = ok ? d->reverbPredelay : 0;
    if (damping) *damping = ok ? d->reverbDamping : 0;
}

void AIL_set_digital_master_reverb_levels(HDIGDRIVER d, float dry, float wet)
{
    Guard guard;
    if (d && d == mixer) { d->masterDry = dry; d->masterWet = wet; }
}

void AIL_digital_master_reverb_levels(HDIGDRIVER d, float *dry, float *wet)
{
    Guard guard;
    bool const ok = d && d == mixer;
    if (dry) *dry = ok ? d->masterDry : 0;
    if (wet) *wet = ok ? d->masterWet : 0;
}

#if defined(__EMSCRIPTEN__) || defined(SWG_MOVIE_AUDIO_HOOKS)
// Streams live in their own list and outlive GameAudio::shutdown(); they are silent while
// no mixer is running. open() works with audio disabled so the movie player needs no
// special case; writes then fill the queue and drop once it is full.
void *swg_movie_audio_open(int rate, int channels)
{
    if (rate <= 0 || (channels != 1 && channels != 2)) return nullptr;
    GameMovieStream *m = new GameMovieStream;
    m->channels = channels;
    m->step = double(rate) / mixRate;   // rendered on the 22050 Hz bus (AV-10)
    Guard guard;
    m->next = movies;
    movies = m;
    return m;
}

int swg_movie_audio_write(void *stream, const short *pcm, int count)
{
    GameMovieStream *m = static_cast<GameMovieStream *>(stream);
    if (!m || !pcm || count <= 0 || count > GameMovieStream::maxWrite || count % m->channels)
        return 0;
    Guard guard;
    if (m->queued + count > GameMovieStream::capacity)
        return 0;
    int at = (m->readAt + m->queued) % GameMovieStream::capacity;
    int const first = count < GameMovieStream::capacity - at ? count : GameMovieStream::capacity - at;
    memcpy(m->ring + at, pcm, first*sizeof(short));
    if (count > first)
        memcpy(m->ring, pcm + first, (count - first)*sizeof(short));
    m->queued += count;
    return 1;
}

void swg_movie_audio_pause(void *stream, int paused)
{
    Guard guard;
    if (stream) static_cast<GameMovieStream *>(stream)->paused = paused != 0;
}

void swg_movie_audio_reset(void *stream)
{
    Guard guard;
    if (!stream) return;
    GameMovieStream *m = static_cast<GameMovieStream *>(stream);
    m->readAt = m->queued = 0;
    m->phase = 0;
}

// R2-AV-02: frame is the soundtrack frame the picture's clock is at, counted from the first frame written. Sound behind
// it is dropped: all of it when the sound already broke off, otherwise only past 0.1 s (ordinary start and callback
// jitter stays untouched). Early sound is left alone.
void swg_movie_audio_sync(void *stream, long long frame)
{
    Guard guard;
    if (!stream) return;
    // Not while the device may be suspended: the keeper is about to render the time owed, movies included. Once the
    // device renders again the stream is marked broken and catches up here.
    if (mixer && mixer->keeper && mixer->renders.load(std::memory_order_acquire) == mixer->rendersSeen) return;
    GameMovieStream &m = *static_cast<GameMovieStream *>(stream);
    long long const late = frame - m.played;
    if (late <= 0) { m.broken = false; return; }
    if (!m.broken && late <= (long long)(0.1 * m.step * mixRate)) return;
    int const have = m.queued / m.channels;
    m.drop(late < have ? int(late) : have);
    m.broken = late > have;   // not caught up yet: the next writes are late too
}

void swg_movie_audio_close(void *stream)
{
    if (!stream) return;
    {
        Guard guard;
        for (GameMovieStream **p = &movies; *p; p = &(*p)->next)
            if (*p == stream) { *p = static_cast<GameMovieStream *>(stream)->next; break; }
    }
    delete static_cast<GameMovieStream *>(stream);
}
#endif
