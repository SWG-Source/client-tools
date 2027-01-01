// AV-23 + AV-12 (wasm64 + host x64): the device-open fallback and the movie gate, executed from the
// tree's real Audio.cpp / BinkVideo.cpp text (extract.py) against recording stubs.
//   AV-23: native Audio::install retries MSS_MC_STEREO when the configured provider fails to open, records
//          soundProvider "2 Speakers", and only then disables audio. The wasm block must do the same, except that
//          a missing device must not change the saved options: a browser can refuse sound once and allow it later.
//   R2-AV-03 (AV-12): native x64 builds PipeBinkVideo.cpp (CLIENT_MILES_DEV_FACADE), whose install refuses to run
//          without a Miles driver, so with audio off or failed no movie plays. The browser must do the same.
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>
static int checks = 0, failures = 0;
static void check(bool ok, const char *what) { ++checks; failures += ok ? 0 : 1; printf("%s %s\n", ok ? "ok  " : "FAIL", what); }
// ---- stubs for the install block
struct GameMixer { int spec; };
typedef GameMixer *HDIGDRIVER;
enum { MSS_MC_STEREO = 2, MSS_MC_51_DISCRETE = 0x60 };
typedef int MSS_MC_SPEC; typedef int S32; typedef float F32;
static std::vector<int> starts; static std::vector<bool> opens; static GameMixer device;
static std::vector<std::string> warnings; static bool removed = false;
namespace GameAudio
{
    HDIGDRIVER start(bool, int spec) { size_t const n = starts.size(); starts.push_back(spec); bool ok = n < opens.size() && opens[n]; device.spec = spec; return ok ? &device : nullptr; }
    int channels() { return 2; }
}
static char warnBuf[512];
static void warnf(const char *fmt, ...) __attribute__((format(printf, 1, 2)));
#include <cstdarg>
static void warnf(const char *fmt, ...) { va_list ap; va_start(ap, fmt); vsnprintf(warnBuf, sizeof warnBuf, fmt, ap); va_end(ap); warnings.push_back(warnBuf); }
#define WARNING(c, args) do { if (c) warnf args; } while (0)
#define REPORT_LOG(c, args) do { } while (0)
static std::string s_soundProvider; static int s_maxDigitalMixerChannels; static HDIGDRIVER s_digitalDevice2d;
static MSS_MC_SPEC s_speakers; static float s_rollOffFactor = 1;
static std::string const &getCurrent3dProvider() { return s_soundProvider; }
static int getProviderSpec(std::string const &p) { return p == "2 Speakers" ? MSS_MC_STEREO : MSS_MC_51_DISCRETE; }
static std::string getSpeakerSpec() { return s_soundProvider; }
static void remove() { removed = true; }
static bool s_audioEnabled = true, s_deviceMissing = false;
#include "enabled.inc"
static void AIL_speaker_configuration(HDIGDRIVER d, S32 *, S32 *, F32 *, MSS_MC_SPEC *spec) { if (spec) *spec = d ? d->spec : 0; }
static void AIL_set_3D_rolloff_factor(HDIGDRIVER, float) {}
static struct { void *m_object; void alter() {} } s_listener;
struct ConfigFile { static const char *getKeyString(const char *, const char *, const char *d) { return d; } static bool getKeyBool(const char *, const char *, bool d) { return d; } };
namespace AudioNextGenFallback
{
    struct Result { bool requested; const char *log; };
    template <class S, class B> Result initialize(S, B) { return {false, ""}; }
}
#include "install.inc"
#define SWG_MINIAUDIO 1
#include "driver.inc"
// ---- stubs for BinkVideo install (wasm builds it with SWG_FFMPEG)
#define SWG_FFMPEG 1
#define UNREF(x) (void)(x)
static bool s_installed = false;
struct Graphics { static void addDeviceLostCallback(void (*)()) {} static void addDeviceRestoredCallback(void (*)()) {} };
static void _onDeviceLost() {} static void _onDeviceRestored() {}
#include "bink.inc"
#include <fstream>
#include <sstream>
int main(int argc, char **argv)
{
    std::string nativeText;
    if (argc > 1) { std::ifstream f(argv[1]); std::stringstream s; s << f.rdbuf(); nativeText = s.str(); }
    check(!nativeText.empty(), "native fallback warning text parsed from the reference source");
    // 1. configured provider (5.1) fails, stereo opens: audio stays enabled on 2 Speakers.
    s_soundProvider = "5.1 Speakers"; starts.clear(); opens = {false, true}; warnings.clear(); removed = false; s_audioEnabled = true;
    bool ok = installBlock();
    check(ok && isEnabled() && !removed, "5.1 open fails, stereo retry opens: install succeeds, audio enabled");
    check(starts.size() == 2 && starts[0] == MSS_MC_51_DISCRETE && starts[1] == MSS_MC_STEREO, "second open asks for MSS_MC_STEREO");
    check(s_soundProvider == "2 Speakers", "soundProvider recorded as \"2 Speakers\" (as native)");
    check(!warnings.empty() && !nativeText.empty() && warnings[0].compare(0, nativeText.size(), nativeText) == 0, "first warning is native's retry line");
    check(getMilesDigitalDriver_() == &device && binkInstall(getMilesDigitalDriver_()), "movies install with the open audio driver");
    s_installed = false;
    // 2. both fail: audio disabled and no movies, as native.
    s_soundProvider = "5.1 Speakers"; starts.clear(); opens = {false, false}; warnings.clear(); removed = false; s_audioEnabled = true;
    ok = installBlock();
    check(!ok && removed && !isEnabled() && starts.size() == 2, "both opens fail: remove(), sound counts as off, install false");
    check(s_audioEnabled && s_soundProvider == "5.1 Speakers", "both opens fail: the saved options keep sound on and 5.1");
    setEnabled(isEnabled());
    check(s_audioEnabled, "the options page writing its state back does not save sound as off");
    s_digitalDevice2d = nullptr;
    check(!binkInstall(getMilesDigitalDriver_()) && !s_installed, "no movies without an audio driver (native PipeBinkVideo.cpp)");
    s_installed = false;
    // 3. configured provider opens: one open, provider unchanged.
    s_soundProvider = "5.1 Speakers"; starts.clear(); opens = {true}; warnings.clear(); removed = false; s_audioEnabled = true;
    ok = installBlock();
    check(ok && starts.size() == 1 && s_soundProvider == "5.1 Speakers" && warnings.empty(), "configured provider opens first time: no retry");
    check(isEnabled(), "sound is back on when a device opens again");
    setEnabled(false);
    check(!isEnabled() && !s_audioEnabled, "the player can still turn sound off");
    printf("audio_device_fallback_test: %d checks, %d failures\n", checks, failures);
    return failures ? 1 : 0;
}
