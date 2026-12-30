// audio_nextgen_fallback_test (audio): the wasm64 Audio::install AudioNextGen opt-in behaves as native does
// when OpenAL Soft / Steam Audio are absent (the shipped x64 install carries neither). Covers the keys
// audioBackend, convolutionReverb, doppler, enableWaterAmbience, hrtf, enableSteamAudio, openAlDllPath,
// steamAudioDllPath. Run: app/tests/audio_nextgen_fallback_test.sh
#include "AudioNextGenFallback.h"

#include <cstdio>
#include <cstring>
#include <map>
#include <string>
#include <vector>

static int checks = 0, failures = 0;
#define CHECK(c) do { ++checks; if (!(c)) { ++failures; std::printf("check broken: %s (line %d)\n", #c, __LINE__); } } while (0)

static std::map<std::string, std::string> cfg;
static std::vector<std::string> reads;

static char const *getString(char const *s, char const *k, char const *d)
{
	reads.push_back(std::string(k) + "=" + (d ? d : "NULL"));
	std::map<std::string, std::string>::const_iterator i = cfg.find(std::string(s) + "/" + k);
	return i == cfg.end() ? d : i->second.c_str();
}
static bool getBool(char const *s, char const *k, bool d)
{
	reads.push_back(std::string(k) + "=" + (d ? "true" : "false"));
	std::map<std::string, std::string>::const_iterator i = cfg.find(std::string(s) + "/" + k);
	if (i == cfg.end()) return d;
	char const *v = i->second.c_str(); // stand-in; the client uses ConfigFile::getKeyBool
	return v[0] == '1' || v[0] == 't' || v[0] == 'T' || v[0] == 'y' || v[0] == 'Y';
}
static AudioNextGenFallback::Result run(char const *const *kv, int n)
{
	cfg.clear(); reads.clear();
	for (int i = 0; i + 1 < n; i += 2) cfg["NextGen/AudioAnimation/" + std::string(kv[i])] = kv[i + 1];
	return AudioNextGenFallback::initialize(&getString, &getBool);
}

int main()
{
	// 1. Shipped install: no audioBackend key -> "legacy": nothing else read, no log line, legacy path.
	{
		AudioNextGenFallback::Result r = run(0, 0);
		CHECK(!r.requested); CHECK(!r.active); CHECK(r.log[0] == 0);
		CHECK(reads.size() == 1 && reads[0] == "audioBackend=legacy");
	}
	// 2. legacy spelled any case, and an empty value, stay legacy (native _stricmp / empty check).
	char const *const legacy[] = {"legacy", "LEGACY", "Legacy", ""};
	for (int i = 0; i < 4; ++i)
	{
		char const *const kv[] = {"audioBackend", legacy[i]};
		AudioNextGenFallback::Result r = run(kv, 2);
		CHECK(!r.requested); CHECK(r.log[0] == 0); CHECK(reads.size() == 1);
	}
	// 3. audioBackend=openal with no other keys: native defaults, OpenAL candidates, fallback line, legacy kept.
	{
		char const *const kv[] = {"audioBackend", "openal"};
		AudioNextGenFallback::Result r = run(kv, 2);
		CHECK(r.requested); CHECK(!r.active);
		CHECK(strcmp(r.log, "Audio: NextGen backend (openal) unavailable, falling back to legacy Miles\n") == 0);
		char const *const order[] = {"audioBackend=legacy", "convolutionReverb=true", "doppler=true",
			"enableWaterAmbience=true", "hrtf=true", "enableSteamAudio=true", "openAlDllPath=NULL", "steamAudioDllPath=NULL"};
		CHECK(reads.size() == 8);
		for (size_t i = 0; i < 8 && i < reads.size(); ++i) CHECK(reads[i] == order[i]);
		CHECK(r.convolutionReverb && r.doppler && r.enableWaterAmbience && r.hrtf && r.enableSteamAudio);
		CHECK(r.openAlDllPath == NULL && r.steamAudioDllPath == NULL);
		CHECK(r.triedCount == 2 && strcmp(r.tried[0], "soft_oal.dll") == 0 && strcmp(r.tried[1], "OpenAL32.dll") == 0);
		CHECK(!r.steamAudioTried);
	}
	// 4. An explicit backend (openal_steam) with every key set: values carried, explicit DLL path is the only
	//    candidate, Steam Audio never loaded (it follows a successful OpenAL load), still the fallback line.
	{
		char const *const kv[] = {"audioBackend", "openal_steam", "convolutionReverb", "false", "doppler", "0",
			"enableWaterAmbience", "false", "hrtf", "false", "enableSteamAudio", "true",
			"openAlDllPath", "C:\\audio\\soft_oal.dll", "steamAudioDllPath", "C:\\audio\\phonon.dll"};
		AudioNextGenFallback::Result r = run(kv, 16);
		CHECK(r.requested); CHECK(!r.active);
		CHECK(strcmp(r.log, "Audio: NextGen backend (openal_steam) unavailable, falling back to legacy Miles\n") == 0);
		CHECK(!r.convolutionReverb && !r.doppler && !r.enableWaterAmbience && !r.hrtf && r.enableSteamAudio);
		CHECK(r.triedCount == 1 && strcmp(r.tried[0], "C:\\audio\\soft_oal.dll") == 0);
		CHECK(strcmp(r.steamAudioDllPath, "C:\\audio\\phonon.dll") == 0);
		CHECK(!r.steamAudioTried);
	}
	// 5. Empty openAlDllPath falls back to the default candidates (native: explicitPath && explicitPath[0]).
	{
		char const *const kv[] = {"audioBackend", "openal", "openAlDllPath", ""};
		AudioNextGenFallback::Result r = run(kv, 4);
		CHECK(r.triedCount == 2 && strcmp(r.tried[0], "soft_oal.dll") == 0);
	}
	// 6. A subsequent launch with no explicit backend must return to the shipped behavior.
	{
		AudioNextGenFallback::Result r = run(0, 0);
		CHECK(!r.requested && !r.active && r.log[0] == 0);
		CHECK(reads.size() == 1 && reads[0] == "audioBackend=legacy");
		CHECK(!r.steamAudioTried && r.triedCount == 0);
	}
	std::printf("audio_nextgen_fallback_test: %d checks, %d failures\n", checks, failures);
	return failures ? 1 : 0;
}
