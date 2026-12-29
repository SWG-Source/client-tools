// AudioNextGenFallback.h
// Audio::install reads [NextGen/AudioAnimation] audioBackend from ConfigFile. When it is not "legacy" it
// reads the seven backend keys and calls AudioNextGenWireBridge::initialize, whose first step loads OpenAL Soft
// (openAlDllPath, else soft_oal.dll then OpenAL32.dll). The x64 client carries neither DLL (nor
// phonon.dll), so on native that load fails, initialize returns false, the client logs
// "Audio: NextGen backend (<value>) unavailable, falling back to legacy Miles" and stays on the legacy path
// (the bridge is inactive: no listener mirror, no room mirror, wet reverb send 0). Steam Audio is never tried
// because it is loaded only after OpenAL succeeds.
//
// The browser cannot load native libraries, so the wasm client takes exactly that branch. This header reproduces it:
// same key order, same defaults, same candidate names, same log line. Header-only so the unit test
// (app/tests/audio_nextgen_fallback_test.cpp) runs it without ConfigFile.
#ifndef INCLUDED_AudioNextGenFallback_H
#define INCLUDED_AudioNextGenFallback_H

#include <stdio.h>
#include <string.h>
#include <strings.h>

namespace AudioNextGenFallback
{
	typedef char const *(*GetString)(char const *section, char const *key, char const *defaultValue);
	typedef bool (*GetBool)(char const *section, char const *key, bool defaultValue);

	char const * const section = "NextGen/AudioAnimation";

	struct Result
	{
		bool requested;              // audioBackend is set and not "legacy" (native useNextGenAudio)
		bool active;                 // native ngReady; always false here
		bool convolutionReverb;      // wireCfg.enableInteriorReverb (also backendCfg.enableEfxReverb)
		bool doppler;                // wireCfg.enableListenerDoppler (also backendCfg.enableDoppler)
		bool enableWaterAmbience;    // wireCfg.enableWaterAmbience
		bool hrtf;                   // backendCfg.enableHrtf
		bool enableSteamAudio;       // backendCfg.enableSteamAudio
		char const *openAlDllPath;   // backendCfg.openAlDllPath
		char const *steamAudioDllPath;
		char const *tried[2];        // OpenAL candidates the native loader would open, in order
		int triedCount;
		bool steamAudioTried;        // native loads phonon only after OpenAL succeeds
		char log[192];               // the native REPORT_LOG line, empty when not requested
	};

	// Native DynLib::open. No native library can be loaded into the browser.
	inline bool openLibrary(char const *) { return false; }

	inline Result initialize(GetString getString, GetBool getBool)
	{
		Result r;
		::memset(&r, 0, sizeof(r));
		char const * const audioBackend = getString(section, "audioBackend", "legacy");
		r.requested = (audioBackend != 0) && (audioBackend[0] != '\0') && (strcasecmp(audioBackend, "legacy") != 0);
		if (!r.requested)
			return r;

		// Key reads in native order and with native defaults (Audio.cpp, Wave 3 opt-in block).
		r.convolutionReverb = getBool(section, "convolutionReverb", true);
		r.doppler = getBool(section, "doppler", true);
		r.enableWaterAmbience = getBool(section, "enableWaterAmbience", true);
		r.hrtf = getBool(section, "hrtf", true);
		r.enableSteamAudio = getBool(section, "enableSteamAudio", true);
		r.openAlDllPath = getString(section, "openAlDllPath", NULL);
		r.steamAudioDllPath = getString(section, "steamAudioDllPath", NULL);

		// AudioNextGenBackend::initialize -> OpenAlApi::load (Win32 candidate list).
		if (r.openAlDllPath && r.openAlDllPath[0])
			r.tried[r.triedCount++] = r.openAlDllPath;
		else
		{
			r.tried[r.triedCount++] = "soft_oal.dll";
			r.tried[r.triedCount++] = "OpenAL32.dll";
		}
		bool opened = false;
		for (int i = 0; i < r.triedCount && !opened; ++i)
			opened = openLibrary(r.tried[i]);
		r.active = false;
		if (opened)
			r.steamAudioTried = r.enableSteamAudio; // unreachable here; kept to mirror native order

		::snprintf(r.log, sizeof(r.log), "Audio: NextGen backend (%s) %s\n", audioBackend, r.active ? "active" : "unavailable, falling back to legacy Miles");
		return r;
	}
}

#endif
