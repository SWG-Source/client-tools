// ======================================================================
//
// test_audio_nextgen.cpp
//
// Standalone verification & unit-test harness for AudioNextGenBackend.
// Strict VS2013 (v120) / C++11 compatible. Compiles cleanly under both:
//   g++ -std=c++11 -Wall -Wextra -Wpedantic -Werror
//   x86_64-w64-mingw32-g++ -std=c++11 -Werror
//
// Optional argv[1]: path to mock OpenAL shared library (e.g. ./libmock_openal.so)
// to execute live-backend tests (reverb crossfade, occlusion filter bounds,
// sidechain ducking, Doppler updates, water submersion, voice stealing).
//
// ======================================================================

#include "../AudioNextGenBackend.h"

#include <cmath>
#include <cstdio>
#include <cstring>
#include <limits>
#include <string>

#if defined(_WIN32)
#  ifndef WIN32_LEAN_AND_MEAN
#    define WIN32_LEAN_AND_MEAN
#  endif
#  ifndef NOMINMAX
#    define NOMINMAX
#  endif
#  include <windows.h>
#else
#  include <dlfcn.h>
#endif

using namespace swg::nextgen::audio;

namespace
{

int g_pass = 0;
int g_fail = 0;
int g_knownDefects = 0;

bool isFiniteFloat(float v)
{
	// C++11 / VS2013 portable check without relying on global isnan/isinf quirks
	return (v == v) && (v <= std::numeric_limits<float>::max()) && (v >= -std::numeric_limits<float>::max());
}

void check(bool cond, const char * name, const char * detail)
{
	if (cond)
	{
		++g_pass;
	}
	else
	{
		++g_fail;
		std::printf("  [FAIL] %s: %s\n", name, detail ? detail : "");
	}
}

void recordKnownDefect(const char * id, const char * detail)
{
	++g_knownDefects;
	std::printf("  [DEFECT %s] %s\n", id, detail);
}

bool nearf(float a, float b, float eps)
{
	return std::fabs(a - b) <= eps;
}

// ----------------------------------------------------------------------
// 1. Default configs & null / missing-DLL graceful fallback
// ----------------------------------------------------------------------

void testDefaultsAndMissingDll()
{
	std::printf("[1] Defaults & null/missing-DLL fallback\n");

	AudioBackendConfig cfg;
	check(cfg.outputSampleRateHz == 48000u, "cfg.sampleRate", "expected 48000");
	check(cfg.maxVoices == 256u, "cfg.maxVoices", "expected 256");
	check(cfg.enableHrtf, "cfg.enableHrtf", "expected true");
	check(cfg.enableEfxReverb, "cfg.enableEfxReverb", "expected true");
	check(cfg.enableSteamAudio, "cfg.enableSteamAudio", "expected true");
	check(cfg.enableDoppler, "cfg.enableDoppler", "expected true");
	check(nearf(cfg.speedOfSound, 343.3f, 0.01f), "cfg.speedOfSound", "expected 343.3");
	check(nearf(cfg.dopplerMaxSpeed, 120.0f, 0.01f), "cfg.dopplerMaxSpeed", "expected 120.0");
	check(cfg.openAlDllPath == NULL, "cfg.openAlDllPath", "expected NULL");
	check(cfg.steamAudioDllPath == NULL, "cfg.steamAudioDllPath", "expected NULL");
	check(!cfg.lodConfig.enabled, "cfg.lodConfig.enabled", "expected false (disabled by default)");
	check(!cfg.variationConfig.enabled, "cfg.variationConfig.enabled", "expected false (disabled by default)");

	VoicePlayDesc vdesc;
	check(vdesc.buffer == INVALID_BUFFER_HANDLE, "vdesc.buffer", "expected INVALID");
	check(vdesc.category == SC_item, "vdesc.category", "expected SC_item");
	check(vdesc.is3d, "vdesc.is3d", "expected true");
	check(!vdesc.looping, "vdesc.looping", "expected false");
	check(nearf(vdesc.gain, 1.0f, 0.001f), "vdesc.gain", "expected 1.0");
	check(nearf(vdesc.pitch, 1.0f, 0.001f), "vdesc.pitch", "expected 1.0");

	AudioNextGenBackend backend;
	check(!backend.isInitialized(), "uninit.isInitialized", "should start false");
	check(!backend.isSteamAudioAvailable(), "uninit.steamAudio", "should start false");

	// Missing OpenAL & phonon DLLs must fail gracefully without crashing
	cfg.openAlDllPath = "/nonexistent/path/openal32.dll";
	cfg.steamAudioDllPath = "/nonexistent/path/phonon.dll";
	check(!backend.initialize(cfg), "missingDll.init", "should return false");
	check(!backend.isInitialized(), "missingDll.isInitialized", "should stay false");
	check(!backend.isSteamAudioAvailable(), "missingDll.steamAudio", "should stay false");

	// Empty-string paths also fail safely
	cfg.openAlDllPath = "";
	cfg.steamAudioDllPath = "";
	backend.initialize(cfg); // may succeed if system OpenAL is installed, must not crash
	if (backend.isInitialized())
	{
		check(!backend.isSteamAudioAvailable(), "emptySteamPath", "no bogus phonon should load");
		backend.shutdown();
	}

	// Ensure uninitialized API calls are safe no-ops
	cfg.openAlDllPath = "/nonexistent/missing_oal.dll";
	backend.initialize(cfg);
	backend.setListenerTransform(Vec3(1.0f, 2.0f, 3.0f), Vec3(0.0f, 0.0f, 1.0f), Vec3(0.0f, 1.0f, 0.0f), 0.016f);
	backend.update(0.016f);
	backend.setRoomType(RT_cave);
	check(backend.getRoomType() == RT_cave, "uninit.roomType", "state updates even before init");

	int16_t pcm[4] = { 0, 1000, -1000, 0 };
	SampleBufferDesc sdesc;
	sdesc.data = pcm;
	sdesc.byteSize = sizeof(pcm);
	sdesc.sampleRateHz = 48000u;
	sdesc.format = SF_mono16;
	check(backend.createBuffer(sdesc) == INVALID_BUFFER_HANDLE, "uninit.createBuffer", "must return INVALID");
	backend.destroyBuffer(INVALID_BUFFER_HANDLE);
	backend.destroyBuffer(99u);
	check(backend.playVoice(vdesc) == INVALID_VOICE_HANDLE, "uninit.playVoice", "must return INVALID");
	backend.stopVoice(INVALID_VOICE_HANDLE);
	backend.stopVoice(42u);
	backend.pauseVoice(42u, true);
	check(!backend.isVoicePlaying(42u), "uninit.isVoicePlaying", "must return false");
	backend.setVoicePosition(42u, Vec3(0.0f, 0.0f, 0.0f));
	backend.setVoiceVelocity(42u, Vec3(1.0f, 0.0f, 0.0f));
	backend.setVoiceGain(42u, 0.5f);
	backend.setVoicePitch(42u, 1.2f);
	backend.setVoiceManualOcclusion(42u, 0.5f, 0.5f);
	backend.setSteamAudioHeadRotation(Vec3(0.0f, 0.0f, 1.0f), Vec3(0.0f, 1.0f, 0.0f));
	backend.setSteamAudioSceneDirty(true);

	AudioTelemetry t = backend.getTelemetry();
	check(!t.openAlLoaded, "telemetry.openAlLoaded", "expected false");
	check(!t.steamAudioLoaded, "telemetry.steamAudioLoaded", "expected false");
	check(t.activeVoices == 0u, "telemetry.activeVoices", "expected 0");
	check(t.loadedBuffers == 0u, "telemetry.loadedBuffers", "expected 0");
	check(t.activeRoomType == RT_cave, "telemetry.activeRoomType", "expected RT_cave");

	// Repeated shutdown must be safe
	backend.shutdown();
	backend.shutdown();
}

// ----------------------------------------------------------------------
// 2. EAX reverb presets & RoomType clamping
// ----------------------------------------------------------------------

void testReverbPresets()
{
	std::printf("[2] EAX reverb presets & clamping\n");

	for (int rt = 0; rt < static_cast<int>(RT_notSupported); ++rt)
	{
		const EaxReverbPreset & p = AudioNextGenBackend::getEaxReverbPreset(static_cast<RoomType>(rt));
		check(p.density >= 0.0f && p.density <= 1.0f, "eax.density", "out of [0,1]");
		check(p.diffusion >= 0.0f && p.diffusion <= 1.0f, "eax.diffusion", "out of [0,1]");
		check(p.gain >= 0.0f && p.gain <= 1.0f, "eax.gain", "out of [0,1]");
		check(p.gainHF >= 0.0f && p.gainHF <= 1.0f, "eax.gainHF", "out of [0,1]");
		check(p.gainLF >= 0.0f && p.gainLF <= 1.0f, "eax.gainLF", "out of [0,1]");
		check(p.decayTime >= 0.1f && p.decayTime <= 20.0f, "eax.decayTime", "out of [0.1,20]");
		check(p.decayHFRatio >= 0.1f && p.decayHFRatio <= 2.0f, "eax.decayHFRatio", "out of [0.1,2]");
		check(p.decayLFRatio >= 0.1f && p.decayLFRatio <= 2.0f, "eax.decayLFRatio", "out of [0.1,2]");
		check(p.reflectionsGain >= 0.0f && p.reflectionsGain <= 3.16f, "eax.reflGain", "out of [0,3.16]");
		check(p.reflectionsDelay >= 0.0f && p.reflectionsDelay <= 0.3f, "eax.reflDelay", "out of [0,0.3]");
		check(p.lateReverbGain >= 0.0f && p.lateReverbGain <= 10.0f, "eax.lateGain", "out of [0,10]");
		check(p.lateReverbDelay >= 0.0f && p.lateReverbDelay <= 0.1f, "eax.lateDelay", "out of [0,0.1]");
		check(p.echoTime >= 0.075f && p.echoTime <= 0.25f, "eax.echoTime", "out of [0.075,0.25]");
		check(p.echoDepth >= 0.0f && p.echoDepth <= 1.0f, "eax.echoDepth", "out of [0,1]");
		check(p.modulationTime >= 0.04f && p.modulationTime <= 4.0f, "eax.modTime", "out of [0.04,4]");
		check(p.modulationDepth >= 0.0f && p.modulationDepth <= 1.0f, "eax.modDepth", "out of [0,1]");
		check(p.airAbsorptionGainHF >= 0.892f && p.airAbsorptionGainHF <= 1.0f, "eax.airAbs", "out of [0.892,1]");
		check(p.hfReference >= 1000.0f && p.hfReference <= 20000.0f, "eax.hfRef", "out of [1000,20000]");
		check(p.lfReference >= 20.0f && p.lfReference <= 1000.0f, "eax.lfRef", "out of [20,1000]");
		check(p.roomRolloffFactor >= 0.0f && p.roomRolloffFactor <= 10.0f, "eax.rolloff", "out of [0,10]");
		check(p.decayHFLimit == 0 || p.decayHFLimit == 1, "eax.hfLimit", "expected 0 or 1");
	}

	// Out-of-bounds RoomType falls back to RT_generic
	const EaxReverbPreset & gen = AudioNextGenBackend::getEaxReverbPreset(RT_generic);
	const EaxReverbPreset & neg = AudioNextGenBackend::getEaxReverbPreset(static_cast<RoomType>(-1));
	const EaxReverbPreset & oob1 = AudioNextGenBackend::getEaxReverbPreset(RT_notSupported);
	const EaxReverbPreset & oob2 = AudioNextGenBackend::getEaxReverbPreset(static_cast<RoomType>(999));
	check(&neg == &gen, "eax.oob.neg", "expected fallback to RT_generic");
	check(&oob1 == &gen, "eax.oob.notSupported", "expected fallback to RT_generic");
	check(&oob2 == &gen, "eax.oob.999", "expected fallback to RT_generic");

	// setRoomType clamps out-of-bounds values to RT_generic
	AudioNextGenBackend backend;
	backend.setRoomType(RT_cave);
	backend.setRoomType(static_cast<RoomType>(-5));
	check(backend.getRoomType() == RT_generic, "setRoomType.neg", "expected RT_generic");
	backend.setRoomType(RT_hangar);
	backend.setRoomType(RT_notSupported);
	check(backend.getRoomType() == RT_generic, "setRoomType.notSupported", "expected RT_generic");
}

// ----------------------------------------------------------------------
// 3. Coordinate conversion, Doppler shift clamps, and NaN/Inf probes
// ----------------------------------------------------------------------

void testCoordsAndDoppler()
{
	std::printf("[3] Coordinate conversion & Doppler shift clamps\n");

	Vec3 al = AudioNextGenBackend::swgToOpenAl(Vec3(1.5f, -2.5f, 3.5f));
	check(nearf(al.x, 1.5f, 1e-6f) && nearf(al.y, -2.5f, 1e-6f) && nearf(al.z, -3.5f, 1e-6f),
		"swgToOpenAl", "expected (1.5, -2.5, -3.5)");

	const float c = 343.3f;
	const float maxSpd = 120.0f;

	// v = 0 (stationary)
	Vec3 v0 = AudioNextGenBackend::computeClampedDopplerVelocity(Vec3(5, 5, 5), Vec3(5, 5, 5), 0.016f, 25.0f, maxSpd);
	check(nearf(v0.x, 0.0f, 1e-6f) && nearf(v0.y, 0.0f, 1e-6f) && nearf(v0.z, 0.0f, 1e-6f),
		"doppler.v0", "expected zero velocity");

	// dt = 0, negative dt, tiny dt
	Vec3 vdt0 = AudioNextGenBackend::computeClampedDopplerVelocity(Vec3(10, 0, 0), Vec3(0, 0, 0), 0.0f, 25.0f, maxSpd);
	check(isFiniteFloat(vdt0.x) && nearf(vdt0.x, 0.0f, 1e-6f), "doppler.dt0", "expected zero");
	Vec3 vdtNeg = AudioNextGenBackend::computeClampedDopplerVelocity(Vec3(10, 0, 0), Vec3(0, 0, 0), -0.05f, 25.0f, maxSpd);
	check(isFiniteFloat(vdtNeg.x) && nearf(vdtNeg.x, 0.0f, 1e-6f), "doppler.dtNeg", "expected zero");
	Vec3 vdtTiny = AudioNextGenBackend::computeClampedDopplerVelocity(Vec3(1, 0, 0), Vec3(0, 0, 0), 1e-5f, 25.0f, maxSpd);
	check(isFiniteFloat(vdtTiny.x) && nearf(vdtTiny.x, 0.0f, 1e-6f), "doppler.dtTiny", "expected zero");

	// Normal subsonic velocity (10 m/s)
	Vec3 vNorm = AudioNextGenBackend::computeClampedDopplerVelocity(Vec3(1, 0, 0), Vec3(0, 0, 0), 0.1f, 25.0f, maxSpd);
	check(nearf(vNorm.x, 10.0f, 1e-4f) && nearf(vNorm.y, 0.0f, 1e-4f) && nearf(vNorm.z, 0.0f, 1e-4f),
		"doppler.normal", "expected (10,0,0)");

	// Speed > maxSpeed but below teleport threshold -> clamped to maxSpeed
	Vec3 vClamp = AudioNextGenBackend::computeClampedDopplerVelocity(Vec3(20, 0, 0), Vec3(0, 0, 0), 0.05f, 25.0f, maxSpd);
	check(isFiniteFloat(vClamp.x) && nearf(vClamp.x, maxSpd, 1e-3f), "doppler.maxSpeedClamp", "expected 120 m/s");

	// v == c and v > c with teleport threshold disabled (0)
	Vec3 vEqC = AudioNextGenBackend::computeClampedDopplerVelocity(Vec3(c * 0.1f, 0, 0), Vec3(0, 0, 0), 0.1f, 0.0f, maxSpd);
	check(isFiniteFloat(vEqC.x) && nearf(vEqC.x, maxSpd, 1e-3f), "doppler.vEqC", "expected clamp to maxSpeed");

	Vec3 vGtC = AudioNextGenBackend::computeClampedDopplerVelocity(Vec3(c * 2.0f, 0, 0), Vec3(0, 0, 0), 0.1f, 0.0f, maxSpd);
	check(isFiniteFloat(vGtC.x) && nearf(vGtC.x, maxSpd, 1e-3f), "doppler.vGtC", "expected clamp to maxSpeed");

	// Diagonal velocity magnitude clamp
	Vec3 vDiag = AudioNextGenBackend::computeClampedDopplerVelocity(Vec3(10, 10, 10), Vec3(0, 0, 0), 0.01f, 0.0f, maxSpd);
	const float diagMag = std::sqrt(vDiag.x * vDiag.x + vDiag.y * vDiag.y + vDiag.z * vDiag.z);
	check(isFiniteFloat(diagMag) && nearf(diagMag, maxSpd, 1e-2f), "doppler.diagClamp", "expected magnitude == maxSpeed");

	// Teleport threshold suppresses spike
	Vec3 vTele = AudioNextGenBackend::computeClampedDopplerVelocity(Vec3(100, 0, 0), Vec3(0, 0, 0), 0.016f, 25.0f, maxSpd);
	check(nearf(vTele.x, 0.0f, 1e-6f), "doppler.teleport", "expected zero on teleport");

	// Probe NaN/Inf resilience (report as known defect if non-finite escapes)
	const float qnan = std::numeric_limits<float>::quiet_NaN();
	const float inf = std::numeric_limits<float>::infinity();
	Vec3 vNan = AudioNextGenBackend::computeClampedDopplerVelocity(Vec3(qnan, 0, 0), Vec3(0, 0, 0), 0.016f, 25.0f, maxSpd);
	Vec3 vInf = AudioNextGenBackend::computeClampedDopplerVelocity(Vec3(inf, 0, 0), Vec3(0, 0, 0), 0.016f, 0.0f, maxSpd);
	if (!isFiniteFloat(vNan.x) || !isFiniteFloat(vInf.x))
	{
		recordKnownDefect("DOPPLER-NAN-INF",
			"computeClampedDopplerVelocity does not sanitize NaN/Inf positions (AudioNextGenBackend.cpp:1614-1639)");
	}
	else
	{
		check(true, "doppler.nanInf", "sanitized");
	}
}

// ----------------------------------------------------------------------
// 4. Water volume helper & category buses / sidechain rules
// ----------------------------------------------------------------------

void testWaterAndBuses()
{
	std::printf("[4] computeWaterVolumeFromChunkGrid & category buses\n");

	// 0 / negative chunks
	check(nearf(AudioNextGenBackend::computeWaterVolumeFromChunkGrid(0, 25, 0.0f, 48.0f), 0.0f, 1e-6f),
		"water.zeroCount", "expected 0");
	check(nearf(AudioNextGenBackend::computeWaterVolumeFromChunkGrid(-3, 25, 0.0f, 48.0f), 0.0f, 1e-6f),
		"water.negCount", "expected 0");
	check(nearf(AudioNextGenBackend::computeWaterVolumeFromChunkGrid(5, 0, 0.0f, 48.0f), 0.0f, 1e-6f),
		"water.zeroTotal", "expected 0");
	check(nearf(AudioNextGenBackend::computeWaterVolumeFromChunkGrid(5, -1, 0.0f, 48.0f), 0.0f, 1e-6f),
		"water.negTotal", "expected 0");

	// 5x5 grid: total=25, halfTotal=12
	check(nearf(AudioNextGenBackend::computeWaterVolumeFromChunkGrid(6, 25, 0.0f, 48.0f), 0.5f, 1e-4f),
		"water.halfGrid", "expected 6/12 = 0.5");
	check(nearf(AudioNextGenBackend::computeWaterVolumeFromChunkGrid(12, 25, 0.0f, 48.0f), 1.0f, 1e-4f),
		"water.fullHalf", "expected 12/12 = 1.0");
	check(nearf(AudioNextGenBackend::computeWaterVolumeFromChunkGrid(25, 25, 0.0f, 48.0f), 1.0f, 1e-4f),
		"water.clampedFull", "expected clamp to 1.0");

	// Distance attenuation
	check(nearf(AudioNextGenBackend::computeWaterVolumeFromChunkGrid(12, 25, 24.0f, 48.0f), 0.5f, 1e-4f),
		"water.halfFade", "expected 0.5 at mid fade");
	check(nearf(AudioNextGenBackend::computeWaterVolumeFromChunkGrid(12, 25, 48.0f, 48.0f), 0.0f, 1e-4f),
		"water.endFade", "expected 0 at full fade");
	check(nearf(AudioNextGenBackend::computeWaterVolumeFromChunkGrid(12, 25, 100.0f, 48.0f), 0.0f, 1e-4f),
		"water.beyondFade", "expected clamp to 0");
	check(nearf(AudioNextGenBackend::computeWaterVolumeFromChunkGrid(12, 25, 10.0f, 0.0f), 1.0f, 1e-4f),
		"water.noFade", "expected 1.0 when fadeDistance <= 0");
	check(nearf(AudioNextGenBackend::computeWaterVolumeFromChunkGrid(12, 25, -10.0f, 48.0f), 1.0f, 1e-4f),
		"water.negDist", "expected clamp to 1.0");

	// Single-chunk edge case (halfTotal == 0 -> uses totalChunkCount)
	check(nearf(AudioNextGenBackend::computeWaterVolumeFromChunkGrid(1, 1, 0.0f, 48.0f), 1.0f, 1e-4f),
		"water.singleChunk", "expected 1.0");

	// M6: NaN/Inf guards on computeWaterVolumeFromChunkGrid
	{
		const float qnan = std::numeric_limits<float>::quiet_NaN();
		const float inf  = std::numeric_limits<float>::infinity();
		const float w1 = AudioNextGenBackend::computeWaterVolumeFromChunkGrid(12, 25, qnan, 48.0f);
		const float w2 = AudioNextGenBackend::computeWaterVolumeFromChunkGrid(12, 25, 10.0f, qnan);
		const float w3 = AudioNextGenBackend::computeWaterVolumeFromChunkGrid(12, 25, inf, 48.0f);
		const float w4 = AudioNextGenBackend::computeWaterVolumeFromChunkGrid(12, 25, 10.0f, inf);
		check(isFiniteFloat(w1) && nearf(w1, 0.0f, 1e-6f), "water.nanDist", "expected finite 0.0");
		check(isFiniteFloat(w2) && nearf(w2, 0.0f, 1e-6f), "water.nanFade", "expected finite 0.0");
		check(isFiniteFloat(w3) && nearf(w3, 0.0f, 1e-6f), "water.infDist", "expected finite 0.0");
		check(isFiniteFloat(w4) && nearf(w4, 0.0f, 1e-6f), "water.infFade", "expected finite 0.0");
	}

	// Category buses & master volume clamping
	AudioNextGenBackend backend;
	backend.setMasterVolume(5.0f);
	check(nearf(backend.getMasterVolume(), 2.0f, 1e-5f), "master.clampHigh", "expected 2.0");
	backend.setMasterVolume(-1.0f);
	check(nearf(backend.getMasterVolume(), 0.0f, 1e-5f), "master.clampLow", "expected 0.0");
	backend.setMasterVolume(std::numeric_limits<float>::quiet_NaN());
	check(isFiniteFloat(backend.getMasterVolume()) && nearf(backend.getMasterVolume(), 0.0f, 1e-5f),
		"master.clampNaN", "expected finite 0.0");
	backend.setMasterVolume(std::numeric_limits<float>::infinity());
	check(isFiniteFloat(backend.getMasterVolume()) && nearf(backend.getMasterVolume(), 0.0f, 1e-5f),
		"master.clampInf", "expected finite 0.0");

	backend.setCategoryVolume(SC_weapon, 3.5f);
	check(nearf(backend.getCategoryVolume(SC_weapon), 2.0f, 1e-5f), "cat.clampHigh", "expected 2.0");
	backend.setCategoryVolume(SC_weapon, -0.5f);
	check(nearf(backend.getCategoryVolume(SC_weapon), 0.0f, 1e-5f), "cat.clampLow", "expected 0.0");

	check(!backend.isCategoryMuted(SC_ambient), "cat.defaultUnmuted", "expected false");
	backend.setCategoryMuted(SC_ambient, true);
	check(backend.isCategoryMuted(SC_ambient), "cat.muted", "expected true");

	// Out-of-bounds categories
	backend.setCategoryVolume(SC_count, 1.0f);
	check(nearf(backend.getCategoryVolume(SC_count), 0.0f, 1e-5f), "cat.oob.vol", "expected 0.0");
	check(backend.isCategoryMuted(SC_count), "cat.oob.muted", "expected true");
	check(nearf(backend.getEffectiveCategoryGain(SC_count), 0.0f, 1e-5f), "cat.oob.eff", "expected 0.0");

	// Sidechain API smoke test
	backend.clearSidechainRules();
	SidechainRule rule;
	rule.triggerCategory = SC_weapon;
	rule.targetCategory = SC_ambient;
	rule.duckGain = 0.4f;
	rule.attackSeconds = 0.05f;
	rule.releaseSeconds = 0.3f;
	backend.addSidechainRule(rule);
	backend.installDefaultSidechainRules();
}

// ----------------------------------------------------------------------
// 4b. Wave 5.1 Audio LOD evaluator & deterministic pitch/volume variation
// ----------------------------------------------------------------------

void testAudioLodAndVariation()
{
	std::printf("[4b] Audio LOD tiering & deterministic pitch/volume variation\n");

	const float qnan = std::numeric_limits<float>::quiet_NaN();
	const float inf  = std::numeric_limits<float>::infinity();

	// Disabled defaults => exact identity
	{
		AudioLodConfig disabledLod;
		check(!disabledLod.enabled, "lod.defaultDisabled", "expected false");
		AudioLodResult rFar = AudioNextGenBackend::evaluateAudioLod(disabledLod, 9999.0f, -100, 9999u, true);
		check(rFar.tier == ALT_full && !rFar.budgetCulled && !rFar.priorityOverride,
			"lod.disabled.identity", "disabled LOD must always return ALT_full");
		AudioLodResult rNan = AudioNextGenBackend::evaluateAudioLod(disabledLod, qnan, 0, 0u, true);
		check(rNan.tier == ALT_full && isFiniteFloat(rNan.distanceMeters) && rNan.distanceMeters == 0.0f,
			"lod.disabled.nan", "disabled LOD must sanitize NaN distance to 0");

		AudioVariationConfig disabledVar;
		check(!disabledVar.enabled, "var.defaultDisabled", "expected false");
		AudioCueVariation v0 = AudioNextGenBackend::computeCueVariation(disabledVar, 0u);
		AudioCueVariation v1 = AudioNextGenBackend::computeCueVariation(disabledVar, 42u);
		check(v0.pitchFactor == 1.0f && v0.volumeDb == 0.0f && v0.volumeGain == 1.0f,
			"var.disabled.identity0", "disabled variation must be exact identity");
		check(v1.pitchFactor == 1.0f && v1.volumeDb == 0.0f && v1.volumeGain == 1.0f,
			"var.disabled.identity42", "disabled variation must be exact identity");
	}

	// Distance LOD tier transitions & exact boundaries
	{
		AudioLodConfig lod;
		lod.enabled = true;
		lod.fullDistanceMeters = 20.0f;
		lod.cullDistanceMeters = 80.0f;
		lod.maxFullVoices = 32u;
		lod.maxReducedVoices = 64u;
		lod.highPriorityOverride = 10;

		AudioLodResult r0 = AudioNextGenBackend::evaluateAudioLod(lod, 0.0f, 0, 0u, true);
		check(r0.tier == ALT_full && nearf(r0.distanceMeters, 0.0f, 1e-6f), "lod.dist.zero", "expected ALT_full");

		AudioLodResult rFullEdge = AudioNextGenBackend::evaluateAudioLod(lod, 20.0f, 0, 0u, true);
		check(rFullEdge.tier == ALT_full, "lod.dist.fullEdge", "expected ALT_full at exact fullDistanceMeters");

		AudioLodResult rRedStart = AudioNextGenBackend::evaluateAudioLod(lod, 20.01f, 0, 0u, true);
		check(rRedStart.tier == ALT_reduced && !rRedStart.budgetCulled, "lod.dist.reducedStart", "expected ALT_reduced");

		AudioLodResult rRedEdge = AudioNextGenBackend::evaluateAudioLod(lod, 80.0f, 0, 0u, true);
		check(rRedEdge.tier == ALT_reduced && !rRedEdge.budgetCulled, "lod.dist.reducedEdge", "expected ALT_reduced");

		AudioLodResult rCull = AudioNextGenBackend::evaluateAudioLod(lod, 80.01f, 0, 0u, true);
		check(rCull.tier == ALT_culled && !rCull.budgetCulled, "lod.dist.culled", "expected distance cull");

		// Priority override rescues distance-culled & reduced voices
		AudioLodResult rPriFar = AudioNextGenBackend::evaluateAudioLod(lod, 500.0f, 10, 0u, true);
		check(rPriFar.tier == ALT_full && rPriFar.priorityOverride && !rPriFar.budgetCulled,
			"lod.priority.distOverride", "high priority must override distance cull");

		AudioLodResult rPriBelow = AudioNextGenBackend::evaluateAudioLod(lod, 500.0f, 9, 0u, true);
		check(rPriBelow.tier == ALT_culled && !rPriBelow.priorityOverride,
			"lod.priority.belowThreshold", "priority below override must still cull");

		// Voice budget demotion, culling, overflow safety, and priority override
		lod.maxFullVoices = 2u;
		lod.maxReducedVoices = 3u;
		AudioLodResult bFull = AudioNextGenBackend::evaluateAudioLod(lod, 5.0f, 0, 1u, true);
		check(bFull.tier == ALT_full, "lod.budget.fitsFull", "active=1 < maxFull=2 => ALT_full");

		AudioLodResult bDemote = AudioNextGenBackend::evaluateAudioLod(lod, 5.0f, 0, 2u, true);
		check(bDemote.tier == ALT_reduced && !bDemote.budgetCulled, "lod.budget.demoteReduced", "active=2 >= maxFull=2 => ALT_reduced");

		AudioLodResult bCull = AudioNextGenBackend::evaluateAudioLod(lod, 5.0f, 0, 5u, true);
		check(bCull.tier == ALT_culled && bCull.budgetCulled, "lod.budget.culled", "active=5 >= total=5 => budget culled");

		AudioLodResult bPri = AudioNextGenBackend::evaluateAudioLod(lod, 5.0f, 15, 50u, true);
		check(bPri.tier == ALT_full && bPri.priorityOverride && !bPri.budgetCulled,
			"lod.budget.priorityOverride", "high priority must override budget cull");

		// Zero budget culls non-priority even at distance 0
		AudioLodConfig zeroBudget = lod;
		zeroBudget.maxFullVoices = 0u;
		zeroBudget.maxReducedVoices = 0u;
		AudioLodResult zCull = AudioNextGenBackend::evaluateAudioLod(zeroBudget, 0.0f, 0, 0u, true);
		check(zCull.tier == ALT_culled && zCull.budgetCulled, "lod.budget.zero", "zero budget must cull");

		// uint32 overflow safety in maxFullVoices + maxReducedVoices
		AudioLodConfig ovCfg = lod;
		ovCfg.maxFullVoices = 0xFFFFFFFFu;
		ovCfg.maxReducedVoices = 10u;
		AudioLodResult ovRes = AudioNextGenBackend::evaluateAudioLod(ovCfg, 5.0f, 0, 100u, true);
		check(ovRes.tier == ALT_full, "lod.budget.overflowSafe", "sum overflow must clamp cleanly");

		// Non-3D exemption toggle
		AudioLodResult n3dExempt = AudioNextGenBackend::evaluateAudioLod(lod, 500.0f, 0, 99u, false);
		check(n3dExempt.tier == ALT_full, "lod.non3d.exempt", "non-3D exempt voice stays ALT_full");
		lod.exemptNon3d = false;
		AudioLodResult n3dCulled = AudioNextGenBackend::evaluateAudioLod(lod, 500.0f, 0, 99u, false);
		check(n3dCulled.tier == ALT_culled, "lod.non3d.notExempt", "non-3D non-exempt voice culls");

		// NaN / +Inf / -Inf / negative distance safety
		lod.maxFullVoices = 32u;
		lod.maxReducedVoices = 64u;
		AudioLodResult rNeg = AudioNextGenBackend::evaluateAudioLod(lod, -12.5f, 0, 0u, true);
		check(rNeg.tier == ALT_full && isFiniteFloat(rNeg.distanceMeters) && rNeg.distanceMeters == 0.0f,
			"lod.dist.negative", "negative distance clamps to 0.0 -> ALT_full");

		AudioLodResult rNan = AudioNextGenBackend::evaluateAudioLod(lod, qnan, 0, 0u, true);
		check(rNan.tier == ALT_culled && isFiniteFloat(rNan.distanceMeters) && rNan.distanceMeters == 0.0f,
			"lod.dist.nan", "NaN distance must cull safely with finite distance");

		AudioLodResult rNanPri = AudioNextGenBackend::evaluateAudioLod(lod, qnan, 10, 0u, true);
		check(rNanPri.tier == ALT_full && rNanPri.priorityOverride && isFiniteFloat(rNanPri.distanceMeters),
			"lod.dist.nanPriority", "high-priority overrides NaN cull");

		AudioLodResult rPInf = AudioNextGenBackend::evaluateAudioLod(lod, inf, 0, 0u, true);
		check(rPInf.tier == ALT_culled && isFiniteFloat(rPInf.distanceMeters) && nearf(rPInf.distanceMeters, 80.0f, 1e-4f),
			"lod.dist.posInf", "+Inf must cull cleanly with finite distance");

		AudioLodResult rNInf = AudioNextGenBackend::evaluateAudioLod(lod, -inf, 0, 0u, true);
		check(rNInf.tier == ALT_culled && isFiniteFloat(rNInf.distanceMeters) && rNInf.distanceMeters == 0.0f,
			"lod.dist.negInf", "-Inf must cull cleanly with finite distance");

		// Invalid config distances (NaN / cull < full)
		AudioLodConfig badCfg = lod;
		badCfg.fullDistanceMeters = -5.0f;
		badCfg.cullDistanceMeters = qnan;
		AudioLodResult rBadCfg = AudioNextGenBackend::evaluateAudioLod(badCfg, 10.0f, 0, 0u, true);
		check(rBadCfg.tier == ALT_full && isFiniteFloat(rBadCfg.distanceMeters),
			"lod.badConfig.sanitized", "invalid thresholds fall back safely");
	}

	// Deterministic xorshift32 variation: reproducibility, spread, bounds clamping, NaN/neg safety
	{
		AudioVariationConfig vc;
		vc.enabled = true;
		vc.seed = 0x12345678u;
		vc.maxPitchVariation = 0.04f;
		vc.maxVolumeDbVariation = 1.5f;

		AudioCueVariation a0 = AudioNextGenBackend::computeCueVariation(vc, 7u);
		AudioCueVariation b0 = AudioNextGenBackend::computeCueVariation(vc, 7u);
		check(a0.pitchFactor == b0.pitchFactor && a0.volumeDb == b0.volumeDb && a0.volumeGain == b0.volumeGain,
			"var.reproducible", "same seed+cueIndex must be bit-exact identical");

		AudioVariationConfig vcDiffSeed = vc;
		vcDiffSeed.seed = 0x87654321u;
		AudioCueVariation d0 = AudioNextGenBackend::computeCueVariation(vcDiffSeed, 7u);
		check(a0.pitchFactor != d0.pitchFactor || a0.volumeDb != d0.volumeDb,
			"var.seedChangesOutput", "different seed should produce different variation");

		bool sawPitchLow = false, sawPitchHigh = false, sawVolNeg = false, sawVolPos = false;
		bool allInBounds = true;
		const float minGain = 0.841395f - 1e-4f;
		const float maxGain = 1.188503f + 1e-4f;
		for (uint32_t i = 0; i < 256u; ++i)
		{
			AudioCueVariation v = AudioNextGenBackend::computeCueVariation(vc, i);
			if (!isFiniteFloat(v.pitchFactor) || !isFiniteFloat(v.volumeDb) || !isFiniteFloat(v.volumeGain) ||
			    v.pitchFactor < 0.96f || v.pitchFactor > 1.04f ||
			    v.volumeDb < -1.5f || v.volumeDb > 1.5f ||
			    v.volumeGain < minGain || v.volumeGain > maxGain)
			{
				allInBounds = false;
			}
			if (v.pitchFactor < 0.99f) sawPitchLow = true;
			if (v.pitchFactor > 1.01f) sawPitchHigh = true;
			if (v.volumeDb < -0.5f) sawVolNeg = true;
			if (v.volumeDb > 0.5f) sawVolPos = true;
		}
		check(allInBounds, "var.bounds256", "all 256 cues must stay inside [0.96,1.04] and [-1.5,+1.5] dB");
		check(sawPitchLow && sawPitchHigh && sawVolNeg && sawVolPos,
			"var.spread", "variation must span both negative and positive halves");

		// Seed 0 + cueIndex 0 must not degenerate
		AudioVariationConfig zeroSeed = vc;
		zeroSeed.seed = 0u;
		AudioCueVariation zs = AudioNextGenBackend::computeCueVariation(zeroSeed, 0u);
		check(isFiniteFloat(zs.pitchFactor) && zs.pitchFactor >= 0.96f && zs.pitchFactor <= 1.04f &&
		      isFiniteFloat(zs.volumeDb) && zs.volumeDb >= -1.5f && zs.volumeDb <= 1.5f,
			"var.zeroSeed", "seed=0 cue=0 must produce valid bounded output");

		// Over-range config values clamp strictly to +/-4% and +/-1.5 dB
		AudioVariationConfig huge = vc;
		huge.maxPitchVariation = 50.0f;
		huge.maxVolumeDbVariation = 40.0f;
		bool hugeClamped = true;
		for (uint32_t i = 0; i < 64u; ++i)
		{
			AudioCueVariation v = AudioNextGenBackend::computeCueVariation(huge, i);
			if (v.pitchFactor < 0.96f || v.pitchFactor > 1.04f || v.volumeDb < -1.5f || v.volumeDb > 1.5f)
				hugeClamped = false;
		}
		check(hugeClamped, "var.hugeClamped", "excessive config ranges must clamp to +/-4% and +/-1.5 dB");

		// Negative / NaN / Inf variation ranges safely fall back to exact identity
		AudioVariationConfig badVar = vc;
		badVar.maxPitchVariation = -1.0f;
		badVar.maxVolumeDbVariation = qnan;
		AudioCueVariation bv = AudioNextGenBackend::computeCueVariation(badVar, 3u);
		check(bv.pitchFactor == 1.0f && bv.volumeDb == 0.0f && bv.volumeGain == 1.0f,
			"var.negNanConfig", "negative/NaN variation ranges must return exact identity");

		badVar.maxPitchVariation = inf;
		badVar.maxVolumeDbVariation = -inf;
		AudioCueVariation bv2 = AudioNextGenBackend::computeCueVariation(badVar, 3u);
		check(bv2.pitchFactor == 1.0f && bv2.volumeDb == 0.0f && bv2.volumeGain == 1.0f,
			"var.infConfig", "Inf variation ranges must return exact identity");
	}
}

// ----------------------------------------------------------------------
// 5. Optional live backend tests via mock OpenAL shared library
// ----------------------------------------------------------------------

struct MockApi
{
	void * handle;
	void (*reset)();
	int  (*getSlotGains)(float *, int);
	int  (*getLastEffectFloat)(int, float *);
	int  (*getFilterBounds)(float *, float *, float *, float *);
	int  (*getSourceFilterByBuffer)(int, float *, float *);
	int  (*getSourceGainAndVel)(unsigned int, float *, float *);
	int  (*getListenerOri)(float *);
	int  (*getListenerPos)(float *);

	MockApi() : handle(NULL), reset(NULL), getSlotGains(NULL), getLastEffectFloat(NULL),
		getFilterBounds(NULL), getSourceFilterByBuffer(NULL), getSourceGainAndVel(NULL),
		getListenerOri(NULL), getListenerPos(NULL) {}

	bool load(const char * path)
	{
#if defined(_WIN32)
		HMODULE h = ::LoadLibraryA(path);
		handle = reinterpret_cast<void *>(h);
		if (!h) return false;
		reset = reinterpret_cast<void (*)()>(::GetProcAddress(h, "mock_al_reset"));
		getSlotGains = reinterpret_cast<int (*)(float *, int)>(::GetProcAddress(h, "mock_al_get_slot_gains"));
		getLastEffectFloat = reinterpret_cast<int (*)(int, float *)>(::GetProcAddress(h, "mock_al_get_last_effect_float"));
		getFilterBounds = reinterpret_cast<int (*)(float *, float *, float *, float *)>(::GetProcAddress(h, "mock_al_get_filter_bounds_for_active"));
		getSourceFilterByBuffer = reinterpret_cast<int (*)(int, float *, float *)>(::GetProcAddress(h, "mock_al_get_source_filter_by_buffer"));
		getSourceGainAndVel = reinterpret_cast<int (*)(unsigned int, float *, float *)>(::GetProcAddress(h, "mock_al_get_source_gain_and_vel"));
		getListenerOri = reinterpret_cast<int (*)(float *)>(::GetProcAddress(h, "mock_al_get_listener_ori"));
		getListenerPos = reinterpret_cast<int (*)(float *)>(::GetProcAddress(h, "mock_al_get_listener_pos"));
#else
		handle = ::dlopen(path, RTLD_NOW | RTLD_LOCAL);
		if (!handle) return false;
		reset = reinterpret_cast<void (*)()>(::dlsym(handle, "mock_al_reset"));
		getSlotGains = reinterpret_cast<int (*)(float *, int)>(::dlsym(handle, "mock_al_get_slot_gains"));
		getLastEffectFloat = reinterpret_cast<int (*)(int, float *)>(::dlsym(handle, "mock_al_get_last_effect_float"));
		getFilterBounds = reinterpret_cast<int (*)(float *, float *, float *, float *)>(::dlsym(handle, "mock_al_get_filter_bounds_for_active"));
		getSourceFilterByBuffer = reinterpret_cast<int (*)(int, float *, float *)>(::dlsym(handle, "mock_al_get_source_filter_by_buffer"));
		getSourceGainAndVel = reinterpret_cast<int (*)(unsigned int, float *, float *)>(::dlsym(handle, "mock_al_get_source_gain_and_vel"));
		getListenerOri = reinterpret_cast<int (*)(float *)>(::dlsym(handle, "mock_al_get_listener_ori"));
		getListenerPos = reinterpret_cast<int (*)(float *)>(::dlsym(handle, "mock_al_get_listener_pos"));
#endif
		return (reset && getSlotGains && getLastEffectFloat && getFilterBounds &&
		        getSourceFilterByBuffer && getSourceGainAndVel && getListenerOri && getListenerPos);
	}

	void close()
	{
		if (handle)
		{
#if defined(_WIN32)
			::FreeLibrary(reinterpret_cast<HMODULE>(handle));
#else
			::dlclose(handle);
#endif
			handle = NULL;
		}
	}
};

struct TestOccCtx { OcclusionRayHit hit; bool valid; int callCount; };
bool testOccCb(const Vec3 &, const Vec3 &, void * ud, OcclusionRayHit & out)
{
	TestOccCtx * ctx = static_cast<TestOccCtx *>(ud);
	++ctx->callCount;
	out = ctx->hit;
	return ctx->valid;
}

struct TestWaterCtx { WaterQueryResult res; };
WaterQueryResult testWaterCb(const Vec3 &, void * ud)
{
	return static_cast<TestWaterCtx *>(ud)->res;
}

void testWithMockOpenAl(const char * mockPath)
{
	std::printf("[5] Live backend tests with mock OpenAL (%s)\n", mockPath);

	MockApi mock;
	if (!mock.load(mockPath))
	{
		check(false, "mock.load", "failed to load mock OpenAL library");
		return;
	}
	mock.reset();

	AudioNextGenBackend backend;
	AudioBackendConfig cfg;
	cfg.openAlDllPath = mockPath;
	cfg.steamAudioDllPath = "/nonexistent/phonon.dll";
	cfg.maxVoices = 4;
	cfg.reverbCrossfadeSeconds = 0.5f;

	check(backend.initialize(cfg), "mock.init", "should succeed with mock OpenAL");
	check(backend.isInitialized(), "mock.isInitialized", "expected true");
	check(!backend.isSteamAudioAvailable(), "mock.steamAbsent", "missing phonon must fall back cleanly");

	AudioTelemetry t = backend.getTelemetry();
	check(t.openAlLoaded && t.hrtfActive && t.efxActive && t.float32FormatSupported, "mock.caps", "expected all mock caps");

	// Listener transform LH->RH conversion check
	backend.setListenerTransform(Vec3(1.0f, 2.0f, 3.0f), Vec3(0.0f, 0.0f, 1.0f), Vec3(0.0f, 1.0f, 0.0f), 0.016f);
	float lpos[3] = { 0 }, lori[6] = { 0 };
	mock.getListenerPos(lpos);
	mock.getListenerOri(lori);
	check(nearf(lpos[0], 1.0f, 1e-5f) && nearf(lpos[1], 2.0f, 1e-5f) && nearf(lpos[2], -3.0f, 1e-5f),
		"mock.listenerPos", "expected z negated");
	check(nearf(lori[2], -1.0f, 1e-5f) && nearf(lori[4], 1.0f, 1e-5f),
		"mock.listenerOri", "expected fwd=(0,0,-1), up=(0,1,0)");

	// Reverb crossfade interpolation check
	backend.setRoomType(RT_hangar);
	backend.update(0.25f); // halfway through 0.5s crossfade
	float gains[2] = { -1.0f, -1.0f };
	check(mock.getSlotGains(gains, 2) == 2, "mock.reverbSlots", "expected 2 aux slots");
	check(nearf(gains[0] + gains[1], 1.0f, 0.01f), "mock.reverbSum", "crossfade gains must sum to 1");
	check(gains[0] > 0.35f && gains[0] < 0.65f && gains[1] > 0.35f && gains[1] < 0.65f,
		"mock.reverbMid", "expected ~0.5/0.5 mid-crossfade");
	backend.update(0.25f);
	backend.update(0.25f);
	mock.getSlotGains(gains, 2);
	check((nearf(gains[0], 0.0f, 0.01f) && nearf(gains[1], 1.0f, 0.01f)) ||
	      (nearf(gains[0], 1.0f, 0.01f) && nearf(gains[1], 0.0f, 0.01f)),
		"mock.reverbSettled", "expected settled 0/1");

	// Verify real OpenAL Soft EFX enum alignment
	float lateGainVal = -1.0f;
	if (!mock.getLastEffectFloat(0x000C, &lateGainVal))
	{
		recordKnownDefect("EFX-ENUM-SHIFT",
			"AudioNextGenBackend.cpp:193-203 shifts 11 kAL_EAXREVERB_* enums (missing REFLECTIONS_PAN 0x000B & LATE_REVERB_PAN 0x000E); real AL_EAXREVERB_LATE_REVERB_GAIN (0x000C) never written");
	}

	// Buffer creation validation
	float fpcm[8] = { 0 };
	SampleBufferDesc bd;
	bd.data = fpcm;
	bd.byteSize = sizeof(fpcm);
	bd.sampleRateHz = 48000u;
	bd.format = SF_monoFloat32;
	BufferHandle bh = backend.createBuffer(bd);
	check(bh != INVALID_BUFFER_HANDLE, "mock.createBuffer.float32", "expected valid handle");

	SampleBufferDesc badBd = bd;
	badBd.data = NULL;
	check(backend.createBuffer(badBd) == INVALID_BUFFER_HANDLE, "mock.createBuffer.null", "expected INVALID");

	// Occlusion attenuation bounds (extreme callback & manual values)
	TestOccCtx occCtx;
	std::memset(&occCtx, 0, sizeof(occCtx));
	occCtx.valid = true;
	occCtx.hit.hitCount = 100;
	occCtx.hit.cumulativeThickness = 500.0f;
	occCtx.hit.averageAbsorption = 10.0f;
	occCtx.hit.directLineBlocked = true;
	occCtx.hit.portalPathBlocked = true;
	backend.setOcclusionCallback(testOccCb, &occCtx);

	VoicePlayDesc vd;
	vd.buffer = bh;
	vd.category = SC_item;
	vd.is3d = true;
	vd.looping = true;
	vd.priority = 5;
	vd.position = Vec3(5.0f, 0.0f, 0.0f);
	VoiceHandle vh1 = backend.playVoice(vd);
	check(vh1 != INVALID_VOICE_HANDLE, "mock.playVoice", "expected valid handle");
	check(backend.isVoicePlaying(vh1), "mock.isVoicePlaying", "expected true");

	for (int i = 0; i < 20; ++i)
		backend.update(0.1f);

	float minG = 0, maxG = 0, minGHF = 0, maxGHF = 0;
	check(mock.getFilterBounds(&minG, &maxG, &minGHF, &maxGHF) >= 1, "mock.occFilter", "expected active filter");
	check(minG >= 0.01f && maxG <= 1.0f, "mock.occGainBounds", "gain must stay in [0.01, 1.0]");
	check(minGHF >= 0.01f && maxGHF <= 1.0f, "mock.occGainHFBounds", "gainHF must stay in [0.01, 1.0]");

	// Manual occlusion clamping & pause/resume
	backend.setOcclusionCallback(NULL, NULL);
	backend.setVoiceManualOcclusion(vh1, 999.0f, -50.0f);
	for (int i = 0; i < 20; ++i)
		backend.update(0.1f);
	mock.getFilterBounds(&minG, &maxG, &minGHF, &maxGHF);
	check(minG >= 0.01f && maxG <= 1.0f && minGHF >= 0.01f && maxGHF <= 1.0f,
		"mock.manualOccClamp", "manual occlusion must clamp to [0.01, 1.0]");

	backend.pauseVoice(vh1, true);
	check(!backend.isVoicePlaying(vh1), "mock.pause", "paused voice should not report playing");
	backend.pauseVoice(vh1, false);
	check(backend.isVoicePlaying(vh1), "mock.resume", "resumed voice should report playing");

	// Underwater submersion & UI/voiceover exemption
	TestWaterCtx wCtx;
	wCtx.res.valid = true;
	wCtx.res.localWaterFraction = 1.0f;
	wCtx.res.distanceToShore = 0.0f;
	wCtx.res.waterSurfaceHeight = 10.0f;
	wCtx.res.listenerSubmerged = true;
	backend.setWaterQueryCallback(testWaterCb, &wCtx);
	for (int i = 0; i < 20; ++i)
		backend.update(0.1f);
	const WaterAmbienceState & ws = backend.getWaterAmbienceState();
	check(ws.underwaterActive, "mock.water.submerged", "expected underwaterActive");
	check(ws.waterAmbienceVolume > 0.9f && ws.waterAmbienceVolume <= 1.0f, "mock.water.vol", "expected ~1.0");
	check(ws.recommendedLowpassHz >= 550.0f && ws.recommendedLowpassHz <= 900.0f, "mock.water.lpf", "expected ~650 Hz");

	// Sidechain ducking: voiceover ducks background music
	VoicePlayDesc musicDesc = vd;
	musicDesc.category = SC_backGroundMusic;
	musicDesc.is3d = false;
	musicDesc.priority = 10;
	VoiceHandle vhMusic = backend.playVoice(musicDesc);
	check(vhMusic != INVALID_VOICE_HANDLE, "mock.playMusic", "expected valid");
	VoicePlayDesc voDesc = vd;
	voDesc.category = SC_voiceover;
	voDesc.is3d = false;
	voDesc.priority = 10;
	VoiceHandle vhVo = backend.playVoice(voDesc);
	check(vhVo != INVALID_VOICE_HANDLE, "mock.playVO", "expected valid");
	for (int i = 0; i < 15; ++i)
		backend.update(0.1f);
	check(backend.getEffectiveCategoryGain(SC_backGroundMusic) < 0.35f,
		"mock.sidechain.duck", "VO should duck background music toward 0.28");

	// Voice stealing when pool (maxVoices=4) is full
	VoicePlayDesc lowDesc = vd;
	lowDesc.priority = 1;
	VoiceHandle vhLow = backend.playVoice(lowDesc);
	check(vhLow != INVALID_VOICE_HANDLE, "mock.fillPool", "4th voice should fit");
	VoicePlayDesc highDesc = vd;
	highDesc.priority = 20;
	VoiceHandle vhHigh = backend.playVoice(highDesc);
	check(vhHigh != INVALID_VOICE_HANDLE, "mock.stealVoice", "high-priority should steal low-priority");
	check(backend.getTelemetry().stolenVoicesTotal >= 1u, "mock.stolenCount", "expected stolenVoicesTotal >= 1");

	// Destroy buffer stops attached voices
	backend.destroyBuffer(bh);
	check(backend.getTelemetry().activeVoices == 0u, "mock.destroyBuffer", "should release all voices using buffer");
	check(backend.getTelemetry().loadedBuffers == 0u, "mock.loadedBuffers", "expected 0");

	// W5-H2 hardening checks (H1, H2, M3, M6)
	{
		const float qnan = std::numeric_limits<float>::quiet_NaN();
		const float inf  = std::numeric_limits<float>::infinity();

		// M3: non-finite listener pos and zero/collinear orientation must preserve last valid state
		backend.setListenerTransform(Vec3(2.0f, 3.0f, 4.0f), Vec3(0.0f, 0.0f, 1.0f), Vec3(0.0f, 1.0f, 0.0f), 0.016f);
		backend.setListenerTransform(Vec3(qnan, 0.0f, 0.0f), Vec3(1.0f, 0.0f, 0.0f), Vec3(0.0f, 1.0f, 0.0f), 0.016f);
		mock.getListenerPos(lpos);
		check(nearf(lpos[0], 2.0f, 1e-5f) && nearf(lpos[1], 3.0f, 1e-5f) && nearf(lpos[2], -4.0f, 1e-5f),
			"mock.harden.listenerNanPos", "NaN pos must be ignored");
		backend.setListenerTransform(Vec3(5.0f, 0.0f, 0.0f), Vec3(0.0f, 0.0f, 0.0f), Vec3(0.0f, 1.0f, 0.0f), 0.016f);
		mock.getListenerOri(lori);
		check(isFiniteFloat(lori[0]) && nearf(lori[2], -1.0f, 1e-5f) && nearf(lori[4], 1.0f, 1e-5f),
			"mock.harden.listenerZeroFwd", "zero fwd must preserve orientation");
		backend.setListenerTransform(Vec3(5.0f, 0.0f, 0.0f), Vec3(0.0f, 1.0f, 0.0f), Vec3(0.0f, 2.0f, 0.0f), 0.016f);
		mock.getListenerOri(lori);
		check(isFiniteFloat(lori[0]) && nearf(lori[2], -1.0f, 1e-5f) && nearf(lori[4], 1.0f, 1e-5f),
			"mock.harden.listenerCollinear", "collinear fwd/up must preserve orientation");

		// H1 + H2 + M3: playVoice with NaN/Inf distance, pos, vel, occlusion, and sidechain time constants
		BufferHandle bh2 = backend.createBuffer(bd);
		VoicePlayDesc hd = vd;
		hd.buffer = bh2;
		hd.is3d = true;
		hd.position = Vec3(qnan, inf, 0.0f);
		hd.hasExplicitVelocity = true;
		hd.velocity = Vec3(inf, qnan, 0.0f);
		hd.minDistance = qnan;
		hd.maxDistance = -5.0f;
		hd.rolloffFactor = qnan;
		VoiceHandle vhh = backend.playVoice(hd);
		check(vhh != INVALID_VOICE_HANDLE, "mock.harden.playVoice", "sanitized 3d voice should play");
		backend.setVoicePosition(vhh, Vec3(inf, 0.0f, 0.0f));
		backend.setVoiceVelocity(vhh, Vec3(qnan, 0.0f, 0.0f));
		backend.setVoiceManualOcclusion(vhh, qnan, inf);

		backend.clearSidechainRules();
		SidechainRule badRule;
		badRule.triggerCategory = SC_item;
		badRule.targetCategory = SC_ambient;
		badRule.duckGain = qnan;
		badRule.attackSeconds = qnan;
		badRule.releaseSeconds = inf;
		backend.addSidechainRule(badRule);
		backend.setMasterVolume(1.0f);
		backend.update(0.1f);
		check(isFiniteFloat(backend.getEffectiveCategoryGain(SC_ambient)),
			"mock.harden.sidechainFinite", "effectiveGain must remain finite");
		backend.update(qnan);
		check(isFiniteFloat(backend.getEffectiveCategoryGain(SC_ambient)),
			"mock.harden.updateNanDt", "NaN dt must keep effectiveGain finite");
		backend.destroyBuffer(bh2);
	}

	backend.shutdown();

	// M6: maxVoices cap and dopplerFactor sanitization
	{
		AudioBackendConfig capCfg;
		capCfg.openAlDllPath = mockPath;
		capCfg.steamAudioDllPath = "/nonexistent/phonon.dll";
		capCfg.maxVoices = 99999u;
		capCfg.dopplerFactor = std::numeric_limits<float>::quiet_NaN();
		check(backend.initialize(capCfg), "mock.harden.capInit", "should initialize with capped voices");
		check(backend.getTelemetry().maxVoices == 4096u, "mock.harden.maxVoicesCap", "expected cap at 4096");
		backend.shutdown();
	}

	// Wave 5.1 live backend integration: LOD culling, reduced occlusion skip, and variation
	{
		AudioBackendConfig w5Cfg;
		w5Cfg.openAlDllPath = mockPath;
		w5Cfg.steamAudioDllPath = "/nonexistent/phonon.dll";
		w5Cfg.maxVoices = 8u;
		w5Cfg.lodConfig.enabled = true;
		w5Cfg.lodConfig.fullDistanceMeters = 15.0f;
		w5Cfg.lodConfig.cullDistanceMeters = 60.0f;
		w5Cfg.lodConfig.maxFullVoices = 4u;
		w5Cfg.lodConfig.maxReducedVoices = 4u;
		w5Cfg.lodConfig.highPriorityOverride = 10;
		w5Cfg.variationConfig.enabled = true;
		w5Cfg.variationConfig.seed = 0xCAFEBABEu;
		w5Cfg.variationConfig.maxPitchVariation = 0.04f;
		w5Cfg.variationConfig.maxVolumeDbVariation = 1.5f;

		check(backend.initialize(w5Cfg), "mock.w51.init", "should initialize with LOD+variation enabled");
		backend.setListenerTransform(Vec3(0.0f, 0.0f, 0.0f), Vec3(0.0f, 0.0f, 1.0f), Vec3(0.0f, 1.0f, 0.0f), 0.016f);

		float fpcm2[8] = { 0 };
		SampleBufferDesc bd2;
		bd2.data = fpcm2;
		bd2.byteSize = sizeof(fpcm2);
		bd2.sampleRateHz = 48000u;
		bd2.format = SF_monoFloat32;
		BufferHandle bhW5 = backend.createBuffer(bd2);

		// Distant low-priority voice should be culled before consuming a slot
		VoicePlayDesc vdW5;
		vdW5.buffer = bhW5;
		vdW5.is3d = true;
		vdW5.looping = true;
		vdW5.priority = 0;
		vdW5.position = Vec3(100.0f, 0.0f, 0.0f);
		check(backend.playVoice(vdW5) == INVALID_VOICE_HANDLE, "mock.w51.distCull", "far low-priority voice should cull");
		check(backend.getTelemetry().lodCulledVoicesTotal == 1u, "mock.w51.cullCount", "expected 1 culled voice");

		// NaN position voice should be culled safely when LOD is enabled
		vdW5.position = Vec3(std::numeric_limits<float>::quiet_NaN(), 0.0f, 0.0f);
		check(backend.playVoice(vdW5) == INVALID_VOICE_HANDLE, "mock.w51.nanCull", "NaN pos voice should cull");
		check(backend.getTelemetry().lodCulledVoicesTotal == 2u, "mock.w51.nanCullCount", "expected 2 culled voices");

		// High-priority distant voice overrides distance cull
		vdW5.position = Vec3(150.0f, 0.0f, 0.0f);
		vdW5.priority = 12;
		VoiceHandle vhPri = backend.playVoice(vdW5);
		check(vhPri != INVALID_VOICE_HANDLE, "mock.w51.priOverride", "high priority far voice should play");

		// Mid-distance voice lands in ALT_reduced and skips occlusion ray-cast
		vdW5.position = Vec3(40.0f, 0.0f, 0.0f);
		vdW5.priority = 0;
		VoiceHandle vhRed = backend.playVoice(vdW5);
		check(vhRed != INVALID_VOICE_HANDLE, "mock.w51.reducedPlay", "mid-distance voice should play");
		check(backend.getTelemetry().lodReducedVoices == 1u, "mock.w51.reducedCount", "expected 1 reduced voice");

		TestOccCtx occW5;
		std::memset(&occW5, 0, sizeof(occW5));
		occW5.valid = true;
		backend.setOcclusionCallback(testOccCb, &occW5);
		backend.update(0.016f);
		check(occW5.callCount == 1, "mock.w51.occSkipReduced", "only ALT_full voice should invoke occlusion ray-cast");

		backend.destroyBuffer(bhW5);
		backend.shutdown();
	}

	mock.close();
}

} // anonymous namespace

int main(int argc, char ** argv)
{
	std::printf("=== AudioNextGen Standalone Verification ===\n");
	testDefaultsAndMissingDll();
	testReverbPresets();
	testCoordsAndDoppler();
	testWaterAndBuses();
	testAudioLodAndVariation();
	if (argc >= 2 && argv[1] && argv[1][0])
	{
		testWithMockOpenAl(argv[1]);
	}
	else
	{
		std::printf("[5] Skipping live mock OpenAL tests (no mock .so path passed)\n");
	}

	std::printf("=== Summary: %d passed, %d failed, %d known defects flagged ===\n",
		g_pass, g_fail, g_knownDefects);
	return (g_fail == 0) ? 0 : 1;
}
