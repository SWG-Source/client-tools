// ======================================================================
//
// AudioNextGenBackend.cpp
//
// Native x64 OpenAL Soft + optional Steam Audio backend implementation.
// Strict VS2013 (v120) / C++11 compatible. Zero hard library dependencies.
//
// ======================================================================

#include "AudioNextGenBackend.h"

#include <cmath>
#include <limits>
#if defined(_MSC_VER) && (_MSC_VER < 1900)
#  include <float.h>
#endif
#include <cstring>
#include <algorithm>
#include <map>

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

namespace swg
{
namespace nextgen
{
namespace audio
{

namespace
{

// ----------------------------------------------------------------------
// Small C++11 helpers (no std::clamp in v120)
// ----------------------------------------------------------------------

inline bool isFinitef(float v)
{
#if defined(_MSC_VER) && (_MSC_VER < 1900)
	return _finite(static_cast<double>(v)) != 0;
#else
	return std::isfinite(v) != 0;
#endif
}

inline bool isNanf(float v)
{
#if defined(_MSC_VER) && (_MSC_VER < 1900)
	return _isnan(static_cast<double>(v)) != 0;
#else
	return std::isnan(v) != 0;
#endif
}

inline uint32_t xorshift32Next(uint32_t & state)
{
	uint32_t x = (state != 0u) ? state : 0x6D2B79F5u;
	x ^= x << 13;
	x ^= x >> 17;
	x ^= x << 5;
	state = x;
	return x;
}

inline float uint32ToSignedUnit(uint32_t v)
{
	// Top 24 bits give exact IEEE-754 float precision in [0, 1]
	const float u01 = static_cast<float>(v >> 8) * (1.0f / 16777215.0f);
	return u01 * 2.0f - 1.0f;
}

inline bool isFiniteVec3(const Vec3 & v)
{
	return isFinitef(v.x) && isFinitef(v.y) && isFinitef(v.z);
}

inline float clampf(float v, float lo, float hi)
{
	if (!isFinitef(v))
		return lo;
	return (v < lo) ? lo : ((v > hi) ? hi : v);
}

inline float lerpf(float a, float b, float t)
{
	return a + (b - a) * t;
}

inline float vecLength(const Vec3 & v)
{
	return std::sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
}

inline float vecDistSq(const Vec3 & a, const Vec3 & b)
{
	const float dx = a.x - b.x;
	const float dy = a.y - b.y;
	const float dz = a.z - b.z;
	return dx * dx + dy * dy + dz * dz;
}

inline bool isValidOrientation(const Vec3 & fwd, const Vec3 & up)
{
	if (!isFiniteVec3(fwd) || !isFiniteVec3(up))
		return false;
	const float fwdLen = vecLength(fwd);
	const float upLen  = vecLength(up);
	if (!isFinitef(fwdLen) || fwdLen <= 1e-5f || !isFinitef(upLen) || upLen <= 1e-5f)
		return false;
	const Vec3 fn(fwd.x / fwdLen, fwd.y / fwdLen, fwd.z / fwdLen);
	const Vec3 un(up.x / upLen, up.y / upLen, up.z / upLen);
	const float cx = fn.y * un.z - fn.z * un.y;
	const float cy = fn.z * un.x - fn.x * un.z;
	const float cz = fn.x * un.y - fn.y * un.x;
	const float sinTheta = vecLength(Vec3(cx, cy, cz));
	return isFinitef(sinTheta) && sinTheta > 1e-4f;
}

inline float smoothStep(float current, float target, float dt, float timeConstant)
{
	if (!isFinitef(target))
		return isFinitef(current) ? current : 0.0f;
	if (!isFinitef(current))
		return target;
	if (!isFinitef(dt) || dt <= 0.0f)
		return current;
	if (!isFinitef(timeConstant))
		return current;
	if (timeConstant <= 0.0001f)
		return target;
	const float alpha = 1.0f - std::exp(-dt / timeConstant);
	const float next = current + (target - current) * clampf(alpha, 0.0f, 1.0f);
	return isFinitef(next) ? next : target;
}

inline bool floatNearEq(float a, float b)
{
	const float d = a - b;
	return (d <= 0.00001f) && (d >= -0.00001f);
}

inline bool presetsNearlyEqual(const EaxReverbPreset & a, const EaxReverbPreset & b)
{
	return floatNearEq(a.density, b.density) &&
	       floatNearEq(a.diffusion, b.diffusion) &&
	       floatNearEq(a.gain, b.gain) &&
	       floatNearEq(a.gainHF, b.gainHF) &&
	       floatNearEq(a.gainLF, b.gainLF) &&
	       floatNearEq(a.decayTime, b.decayTime) &&
	       floatNearEq(a.decayHFRatio, b.decayHFRatio) &&
	       floatNearEq(a.decayLFRatio, b.decayLFRatio) &&
	       floatNearEq(a.reflectionsGain, b.reflectionsGain) &&
	       floatNearEq(a.reflectionsDelay, b.reflectionsDelay) &&
	       floatNearEq(a.lateReverbGain, b.lateReverbGain) &&
	       floatNearEq(a.lateReverbDelay, b.lateReverbDelay) &&
	       floatNearEq(a.echoTime, b.echoTime) &&
	       floatNearEq(a.echoDepth, b.echoDepth) &&
	       floatNearEq(a.modulationTime, b.modulationTime) &&
	       floatNearEq(a.modulationDepth, b.modulationDepth) &&
	       floatNearEq(a.airAbsorptionGainHF, b.airAbsorptionGainHF) &&
	       floatNearEq(a.hfReference, b.hfReference) &&
	       floatNearEq(a.lfReference, b.lfReference) &&
	       floatNearEq(a.roomRolloffFactor, b.roomRolloffFactor) &&
	       (a.decayHFLimit == b.decayHFLimit);
}

inline bool containsIgnoreCase(const char * haystack, const char * needle)
{
	if (!haystack || !needle || !needle[0])
		return false;
	for (const char * p = haystack; *p != '\0'; ++p)
	{
		const char * a = p;
		const char * b = needle;
		while (*a != '\0' && *b != '\0')
		{
			char ca = *a;
			char cb = *b;
			if (ca >= 'A' && ca <= 'Z') ca = static_cast<char>(ca + ('a' - 'A'));
			if (cb >= 'A' && cb <= 'Z') cb = static_cast<char>(cb + ('a' - 'A'));
			if (ca != cb)
				break;
			++a;
			++b;
		}
		if (*b == '\0')
			return true;
	}
	return false;
}

inline bool pathSuggestsSewer(const char * pathOrName)
{
	return containsIgnoreCase(pathOrName, "sewer") ||
	       containsIgnoreCase(pathOrName, "drain") ||
	       containsIgnoreCase(pathOrName, "cistern");
}

// ----------------------------------------------------------------------
// Cross-platform dynamic module loader (Win32 LoadLibrary / POSIX dlopen)
// ----------------------------------------------------------------------

struct DynLib
{
	void * handle;

	DynLib() : handle(NULL) {}

	bool open(const char * path)
	{
		close();
		if (!path || !path[0])
			return false;
#if defined(_WIN32)
		handle = reinterpret_cast<void *>(::LoadLibraryA(path));
#else
		handle = ::dlopen(path, RTLD_NOW | RTLD_LOCAL);
#endif
		return handle != NULL;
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

	void * sym(const char * name) const
	{
		if (!handle || !name)
			return NULL;
#if defined(_WIN32)
		return reinterpret_cast<void *>(::GetProcAddress(reinterpret_cast<HMODULE>(handle), name));
#else
		return ::dlsym(handle, name);
#endif
	}
};

template <typename FnType>
bool bindSym(const DynLib & lib, const char * name, FnType & outFn)
{
	outFn = reinterpret_cast<FnType>(lib.sym(name));
	return outFn != NULL;
}

// ----------------------------------------------------------------------
// Minimal OpenAL Soft / ALC / EFX ABI definitions (dynamic binding only)
// ----------------------------------------------------------------------

typedef char           ALboolean;
typedef char           ALchar;
typedef int            ALint;
typedef unsigned int   ALuint;
typedef int            ALsizei;
typedef int            ALenum;
typedef float          ALfloat;
typedef void           ALCdevice;
typedef void           ALCcontext;

// Standard OpenAL constants
static const ALenum kAL_NONE                         = 0;
static const ALenum kAL_FALSE                        = 0;
static const ALenum kAL_TRUE                         = 1;
static const ALenum kAL_SOURCE_RELATIVE              = 0x0202;
static const ALenum kAL_LOOPING                      = 0x1007;
static const ALenum kAL_BUFFER                       = 0x1009;
static const ALenum kAL_GAIN                         = 0x100A;
static const ALenum kAL_POSITION                     = 0x1004;
static const ALenum kAL_VELOCITY                     = 0x1006;
static const ALenum kAL_PITCH                        = 0x1003;
static const ALenum kAL_ORIENTATION                  = 0x100F;
static const ALenum kAL_SOURCE_STATE                 = 0x1010;
static const ALenum kAL_PLAYING                      = 0x1012;
static const ALenum kAL_PAUSED                       = 0x1013;
static const ALenum kAL_REFERENCE_DISTANCE           = 0x1020;
static const ALenum kAL_ROLLOFF_FACTOR               = 0x1021;
static const ALenum kAL_MAX_DISTANCE                 = 0x1023;
static const ALenum kAL_FORMAT_MONO8                 = 0x1100;
static const ALenum kAL_FORMAT_MONO16                = 0x1101;
static const ALenum kAL_FORMAT_STEREO8               = 0x1102;
static const ALenum kAL_FORMAT_STEREO16              = 0x1103;
static const ALenum kAL_FORMAT_MONO_FLOAT32          = 0x10010;
static const ALenum kAL_FORMAT_STEREO_FLOAT32        = 0x10011;
static const ALenum kAL_INVERSE_DISTANCE_CLAMPED     = 0xD002;

// ALC constants
static const ALint  kALC_FREQUENCY                   = 0x1007;
static const ALint  kALC_MONO_SOURCES                = 0x1010;
static const ALint  kALC_STEREO_SOURCES              = 0x1011;
static const ALint  kALC_HRTF_SOFT                   = 0x1992;
static const ALint  kALC_HRTF_STATUS_SOFT            = 0x1993;

// EFX constants
static const ALenum kAL_DIRECT_FILTER                = 0x20005;
static const ALenum kAL_AUXILIARY_SEND_FILTER        = 0x20006;
static const ALenum kAL_EFFECTSLOT_EFFECT            = 0x0001;
static const ALenum kAL_EFFECTSLOT_GAIN              = 0x0002;
static const ALenum kAL_EFFECT_TYPE                  = 0x8001;
static const ALenum kAL_EFFECT_EAXREVERB             = 0x8000;
static const ALenum kAL_EAXREVERB_DENSITY            = 0x0001;
static const ALenum kAL_EAXREVERB_DIFFUSION          = 0x0002;
static const ALenum kAL_EAXREVERB_GAIN               = 0x0003;
static const ALenum kAL_EAXREVERB_GAINHF             = 0x0004;
static const ALenum kAL_EAXREVERB_GAINLF             = 0x0005;
static const ALenum kAL_EAXREVERB_DECAY_TIME         = 0x0006;
static const ALenum kAL_EAXREVERB_DECAY_HFRATIO      = 0x0007;
static const ALenum kAL_EAXREVERB_DECAY_LFRATIO      = 0x0008;
static const ALenum kAL_EAXREVERB_REFLECTIONS_GAIN   = 0x0009;
static const ALenum kAL_EAXREVERB_REFLECTIONS_DELAY     = 0x000A;
static const ALenum kAL_EAXREVERB_REFLECTIONS_PAN       = 0x000B; // fv[3], reserved for parity with AL/efx.h
static const ALenum kAL_EAXREVERB_LATE_REVERB_GAIN      = 0x000C;
static const ALenum kAL_EAXREVERB_LATE_REVERB_DELAY     = 0x000D;
static const ALenum kAL_EAXREVERB_LATE_REVERB_PAN       = 0x000E; // fv[3], reserved for parity with AL/efx.h
static const ALenum kAL_EAXREVERB_ECHO_TIME             = 0x000F;
static const ALenum kAL_EAXREVERB_ECHO_DEPTH            = 0x0010;
static const ALenum kAL_EAXREVERB_MODULATION_TIME       = 0x0011;
static const ALenum kAL_EAXREVERB_MODULATION_DEPTH      = 0x0012;
static const ALenum kAL_EAXREVERB_AIR_ABSORPTION_GAINHF = 0x0013;
static const ALenum kAL_EAXREVERB_HFREFERENCE           = 0x0014;
static const ALenum kAL_EAXREVERB_LFREFERENCE           = 0x0015;
static const ALenum kAL_EAXREVERB_ROOM_ROLLOFF_FACTOR   = 0x0016;
static const ALenum kAL_EAXREVERB_DECAY_HFLIMIT         = 0x0017;
static const ALenum kAL_FILTER_TYPE                  = 0x8001;
static const ALenum kAL_FILTER_LOWPASS               = 0x0001;
static const ALenum kAL_LOWPASS_GAIN                 = 0x0001;
static const ALenum kAL_LOWPASS_GAINHF               = 0x0002;

struct OpenAlDispatch
{
	DynLib lib;
	bool   loaded;
	bool   hasEfx;
	bool   hasHrtf;
	bool   hasFloat32;

	// ALC
	ALCdevice * (*alcOpenDevice)(const ALchar *);
	ALboolean   (*alcCloseDevice)(ALCdevice *);
	ALCcontext *(*alcCreateContext)(ALCdevice *, const ALint *);
	ALboolean   (*alcMakeContextCurrent)(ALCcontext *);
	void        (*alcDestroyContext)(ALCcontext *);
	ALboolean   (*alcIsExtensionPresent)(ALCdevice *, const ALchar *);
	void        (*alcGetIntegerv)(ALCdevice *, ALenum, ALsizei, ALint *);
	void *      (*alcGetProcAddress)(ALCdevice *, const ALchar *);

	// AL core
	ALenum      (*alGetError)(void);
	ALboolean   (*alIsExtensionPresent)(const ALchar *);
	void        (*alDistanceModel)(ALenum);
	void        (*alDopplerFactor)(ALfloat);
	void        (*alSpeedOfSound)(ALfloat);
	void        (*alListenerf)(ALenum, ALfloat);
	void        (*alListener3f)(ALenum, ALfloat, ALfloat, ALfloat);
	void        (*alListenerfv)(ALenum, const ALfloat *);
	void        (*alGenBuffers)(ALsizei, ALuint *);
	void        (*alDeleteBuffers)(ALsizei, const ALuint *);
	void        (*alBufferData)(ALuint, ALenum, const void *, ALsizei, ALsizei);
	void        (*alGenSources)(ALsizei, ALuint *);
	void        (*alDeleteSources)(ALsizei, const ALuint *);
	void        (*alSourcei)(ALuint, ALenum, ALint);
	void        (*alSource3i)(ALuint, ALenum, ALint, ALint, ALint);
	void        (*alSourcef)(ALuint, ALenum, ALfloat);
	void        (*alSource3f)(ALuint, ALenum, ALfloat, ALfloat, ALfloat);
	void        (*alGetSourcei)(ALuint, ALenum, ALint *);
	void        (*alSourcePlay)(ALuint);
	void        (*alSourcePause)(ALuint);
	void        (*alSourceStop)(ALuint);

	// EFX (resolved via alcGetProcAddress / alGetProcAddress)
	void (*alGenEffects)(ALsizei, ALuint *);
	void (*alDeleteEffects)(ALsizei, const ALuint *);
	void (*alEffecti)(ALuint, ALenum, ALint);
	void (*alEffectf)(ALuint, ALenum, ALfloat);
	void (*alGenAuxiliaryEffectSlots)(ALsizei, ALuint *);
	void (*alDeleteAuxiliaryEffectSlots)(ALsizei, const ALuint *);
	void (*alAuxiliaryEffectSloti)(ALuint, ALenum, ALint);
	void (*alAuxiliaryEffectSlotf)(ALuint, ALenum, ALfloat);
	void (*alGenFilters)(ALsizei, ALuint *);
	void (*alDeleteFilters)(ALsizei, const ALuint *);
	void (*alFilteri)(ALuint, ALenum, ALint);
	void (*alFilterf)(ALuint, ALenum, ALfloat);

	OpenAlDispatch()
		: lib()
		, loaded(false)
		, hasEfx(false)
		, hasHrtf(false)
		, hasFloat32(false)
		, alcOpenDevice(NULL)
		, alcCloseDevice(NULL)
		, alcCreateContext(NULL)
		, alcMakeContextCurrent(NULL)
		, alcDestroyContext(NULL)
		, alcIsExtensionPresent(NULL)
		, alcGetIntegerv(NULL)
		, alcGetProcAddress(NULL)
		, alGetError(NULL)
		, alIsExtensionPresent(NULL)
		, alDistanceModel(NULL)
		, alDopplerFactor(NULL)
		, alSpeedOfSound(NULL)
		, alListenerf(NULL)
		, alListener3f(NULL)
		, alListenerfv(NULL)
		, alGenBuffers(NULL)
		, alDeleteBuffers(NULL)
		, alBufferData(NULL)
		, alGenSources(NULL)
		, alDeleteSources(NULL)
		, alSourcei(NULL)
		, alSource3i(NULL)
		, alSourcef(NULL)
		, alSource3f(NULL)
		, alGetSourcei(NULL)
		, alSourcePlay(NULL)
		, alSourcePause(NULL)
		, alSourceStop(NULL)
		, alGenEffects(NULL)
		, alDeleteEffects(NULL)
		, alEffecti(NULL)
		, alEffectf(NULL)
		, alGenAuxiliaryEffectSlots(NULL)
		, alDeleteAuxiliaryEffectSlots(NULL)
		, alAuxiliaryEffectSloti(NULL)
		, alAuxiliaryEffectSlotf(NULL)
		, alGenFilters(NULL)
		, alDeleteFilters(NULL)
		, alFilteri(NULL)
		, alFilterf(NULL)
	{}

	bool load(const char * explicitPath)
	{
		const char * candidates[4];
		int count = 0;
		if (explicitPath && explicitPath[0])
		{
			candidates[count++] = explicitPath;
		}
		else
		{
#if defined(_WIN32)
			candidates[count++] = "soft_oal.dll";
			candidates[count++] = "OpenAL32.dll";
#else
			candidates[count++] = "libopenal.so.1";
			candidates[count++] = "libopenal.so";
#endif
		}

		bool opened = false;
		for (int i = 0; i < count; ++i)
		{
			if (lib.open(candidates[i]))
			{
				opened = true;
				break;
			}
		}
		if (!opened)
			return false;

		bool ok = true;
		ok = ok && bindSym(lib, "alcOpenDevice", alcOpenDevice);
		ok = ok && bindSym(lib, "alcCloseDevice", alcCloseDevice);
		ok = ok && bindSym(lib, "alcCreateContext", alcCreateContext);
		ok = ok && bindSym(lib, "alcMakeContextCurrent", alcMakeContextCurrent);
		ok = ok && bindSym(lib, "alcDestroyContext", alcDestroyContext);
		ok = ok && bindSym(lib, "alcIsExtensionPresent", alcIsExtensionPresent);
		ok = ok && bindSym(lib, "alcGetIntegerv", alcGetIntegerv);
		ok = ok && bindSym(lib, "alcGetProcAddress", alcGetProcAddress);

		ok = ok && bindSym(lib, "alGetError", alGetError);
		ok = ok && bindSym(lib, "alIsExtensionPresent", alIsExtensionPresent);
		ok = ok && bindSym(lib, "alDistanceModel", alDistanceModel);
		ok = ok && bindSym(lib, "alDopplerFactor", alDopplerFactor);
		ok = ok && bindSym(lib, "alSpeedOfSound", alSpeedOfSound);
		ok = ok && bindSym(lib, "alListenerf", alListenerf);
		ok = ok && bindSym(lib, "alListener3f", alListener3f);
		ok = ok && bindSym(lib, "alListenerfv", alListenerfv);
		ok = ok && bindSym(lib, "alGenBuffers", alGenBuffers);
		ok = ok && bindSym(lib, "alDeleteBuffers", alDeleteBuffers);
		ok = ok && bindSym(lib, "alBufferData", alBufferData);
		ok = ok && bindSym(lib, "alGenSources", alGenSources);
		ok = ok && bindSym(lib, "alDeleteSources", alDeleteSources);
		ok = ok && bindSym(lib, "alSourcei", alSourcei);
		ok = ok && bindSym(lib, "alSource3i", alSource3i);
		ok = ok && bindSym(lib, "alSourcef", alSourcef);
		ok = ok && bindSym(lib, "alSource3f", alSource3f);
		ok = ok && bindSym(lib, "alGetSourcei", alGetSourcei);
		ok = ok && bindSym(lib, "alSourcePlay", alSourcePlay);
		ok = ok && bindSym(lib, "alSourcePause", alSourcePause);
		ok = ok && bindSym(lib, "alSourceStop", alSourceStop);

		if (!ok)
		{
			lib.close();
			return false;
		}
		loaded = true;
		return true;
	}

	void loadEfx(ALCdevice * device)
	{
		hasEfx = false;
		if (!loaded || !device || !alcIsExtensionPresent || !alcGetProcAddress)
			return;
		if (!alcIsExtensionPresent(device, "ALC_EXT_EFX"))
			return;

		alGenEffects                 = reinterpret_cast<void (*)(ALsizei, ALuint *)>(alcGetProcAddress(device, "alGenEffects"));
		alDeleteEffects              = reinterpret_cast<void (*)(ALsizei, const ALuint *)>(alcGetProcAddress(device, "alDeleteEffects"));
		alEffecti                    = reinterpret_cast<void (*)(ALuint, ALenum, ALint)>(alcGetProcAddress(device, "alEffecti"));
		alEffectf                    = reinterpret_cast<void (*)(ALuint, ALenum, ALfloat)>(alcGetProcAddress(device, "alEffectf"));
		alGenAuxiliaryEffectSlots    = reinterpret_cast<void (*)(ALsizei, ALuint *)>(alcGetProcAddress(device, "alGenAuxiliaryEffectSlots"));
		alDeleteAuxiliaryEffectSlots = reinterpret_cast<void (*)(ALsizei, const ALuint *)>(alcGetProcAddress(device, "alDeleteAuxiliaryEffectSlots"));
		alAuxiliaryEffectSloti       = reinterpret_cast<void (*)(ALuint, ALenum, ALint)>(alcGetProcAddress(device, "alAuxiliaryEffectSloti"));
		alAuxiliaryEffectSlotf       = reinterpret_cast<void (*)(ALuint, ALenum, ALfloat)>(alcGetProcAddress(device, "alAuxiliaryEffectSlotf"));
		alGenFilters                 = reinterpret_cast<void (*)(ALsizei, ALuint *)>(alcGetProcAddress(device, "alGenFilters"));
		alDeleteFilters              = reinterpret_cast<void (*)(ALsizei, const ALuint *)>(alcGetProcAddress(device, "alDeleteFilters"));
		alFilteri                    = reinterpret_cast<void (*)(ALuint, ALenum, ALint)>(alcGetProcAddress(device, "alFilteri"));
		alFilterf                    = reinterpret_cast<void (*)(ALuint, ALenum, ALfloat)>(alcGetProcAddress(device, "alFilterf"));

		hasEfx = (alGenEffects && alDeleteEffects && alEffecti && alEffectf &&
		          alGenAuxiliaryEffectSlots && alDeleteAuxiliaryEffectSlots &&
		          alAuxiliaryEffectSloti && alAuxiliaryEffectSlotf &&
		          alGenFilters && alDeleteFilters && alFilteri && alFilterf);
	}
};

// ----------------------------------------------------------------------
// Optional Steam Audio (phonon.dll) dynamic ABI hooks
// Covers context, HRTF, ambisonics encode, and convolution reverb hooks.
// Opaque pointers avoid hard dependency on Steam Audio SDK headers.
// ----------------------------------------------------------------------

struct SteamAudioDispatch
{
	DynLib lib;
	bool   loaded;
	bool   ambisonicsReady;
	bool   convolutionReady;

	// Opaque Steam Audio handles
	void * context;
	void * hrtf;
	void * scene;
	void * simulator;

	// Dynamic ipl* entrypoints (signatures match Steam Audio 4.x C API)
	int  (*iplContextCreate)(const void * settings, void ** context);
	void (*iplContextRelease)(void ** context);
	int  (*iplHRTFCreate)(void * context, const void * audioSettings, const void * hrtfSettings, void ** hrtf);
	void (*iplHRTFRelease)(void ** hrtf);
	int  (*iplSceneCreate)(void * context, const void * sceneSettings, void ** scene);
	void (*iplSceneCommit)(void * scene);
	void (*iplSceneRelease)(void ** scene);
	int  (*iplSimulatorCreate)(void * context, const void * settings, void ** simulator);
	void (*iplSimulatorCommit)(void * simulator);
	void (*iplSimulatorRelease)(void ** simulator);
	int  (*iplAmbisonicsEncodeEffectCreate)(void * context, const void * audioSettings, const void * effectSettings, void ** effect);
	void (*iplAmbisonicsEncodeEffectRelease)(void ** effect);
	int  (*iplReflectionEffectCreate)(void * context, const void * audioSettings, const void * effectSettings, void ** effect);
	void (*iplReflectionEffectRelease)(void ** effect);

	SteamAudioDispatch()
		: lib()
		, loaded(false)
		, ambisonicsReady(false)
		, convolutionReady(false)
		, context(NULL)
		, hrtf(NULL)
		, scene(NULL)
		, simulator(NULL)
		, iplContextCreate(NULL)
		, iplContextRelease(NULL)
		, iplHRTFCreate(NULL)
		, iplHRTFRelease(NULL)
		, iplSceneCreate(NULL)
		, iplSceneCommit(NULL)
		, iplSceneRelease(NULL)
		, iplSimulatorCreate(NULL)
		, iplSimulatorCommit(NULL)
		, iplSimulatorRelease(NULL)
		, iplAmbisonicsEncodeEffectCreate(NULL)
		, iplAmbisonicsEncodeEffectRelease(NULL)
		, iplReflectionEffectCreate(NULL)
		, iplReflectionEffectRelease(NULL)
	{}

	bool load(const char * explicitPath)
	{
		const char * path = (explicitPath && explicitPath[0])
			? explicitPath
#if defined(_WIN32)
			: "phonon.dll";
#else
			: "libphonon.so";
#endif
		if (!lib.open(path))
			return false;

		bindSym(lib, "iplContextCreate", iplContextCreate);
		bindSym(lib, "iplContextRelease", iplContextRelease);
		bindSym(lib, "iplHRTFCreate", iplHRTFCreate);
		bindSym(lib, "iplHRTFRelease", iplHRTFRelease);
		bindSym(lib, "iplSceneCreate", iplSceneCreate);
		bindSym(lib, "iplSceneCommit", iplSceneCommit);
		bindSym(lib, "iplSceneRelease", iplSceneRelease);
		bindSym(lib, "iplSimulatorCreate", iplSimulatorCreate);
		bindSym(lib, "iplSimulatorCommit", iplSimulatorCommit);
		bindSym(lib, "iplSimulatorRelease", iplSimulatorRelease);
		bindSym(lib, "iplAmbisonicsEncodeEffectCreate", iplAmbisonicsEncodeEffectCreate);
		bindSym(lib, "iplAmbisonicsEncodeEffectRelease", iplAmbisonicsEncodeEffectRelease);
		bindSym(lib, "iplReflectionEffectCreate", iplReflectionEffectCreate);
		bindSym(lib, "iplReflectionEffectRelease", iplReflectionEffectRelease);

		if (!iplContextCreate || !iplContextRelease)
		{
			lib.close();
			return false;
		}

		loaded = true;
		ambisonicsReady = (iplAmbisonicsEncodeEffectCreate && iplAmbisonicsEncodeEffectRelease);
		convolutionReady = (iplReflectionEffectCreate && iplReflectionEffectRelease && iplSceneCreate && iplSimulatorCreate);
		return true;
	}

	void unload()
	{
		if (simulator && iplSimulatorRelease)
			iplSimulatorRelease(&simulator);
		if (scene && iplSceneRelease)
			iplSceneRelease(&scene);
		if (hrtf && iplHRTFRelease)
			iplHRTFRelease(&hrtf);
		if (context && iplContextRelease)
			iplContextRelease(&context);

		simulator = NULL;
		scene = NULL;
		hrtf = NULL;
		context = NULL;
		loaded = false;
		ambisonicsReady = false;
		convolutionReady = false;
		lib.close();
	}
};

// ----------------------------------------------------------------------
// EAX Reverb preset table covering all 26 SWG Audio::RoomType values
// ----------------------------------------------------------------------

static const EaxReverbPreset kRoomPresets[RT_notSupported] =
{
	// density, diff, gain, gainHF, gainLF, decay, hfRat, lfRat, reflG, reflD, lateG, lateD, echoT, echoD, modT, modD, airHF, hfRef, lfRef, roll, hfLim
	/* RT_alley           */ { 1.00f, 1.00f, 0.32f, 0.73f, 1.00f, 1.49f, 0.86f, 1.00f, 0.25f, 0.007f, 0.99f, 0.011f, 0.25f, 0.00f, 0.25f, 0.00f, 0.994f, 5000.f, 250.f, 0.0f, 1 },
	/* RT_arena           */ { 1.00f, 1.00f, 0.32f, 0.45f, 1.00f, 7.24f, 0.33f, 1.00f, 0.26f, 0.020f, 1.02f, 0.030f, 0.25f, 0.00f, 0.25f, 0.00f, 0.994f, 5000.f, 250.f, 0.0f, 1 },
	/* RT_auditorium      */ { 1.00f, 1.00f, 0.32f, 0.58f, 1.00f, 4.32f, 0.59f, 1.00f, 0.40f, 0.020f, 0.72f, 0.030f, 0.25f, 0.00f, 0.25f, 0.00f, 0.994f, 5000.f, 250.f, 0.0f, 1 },
	/* RT_bathRoom        */ { 0.17f, 1.00f, 0.32f, 0.25f, 1.00f, 1.49f, 0.54f, 1.00f, 0.65f, 0.007f, 3.27f, 0.011f, 0.25f, 0.00f, 0.25f, 0.00f, 0.994f, 5000.f, 250.f, 0.0f, 1 },
	/* RT_carpetedHallway */ { 0.43f, 1.00f, 0.32f, 0.01f, 1.00f, 0.30f, 0.10f, 1.00f, 0.12f, 0.004f, 0.11f, 0.030f, 0.25f, 0.00f, 0.25f, 0.00f, 0.994f, 5000.f, 250.f, 0.0f, 1 },
	/* RT_cave            */ { 1.00f, 1.00f, 0.32f, 1.00f, 1.00f, 2.91f, 1.30f, 1.00f, 0.50f, 0.015f, 0.70f, 0.022f, 0.25f, 0.00f, 0.25f, 0.00f, 0.994f, 5000.f, 250.f, 0.0f, 1 },
	/* RT_city            */ { 1.00f, 1.00f, 0.32f, 0.40f, 1.00f, 1.49f, 0.67f, 1.00f, 0.07f, 0.007f, 0.11f, 0.011f, 0.25f, 0.00f, 0.25f, 0.00f, 0.994f, 5000.f, 250.f, 0.0f, 1 },
	/* RT_concertHall     */ { 1.00f, 1.00f, 0.32f, 0.56f, 1.00f, 3.92f, 0.70f, 1.00f, 0.24f, 0.020f, 1.00f, 0.029f, 0.25f, 0.00f, 0.25f, 0.00f, 0.994f, 5000.f, 250.f, 0.0f, 1 },
	/* RT_dizzy           */ { 1.00f, 1.00f, 0.32f, 0.63f, 1.00f, 17.2f, 0.56f, 1.00f, 0.14f, 0.020f, 0.49f, 0.030f, 0.25f, 1.00f, 0.81f, 0.31f, 0.994f, 5000.f, 250.f, 0.0f, 1 },
	/* RT_drugged         */ { 1.00f, 0.50f, 0.32f, 1.00f, 1.00f, 8.39f, 1.39f, 1.00f, 0.88f, 0.002f, 3.11f, 0.030f, 0.25f, 0.00f, 0.25f, 1.00f, 0.994f, 5000.f, 250.f, 0.0f, 1 },
	/* RT_forest          */ { 1.00f, 0.30f, 0.32f, 0.02f, 1.00f, 1.49f, 0.54f, 1.00f, 0.05f, 0.162f, 0.77f, 0.088f, 0.25f, 0.00f, 0.25f, 0.00f, 0.994f, 5000.f, 250.f, 0.0f, 1 },
	/* RT_generic         */ { 1.00f, 1.00f, 0.32f, 0.89f, 1.00f, 1.49f, 0.83f, 1.00f, 0.05f, 0.007f, 1.26f, 0.011f, 0.25f, 0.00f, 0.25f, 0.00f, 0.994f, 5000.f, 250.f, 0.0f, 1 },
	/* RT_hallway         */ { 0.36f, 1.00f, 0.32f, 0.71f, 1.00f, 1.49f, 0.59f, 1.00f, 0.25f, 0.007f, 1.66f, 0.011f, 0.25f, 0.00f, 0.25f, 0.00f, 0.994f, 5000.f, 250.f, 0.0f, 1 },
	/* RT_hangar          */ { 1.00f, 1.00f, 0.32f, 0.32f, 1.00f, 10.0f, 0.23f, 1.00f, 0.50f, 0.020f, 1.25f, 0.030f, 0.25f, 0.00f, 0.25f, 0.00f, 0.994f, 5000.f, 250.f, 0.0f, 1 },
	/* RT_livingRoom      */ { 0.98f, 1.00f, 0.32f, 0.01f, 1.00f, 0.50f, 0.10f, 1.00f, 0.21f, 0.003f, 0.28f, 0.004f, 0.25f, 0.00f, 0.25f, 0.00f, 0.994f, 5000.f, 250.f, 0.0f, 1 },
	/* RT_mountains       */ { 1.00f, 0.27f, 0.32f, 0.05f, 1.00f, 1.49f, 0.21f, 1.00f, 0.04f, 0.300f, 0.19f, 0.100f, 0.25f, 0.00f, 0.25f, 0.00f, 0.994f, 5000.f, 250.f, 0.0f, 1 },
	/* RT_paddedCell      */ { 0.17f, 1.00f, 0.32f, 0.001f, 1.00f, 0.17f, 0.10f, 1.00f, 0.25f, 0.001f, 1.26f, 0.002f, 0.25f, 0.00f, 0.25f, 0.00f, 0.994f, 5000.f, 250.f, 0.0f, 1 },
	/* RT_parkingLot      */ { 1.00f, 1.00f, 0.32f, 1.00f, 1.00f, 1.65f, 1.50f, 1.00f, 0.21f, 0.008f, 0.26f, 0.012f, 0.25f, 0.00f, 0.25f, 0.00f, 0.994f, 5000.f, 250.f, 0.0f, 1 },
	/* RT_plain           */ { 1.00f, 0.21f, 0.32f, 0.10f, 1.00f, 1.49f, 0.50f, 1.00f, 0.06f, 0.179f, 0.10f, 0.100f, 0.25f, 0.00f, 0.25f, 0.00f, 0.994f, 5000.f, 250.f, 0.0f, 1 },
	/* RT_psychotic       */ { 0.06f, 0.50f, 0.32f, 0.84f, 1.00f, 7.56f, 0.91f, 1.00f, 0.49f, 0.020f, 1.45f, 0.030f, 0.25f, 0.00f, 0.25f, 0.00f, 0.994f, 5000.f, 250.f, 0.0f, 1 },
	/* RT_quarry          */ { 1.00f, 1.00f, 0.32f, 0.32f, 1.00f, 1.49f, 0.83f, 1.00f, 0.00f, 0.061f, 1.78f, 0.025f, 0.25f, 0.00f, 0.25f, 0.00f, 0.994f, 5000.f, 250.f, 0.0f, 1 },
	/* RT_room            */ { 0.43f, 1.00f, 0.32f, 0.59f, 1.00f, 0.40f, 0.83f, 1.00f, 0.15f, 0.002f, 1.06f, 0.003f, 0.25f, 0.00f, 0.25f, 0.00f, 0.994f, 5000.f, 250.f, 0.0f, 1 },
	/* RT_sewerPipe       */ { 0.31f, 0.80f, 0.32f, 0.32f, 1.00f, 2.81f, 0.14f, 1.00f, 1.64f, 0.014f, 3.27f, 0.021f, 0.25f, 0.00f, 0.25f, 0.00f, 0.994f, 5000.f, 250.f, 0.0f, 1 },
	/* RT_stoneCorridor   */ { 1.00f, 1.00f, 0.32f, 0.76f, 1.00f, 2.70f, 0.79f, 1.00f, 0.25f, 0.013f, 1.49f, 0.020f, 0.25f, 0.00f, 0.25f, 0.00f, 0.994f, 5000.f, 250.f, 0.0f, 1 },
	/* RT_stoneRoom       */ { 1.00f, 1.00f, 0.32f, 0.71f, 1.00f, 2.31f, 0.64f, 1.00f, 0.44f, 0.012f, 1.10f, 0.017f, 0.25f, 0.00f, 0.25f, 0.00f, 0.994f, 5000.f, 250.f, 0.0f, 1 },
	/* RT_underWater      */ { 0.36f, 1.00f, 0.32f, 0.01f, 1.00f, 1.49f, 0.10f, 1.00f, 0.59f, 0.007f, 7.08f, 0.011f, 0.25f, 0.00f, 0.25f, 0.00f, 0.994f, 5000.f, 250.f, 0.0f, 1 }
};

void applyEaxPreset(const OpenAlDispatch & al, ALuint effect, const EaxReverbPreset & p)
{
	if (!al.hasEfx || effect == 0)
		return;
	al.alEffecti(effect, kAL_EFFECT_TYPE, kAL_EFFECT_EAXREVERB);
	al.alEffectf(effect, kAL_EAXREVERB_DENSITY, p.density);
	al.alEffectf(effect, kAL_EAXREVERB_DIFFUSION, p.diffusion);
	al.alEffectf(effect, kAL_EAXREVERB_GAIN, p.gain);
	al.alEffectf(effect, kAL_EAXREVERB_GAINHF, p.gainHF);
	al.alEffectf(effect, kAL_EAXREVERB_GAINLF, p.gainLF);
	al.alEffectf(effect, kAL_EAXREVERB_DECAY_TIME, p.decayTime);
	al.alEffectf(effect, kAL_EAXREVERB_DECAY_HFRATIO, p.decayHFRatio);
	al.alEffectf(effect, kAL_EAXREVERB_DECAY_LFRATIO, p.decayLFRatio);
	al.alEffectf(effect, kAL_EAXREVERB_REFLECTIONS_GAIN, p.reflectionsGain);
	al.alEffectf(effect, kAL_EAXREVERB_REFLECTIONS_DELAY, p.reflectionsDelay);
	al.alEffectf(effect, kAL_EAXREVERB_LATE_REVERB_GAIN, p.lateReverbGain);
	al.alEffectf(effect, kAL_EAXREVERB_LATE_REVERB_DELAY, p.lateReverbDelay);
	al.alEffectf(effect, kAL_EAXREVERB_ECHO_TIME, p.echoTime);
	al.alEffectf(effect, kAL_EAXREVERB_ECHO_DEPTH, p.echoDepth);
	al.alEffectf(effect, kAL_EAXREVERB_MODULATION_TIME, p.modulationTime);
	al.alEffectf(effect, kAL_EAXREVERB_MODULATION_DEPTH, p.modulationDepth);
	al.alEffectf(effect, kAL_EAXREVERB_AIR_ABSORPTION_GAINHF, p.airAbsorptionGainHF);
	al.alEffectf(effect, kAL_EAXREVERB_HFREFERENCE, p.hfReference);
	al.alEffectf(effect, kAL_EAXREVERB_LFREFERENCE, p.lfReference);
	al.alEffectf(effect, kAL_EAXREVERB_ROOM_ROLLOFF_FACTOR, p.roomRolloffFactor);
	al.alEffecti(effect, kAL_EAXREVERB_DECAY_HFLIMIT, p.decayHFLimit);
}

ALenum toOpenAlFormat(SampleFormat format, bool hasFloat32)
{
	switch (format)
	{
	case SF_mono8:         return kAL_FORMAT_MONO8;
	case SF_mono16:        return kAL_FORMAT_MONO16;
	case SF_monoFloat32:   return hasFloat32 ? kAL_FORMAT_MONO_FLOAT32 : 0;
	case SF_stereo8:       return kAL_FORMAT_STEREO8;
	case SF_stereo16:      return kAL_FORMAT_STEREO16;
	case SF_stereoFloat32: return hasFloat32 ? kAL_FORMAT_STEREO_FLOAT32 : 0;
	default:               return 0;
	}
}

struct CategoryBus
{
	float userGain;
	float duckGain;
	float effectiveGain;
	bool  muted;
	int   activeVoiceCount;

	CategoryBus()
		: userGain(1.0f), duckGain(1.0f), effectiveGain(1.0f), muted(false), activeVoiceCount(0)
	{}
};

struct VoiceSlot
{
	VoiceHandle   handle;
	BufferHandle  bufferHandle;
	ALuint        alSource;
	ALuint        alDirectFilter;
	SoundCategory category;
	bool          active;
	bool          paused;
	bool          is3d;
	bool          looping;
	float         baseGain;
	float         pitch;
	int32_t       priority;
	Vec3          position;
	Vec3          prevPosition;
	Vec3          velocity;
	bool          hasPrevPosition;
	bool          hasExplicitVelocity;
	float         targetOcclusion;
	float         targetObstruction;
	float         smoothedOcclusion;
	float         smoothedObstruction;
	AudioLodTier  lodTier;
	uint64_t      birthTick;

	VoiceSlot()
		: handle(INVALID_VOICE_HANDLE)
		, bufferHandle(INVALID_BUFFER_HANDLE)
		, alSource(0)
		, alDirectFilter(0)
		, category(SC_ambient)
		, active(false)
		, paused(false)
		, is3d(false)
		, looping(false)
		, baseGain(1.0f)
		, pitch(1.0f)
		, priority(0)
		, hasPrevPosition(false)
		, hasExplicitVelocity(false)
		, targetOcclusion(0.0f)
		, targetObstruction(0.0f)
		, smoothedOcclusion(0.0f)
		, smoothedObstruction(0.0f)
		, lodTier(ALT_full)
		, birthTick(0)
	{}
};

} // anonymous namespace

// ----------------------------------------------------------------------
// Default constructors
// ----------------------------------------------------------------------

AudioLodConfig::AudioLodConfig()
	: enabled(false)
	, fullDistanceMeters(25.0f)
	, cullDistanceMeters(100.0f)
	, maxFullVoices(32u)
	, maxReducedVoices(64u)
	, highPriorityOverride(10)
	, exemptNon3d(true)
{}

AudioLodResult::AudioLodResult()
	: tier(ALT_full)
	, distanceMeters(0.0f)
	, budgetCulled(false)
	, priorityOverride(false)
{}

AudioVariationConfig::AudioVariationConfig()
	: enabled(false)
	, seed(0x9E3779B9u)
	, maxPitchVariation(0.04f)
	, maxVolumeDbVariation(1.5f)
{}

AudioCueVariation::AudioCueVariation()
	: pitchFactor(1.0f)
	, volumeDb(0.0f)
	, volumeGain(1.0f)
{}

AudioBackendConfig::AudioBackendConfig()
	: outputSampleRateHz(48000)
	, maxVoices(256)
	, enableHrtf(true)
	, enableEfxReverb(true)
	, enableSteamAudio(true)
	, enableDoppler(true)
	, speedOfSound(343.3f)
	, dopplerFactor(1.0f)
	, dopplerMaxSpeed(120.0f)
	, teleportDistanceThreshold(25.0f)
	, reverbCrossfadeSeconds(0.65f)
	, openAlDllPath(NULL)
	, steamAudioDllPath(NULL)
{}

VoicePlayDesc::VoicePlayDesc()
	: buffer(INVALID_BUFFER_HANDLE)
	, category(SC_item)
	, is3d(true)
	, looping(false)
	, gain(1.0f)
	, pitch(1.0f)
	, minDistance(2.0f)
	, maxDistance(80.0f)
	, rolloffFactor(1.0f)
	, priority(0)
	, hasExplicitVelocity(false)
{}

// ----------------------------------------------------------------------
// Private implementation
// ----------------------------------------------------------------------

struct AudioNextGenBackend::Impl
{
	AudioBackendConfig config;
	OpenAlDispatch     al;
	SteamAudioDispatch steam;

	ALCdevice *  device;
	ALCcontext * context;

	// Dual EFX reverb aux slots for click-free interior room crossfade
	ALuint          reverbEffectA;
	ALuint          reverbEffectB;
	ALuint          reverbSlotA;
	ALuint          reverbSlotB;
	bool            slotAIsTarget;
	float           reverbBlend; // 0 => old, 1 => target
	RoomType        currentRoomType;
	EaxReverbPreset currentReverbPreset;
	bool            hasCustomReverbPreset;

	bool     initialized;
	float    masterVolume;
	uint64_t tickCounter;
	uint32_t nextBufferHandle;
	uint32_t nextVoiceHandle;
	uint32_t stolenVoicesTotal;
	uint32_t lodCulledVoicesTotal;
	uint32_t nextVariationCueIndex;

	Vec3 listenerPos;
	Vec3 listenerPrevPos;
	Vec3 listenerFwd;
	Vec3 listenerUp;
	Vec3 listenerVel;
	bool listenerHasPrev;
	bool steamSceneDirty;

	std::map<BufferHandle, ALuint> buffers;
	std::vector<VoiceSlot>         voices;
	CategoryBus                    buses[SC_count];
	std::vector<SidechainRule>     sidechainRules;

	OcclusionRayCastFn occlusionFn;
	void *             occlusionUserData;
	WaterQueryFn       waterFn;
	void *             waterUserData;
	WaterAmbienceState waterState;

	Impl()
		: device(NULL)
		, context(NULL)
		, reverbEffectA(0)
		, reverbEffectB(0)
		, reverbSlotA(0)
		, reverbSlotB(0)
		, slotAIsTarget(true)
		, reverbBlend(1.0f)
		, currentRoomType(RT_generic)
		, currentReverbPreset(kRoomPresets[RT_generic])
		, hasCustomReverbPreset(false)
		, initialized(false)
		, masterVolume(1.0f)
		, tickCounter(0)
		, nextBufferHandle(1)
		, nextVoiceHandle(1)
		, stolenVoicesTotal(0)
		, lodCulledVoicesTotal(0)
		, nextVariationCueIndex(0)
		, listenerFwd(0.0f, 0.0f, 1.0f)
		, listenerUp(0.0f, 1.0f, 0.0f)
		, listenerHasPrev(false)
		, steamSceneDirty(false)
		, occlusionFn(NULL)
		, occlusionUserData(NULL)
		, waterFn(NULL)
		, waterUserData(NULL)
	{
		waterState.waterAmbienceVolume  = 0.0f;
		waterState.submersionFactor     = 0.0f;
		waterState.recommendedLowpassHz = 20000.0f;
		waterState.underwaterActive     = false;
	}

	VoiceSlot * findVoice(VoiceHandle h)
	{
		if (h == INVALID_VOICE_HANDLE)
			return NULL;
		for (size_t i = 0; i < voices.size(); ++i)
		{
			if (voices[i].active && voices[i].handle == h)
				return &voices[i];
		}
		return NULL;
	}

	const VoiceSlot * findVoiceConst(VoiceHandle h) const
	{
		if (h == INVALID_VOICE_HANDLE)
			return NULL;
		for (size_t i = 0; i < voices.size(); ++i)
		{
			if (voices[i].active && voices[i].handle == h)
				return &voices[i];
		}
		return NULL;
	}

	void applyVoiceFilter(VoiceSlot & v)
	{
		if (!al.hasEfx || !v.alDirectFilter || !v.alSource)
			return;

		// Combine occlusion (blocked direct path), obstruction (partial block),
		// and listener underwater submersion low-pass damping.
		const float occ = clampf(v.smoothedOcclusion, 0.0f, 1.0f);
		const float obs = clampf(v.smoothedObstruction, 0.0f, 1.0f);
		const float sub = (v.category == SC_userInterface || v.category == SC_voiceover)
			? 0.0f
			: clampf(waterState.submersionFactor, 0.0f, 1.0f);

		const float combinedBlock = clampf(occ * 0.85f + obs * 0.45f, 0.0f, 1.0f);
		const float gain   = lerpf(1.0f, 0.22f, occ) * lerpf(1.0f, 0.65f, obs) * lerpf(1.0f, 0.72f, sub);
		const float gainHF = lerpf(1.0f, 0.08f, combinedBlock) * lerpf(1.0f, 0.06f, sub);

		al.alFilteri(v.alDirectFilter, kAL_FILTER_TYPE, kAL_FILTER_LOWPASS);
		al.alFilterf(v.alDirectFilter, kAL_LOWPASS_GAIN, clampf(gain, 0.01f, 1.0f));
		al.alFilterf(v.alDirectFilter, kAL_LOWPASS_GAINHF, clampf(gainHF, 0.01f, 1.0f));
		al.alSourcei(v.alSource, kAL_DIRECT_FILTER, static_cast<ALint>(v.alDirectFilter));
	}

	void bindReverbSends(VoiceSlot & v)
	{
		if (!al.hasEfx || !v.alSource)
			return;
		if (v.is3d && config.enableEfxReverb)
		{
			al.alSource3i(v.alSource, kAL_AUXILIARY_SEND_FILTER, static_cast<ALint>(reverbSlotA), 0, kAL_NONE);
			al.alSource3i(v.alSource, kAL_AUXILIARY_SEND_FILTER, static_cast<ALint>(reverbSlotB), 1, kAL_NONE);
		}
		else
		{
			al.alSource3i(v.alSource, kAL_AUXILIARY_SEND_FILTER, 0, 0, kAL_NONE);
			al.alSource3i(v.alSource, kAL_AUXILIARY_SEND_FILTER, 0, 1, kAL_NONE);
		}
	}

	void beginReverbCrossfade(const EaxReverbPreset & preset)
	{
		if (!initialized || !al.hasEfx)
			return;
		// Flip target aux slot and load the new preset there for smooth crossfade
		slotAIsTarget = !slotAIsTarget;
		const ALuint targetEffect = slotAIsTarget ? reverbEffectA : reverbEffectB;
		const ALuint targetSlot   = slotAIsTarget ? reverbSlotA   : reverbSlotB;
		applyEaxPreset(al, targetEffect, preset);
		al.alAuxiliaryEffectSloti(targetSlot, kAL_EFFECTSLOT_EFFECT, static_cast<ALint>(targetEffect));
		reverbBlend = 0.0f;
	}

	void releaseVoice(VoiceSlot & v)
	{
		if (v.alSource)
		{
			al.alSourceStop(v.alSource);
			al.alSourcei(v.alSource, kAL_BUFFER, 0);
			if (al.hasEfx)
			{
				al.alSourcei(v.alSource, kAL_DIRECT_FILTER, kAL_NONE);
				al.alSource3i(v.alSource, kAL_AUXILIARY_SEND_FILTER, 0, 0, kAL_NONE);
				al.alSource3i(v.alSource, kAL_AUXILIARY_SEND_FILTER, 0, 1, kAL_NONE);
			}
		}
		v.active = false;
		v.paused = false;
		v.handle = INVALID_VOICE_HANDLE;
		v.bufferHandle = INVALID_BUFFER_HANDLE;
		v.hasPrevPosition = false;
		v.hasExplicitVelocity = false;
		v.targetOcclusion = 0.0f;
		v.targetObstruction = 0.0f;
		v.smoothedOcclusion = 0.0f;
		v.smoothedObstruction = 0.0f;
	}
};

// ----------------------------------------------------------------------
// Public API
// ----------------------------------------------------------------------

AudioNextGenBackend::AudioNextGenBackend()
	: m_impl(new Impl())
{
	installDefaultSidechainRules();
}

AudioNextGenBackend::~AudioNextGenBackend()
{
	shutdown();
	delete m_impl;
	m_impl = NULL;
}

bool AudioNextGenBackend::initialize(const AudioBackendConfig & config)
{
	if (m_impl->initialized)
		shutdown();

	m_impl->config = config;
	if (m_impl->config.outputSampleRateHz == 0)
		m_impl->config.outputSampleRateHz = 48000;
	static const uint32_t kMaxVoicesCap = 4096u;
	if (m_impl->config.maxVoices == 0)
		m_impl->config.maxVoices = 256u;
	if (m_impl->config.maxVoices > kMaxVoicesCap)
		m_impl->config.maxVoices = kMaxVoicesCap;
	if (!isFinitef(m_impl->config.dopplerFactor) || m_impl->config.dopplerFactor < 0.0f)
		m_impl->config.dopplerFactor = 1.0f;
	if (!isFinitef(m_impl->config.speedOfSound) || m_impl->config.speedOfSound <= 0.0f)
		m_impl->config.speedOfSound = 343.3f;
	if (!isFinitef(m_impl->config.dopplerMaxSpeed) || m_impl->config.dopplerMaxSpeed < 0.0f)
		m_impl->config.dopplerMaxSpeed = 120.0f;
	if (m_impl->config.dopplerMaxSpeed >= m_impl->config.speedOfSound)
		m_impl->config.dopplerMaxSpeed = m_impl->config.speedOfSound * 0.99f;

	// Sanitize Wave 5.1 Audio LOD & variation configs (both disabled by default)
	if (!isFinitef(m_impl->config.lodConfig.fullDistanceMeters) || m_impl->config.lodConfig.fullDistanceMeters < 0.0f)
		m_impl->config.lodConfig.fullDistanceMeters = 25.0f;
	if (!isFinitef(m_impl->config.lodConfig.cullDistanceMeters) ||
	    m_impl->config.lodConfig.cullDistanceMeters < m_impl->config.lodConfig.fullDistanceMeters)
		m_impl->config.lodConfig.cullDistanceMeters =
			(100.0f > m_impl->config.lodConfig.fullDistanceMeters) ? 100.0f : m_impl->config.lodConfig.fullDistanceMeters;
	m_impl->config.variationConfig.maxPitchVariation =
		clampf(m_impl->config.variationConfig.maxPitchVariation, 0.0f, 0.04f);
	m_impl->config.variationConfig.maxVolumeDbVariation =
		clampf(m_impl->config.variationConfig.maxVolumeDbVariation, 0.0f, 1.5f);
	m_impl->lodCulledVoicesTotal  = 0u;
	m_impl->nextVariationCueIndex = 0u;

	if (!m_impl->al.load(config.openAlDllPath))
		return false;

	m_impl->device = m_impl->al.alcOpenDevice(NULL);
	if (!m_impl->device)
	{
		m_impl->al.lib.close();
		m_impl->al.loaded = false;
		return false;
	}

	ALint attrs[16];
	int n = 0;
	attrs[n++] = kALC_FREQUENCY;
	attrs[n++] = static_cast<ALint>(m_impl->config.outputSampleRateHz);
	attrs[n++] = kALC_MONO_SOURCES;
	attrs[n++] = static_cast<ALint>(m_impl->config.maxVoices);
	attrs[n++] = kALC_STEREO_SOURCES;
	attrs[n++] = 32;
	if (config.enableHrtf && m_impl->al.alcIsExtensionPresent(m_impl->device, "ALC_SOFT_HRTF"))
	{
		attrs[n++] = kALC_HRTF_SOFT;
		attrs[n++] = kAL_TRUE;
	}
	attrs[n++] = 0;

	m_impl->context = m_impl->al.alcCreateContext(m_impl->device, attrs);
	if (!m_impl->context || !m_impl->al.alcMakeContextCurrent(m_impl->context))
	{
		if (m_impl->context)
			m_impl->al.alcDestroyContext(m_impl->context);
		m_impl->al.alcCloseDevice(m_impl->device);
		m_impl->context = NULL;
		m_impl->device = NULL;
		m_impl->al.lib.close();
		m_impl->al.loaded = false;
		return false;
	}

	// Probe capabilities
	m_impl->al.hasFloat32 = (m_impl->al.alIsExtensionPresent("AL_EXT_FLOAT32") != 0);
	if (m_impl->al.alcIsExtensionPresent(m_impl->device, "ALC_SOFT_HRTF"))
	{
		ALint hrtfStatus = 0;
		m_impl->al.alcGetIntegerv(m_impl->device, kALC_HRTF_STATUS_SOFT, 1, &hrtfStatus);
		m_impl->al.hasHrtf = (hrtfStatus != 0);
	}
	if (config.enableEfxReverb)
		m_impl->al.loadEfx(m_impl->device);

	// Distance & Doppler setup
	m_impl->al.alDistanceModel(kAL_INVERSE_DISTANCE_CLAMPED);
	m_impl->al.alSpeedOfSound(m_impl->config.speedOfSound);
	m_impl->al.alDopplerFactor(m_impl->config.enableDoppler ? m_impl->config.dopplerFactor : 0.0f);

	// Create dual EFX reverb aux slots for smooth interior transitions
	if (m_impl->al.hasEfx)
	{
		m_impl->al.alGenEffects(1, &m_impl->reverbEffectA);
		m_impl->al.alGenEffects(1, &m_impl->reverbEffectB);
		m_impl->al.alGenAuxiliaryEffectSlots(1, &m_impl->reverbSlotA);
		m_impl->al.alGenAuxiliaryEffectSlots(1, &m_impl->reverbSlotB);

		applyEaxPreset(m_impl->al, m_impl->reverbEffectA, m_impl->currentReverbPreset);
		applyEaxPreset(m_impl->al, m_impl->reverbEffectB, m_impl->currentReverbPreset);
		m_impl->al.alAuxiliaryEffectSloti(m_impl->reverbSlotA, kAL_EFFECTSLOT_EFFECT, static_cast<ALint>(m_impl->reverbEffectA));
		m_impl->al.alAuxiliaryEffectSloti(m_impl->reverbSlotB, kAL_EFFECTSLOT_EFFECT, static_cast<ALint>(m_impl->reverbEffectB));
		m_impl->al.alAuxiliaryEffectSlotf(m_impl->reverbSlotA, kAL_EFFECTSLOT_GAIN, 1.0f);
		m_impl->al.alAuxiliaryEffectSlotf(m_impl->reverbSlotB, kAL_EFFECTSLOT_GAIN, 0.0f);
	}

	// Pre-allocate voice pool up to maxVoices (OpenAL Soft happily supports 256+)
	m_impl->voices.resize(m_impl->config.maxVoices);
	for (size_t i = 0; i < m_impl->voices.size(); ++i)
	{
		ALuint src = 0;
		m_impl->al.alGenSources(1, &src);
		m_impl->voices[i].alSource = src;
		if (m_impl->al.hasEfx && src)
		{
			ALuint flt = 0;
			m_impl->al.alGenFilters(1, &flt);
			m_impl->voices[i].alDirectFilter = flt;
		}
	}

	// Optional Steam Audio (phonon.dll) dynamic load
	if (config.enableSteamAudio)
		m_impl->steam.load(config.steamAudioDllPath);

	m_impl->initialized = true;
	return true;
}

void AudioNextGenBackend::shutdown()
{
	if (!m_impl)
		return;

	if (m_impl->initialized)
	{
		for (size_t i = 0; i < m_impl->voices.size(); ++i)
		{
			VoiceSlot & v = m_impl->voices[i];
			if (v.alSource)
			{
				m_impl->al.alSourceStop(v.alSource);
				m_impl->al.alSourcei(v.alSource, kAL_BUFFER, 0);
				m_impl->al.alDeleteSources(1, &v.alSource);
				v.alSource = 0;
			}
			if (v.alDirectFilter && m_impl->al.hasEfx)
			{
				m_impl->al.alDeleteFilters(1, &v.alDirectFilter);
				v.alDirectFilter = 0;
			}
		}
		m_impl->voices.clear();

		for (std::map<BufferHandle, ALuint>::iterator it = m_impl->buffers.begin();
		     it != m_impl->buffers.end(); ++it)
		{
			if (it->second)
				m_impl->al.alDeleteBuffers(1, &it->second);
		}
		m_impl->buffers.clear();

		if (m_impl->al.hasEfx)
		{
			if (m_impl->reverbSlotA)   m_impl->al.alDeleteAuxiliaryEffectSlots(1, &m_impl->reverbSlotA);
			if (m_impl->reverbSlotB)   m_impl->al.alDeleteAuxiliaryEffectSlots(1, &m_impl->reverbSlotB);
			if (m_impl->reverbEffectA) m_impl->al.alDeleteEffects(1, &m_impl->reverbEffectA);
			if (m_impl->reverbEffectB) m_impl->al.alDeleteEffects(1, &m_impl->reverbEffectB);
			m_impl->reverbSlotA = m_impl->reverbSlotB = 0;
			m_impl->reverbEffectA = m_impl->reverbEffectB = 0;
		}

		m_impl->al.alcMakeContextCurrent(NULL);
		if (m_impl->context)
		{
			m_impl->al.alcDestroyContext(m_impl->context);
			m_impl->context = NULL;
		}
		if (m_impl->device)
		{
			m_impl->al.alcCloseDevice(m_impl->device);
			m_impl->device = NULL;
		}
	}

	m_impl->steam.unload();
	m_impl->al.lib.close();
	m_impl->al.loaded = false;
	m_impl->al.hasEfx = false;
	m_impl->al.hasHrtf = false;
	m_impl->initialized = false;
}

bool AudioNextGenBackend::isInitialized() const
{
	return m_impl->initialized;
}

void AudioNextGenBackend::update(float dtSeconds)
{
	if (!m_impl->initialized)
		return;

	const float dt = isFinitef(dtSeconds) ? clampf(dtSeconds, 0.0f, 0.25f) : 0.0f;
	++m_impl->tickCounter;

	// 1. Update water proximity ambience (replaces commented-out computeWaterVolume)
	if (m_impl->waterFn)
	{
		const WaterQueryResult wq = m_impl->waterFn(m_impl->listenerPos, m_impl->waterUserData);
		if (wq.valid)
		{
			const float frac = isFinitef(wq.localWaterFraction)
				? clampf(wq.localWaterFraction, 0.0f, 1.0f)
				: 0.0f;
			const float shoreAtten = isFinitef(wq.distanceToShore)
				? clampf(1.0f - wq.distanceToShore / 48.0f, 0.0f, 1.0f)
				: 0.0f;
			const float targetWaterVol = clampf(frac * shoreAtten, 0.0f, 1.0f);
			const float targetSub = wq.listenerSubmerged ? 1.0f : 0.0f;

			m_impl->waterState.waterAmbienceVolume = smoothStep(
				m_impl->waterState.waterAmbienceVolume, targetWaterVol, dt, 0.35f);
			m_impl->waterState.submersionFactor = smoothStep(
				m_impl->waterState.submersionFactor, targetSub, dt, 0.12f);
			m_impl->waterState.underwaterActive = (m_impl->waterState.submersionFactor > 0.5f);
			m_impl->waterState.recommendedLowpassHz = lerpf(20000.0f, 650.0f, m_impl->waterState.submersionFactor);
		}
	}

	// 2. Smooth interior EAX reverb crossfade
	if (m_impl->al.hasEfx && m_impl->reverbBlend < 1.0f)
	{
		const float fadeTime = (m_impl->config.reverbCrossfadeSeconds > 0.05f)
			? m_impl->config.reverbCrossfadeSeconds
			: 0.05f;
		m_impl->reverbBlend = clampf(m_impl->reverbBlend + dt / fadeTime, 0.0f, 1.0f);

		const float targetGain = m_impl->reverbBlend;
		const float oldGain    = 1.0f - m_impl->reverbBlend;
		m_impl->al.alAuxiliaryEffectSlotf(m_impl->reverbSlotA, kAL_EFFECTSLOT_GAIN,
			m_impl->slotAIsTarget ? targetGain : oldGain);
		m_impl->al.alAuxiliaryEffectSlotf(m_impl->reverbSlotB, kAL_EFFECTSLOT_GAIN,
			m_impl->slotAIsTarget ? oldGain : targetGain);
	}

	// 3. Reclaim finished voices and count active voices per category
	for (int c = 0; c < SC_count; ++c)
		m_impl->buses[c].activeVoiceCount = 0;

	for (size_t i = 0; i < m_impl->voices.size(); ++i)
	{
		VoiceSlot & v = m_impl->voices[i];
		if (!v.active)
			continue;

		ALint state = 0;
		m_impl->al.alGetSourcei(v.alSource, kAL_SOURCE_STATE, &state);
		if (!v.paused && state != kAL_PLAYING && state != kAL_PAUSED)
		{
			m_impl->releaseVoice(v);
			continue;
		}
		if (v.category >= 0 && v.category < SC_count)
			++m_impl->buses[v.category].activeVoiceCount;
	}

	// 4. Update sidechain ducking matrix
	float targetDuck[SC_count];
	float attackTime[SC_count];
	float releaseTime[SC_count];
	for (int c = 0; c < SC_count; ++c)
	{
		targetDuck[c]  = 1.0f;
		attackTime[c]  = 0.08f;
		releaseTime[c] = 0.45f;
	}
	for (size_t r = 0; r < m_impl->sidechainRules.size(); ++r)
	{
		const SidechainRule & rule = m_impl->sidechainRules[r];
		if (rule.triggerCategory < 0 || rule.triggerCategory >= SC_count ||
		    rule.targetCategory  < 0 || rule.targetCategory  >= SC_count)
			continue;
		if (m_impl->buses[rule.triggerCategory].activeVoiceCount > 0)
		{
			if (rule.duckGain < targetDuck[rule.targetCategory])
			{
				targetDuck[rule.targetCategory] = clampf(rule.duckGain, 0.0f, 1.0f);
				attackTime[rule.targetCategory] = rule.attackSeconds;
			}
		}
		else
		{
			releaseTime[rule.targetCategory] = rule.releaseSeconds;
		}
	}
	for (int c = 0; c < SC_count; ++c)
	{
		CategoryBus & bus = m_impl->buses[c];
		const float tc = (targetDuck[c] < bus.duckGain) ? attackTime[c] : releaseTime[c];
		bus.duckGain = smoothStep(bus.duckGain, targetDuck[c], dt, tc);
		bus.effectiveGain = bus.muted ? 0.0f : clampf(m_impl->masterVolume * bus.userGain * bus.duckGain, 0.0f, 4.0f);
	}

	// 5. Update active voices: Doppler, LOD, geometric occlusion, bus gain, filters
	uint32_t lodOrdinal = 0u;
	for (size_t i = 0; i < m_impl->voices.size(); ++i)
	{
		VoiceSlot & v = m_impl->voices[i];
		if (!v.active)
			continue;

		const float busGain = (v.category >= 0 && v.category < SC_count)
			? m_impl->buses[v.category].effectiveGain
			: m_impl->masterVolume;
		m_impl->al.alSourcef(v.alSource, kAL_GAIN, clampf(v.baseGain * busGain, 0.0f, 4.0f));

		if (v.is3d)
		{
			if (m_impl->config.lodConfig.enabled)
			{
				const float distSq = vecDistSq(v.position, m_impl->listenerPos);
				const float dist = (isFinitef(distSq) && distSq >= 0.0f)
					? std::sqrt(distSq)
					: std::numeric_limits<float>::quiet_NaN();
				const AudioLodResult lod = evaluateAudioLod(
					m_impl->config.lodConfig, dist, v.priority, lodOrdinal, true);
				v.lodTier = lod.tier;
				++lodOrdinal;
			}
			else
			{
				v.lodTier = ALT_full;
			}

			if (m_impl->config.enableDoppler && !v.hasExplicitVelocity && v.hasPrevPosition && dt > 0.0001f)
			{
				v.velocity = computeClampedDopplerVelocity(
					v.position, v.prevPosition, dt,
					m_impl->config.teleportDistanceThreshold,
					m_impl->config.dopplerMaxSpeed);
				const Vec3 alVel = swgToOpenAl(v.velocity);
				m_impl->al.alSource3f(v.alSource, kAL_VELOCITY, alVel.x, alVel.y, alVel.z);
			}
			v.prevPosition = v.position;
			v.hasPrevPosition = true;

			if (m_impl->occlusionFn && (!m_impl->config.lodConfig.enabled || v.lodTier == ALT_full))
			{
				OcclusionRayHit hit;
				std::memset(&hit, 0, sizeof(hit));
				if (m_impl->occlusionFn(m_impl->listenerPos, v.position, m_impl->occlusionUserData, hit))
				{
					const float wallFactor = clampf(
						static_cast<float>(hit.hitCount) * 0.35f + hit.cumulativeThickness * 0.12f,
						0.0f, 1.0f);
					const float absorption = clampf(hit.averageAbsorption, 0.15f, 1.0f);
					v.targetOcclusion = (hit.portalPathBlocked || hit.directLineBlocked)
						? clampf(wallFactor * absorption, 0.0f, 1.0f)
						: 0.0f;
					v.targetObstruction = (!hit.portalPathBlocked && hit.directLineBlocked)
						? clampf(0.5f * absorption + wallFactor * 0.3f, 0.0f, 1.0f)
						: 0.0f;
				}
			}

			v.smoothedOcclusion   = smoothStep(v.smoothedOcclusion, v.targetOcclusion, dt, 0.09f);
			v.smoothedObstruction = smoothStep(v.smoothedObstruction, v.targetObstruction, dt, 0.09f);
			m_impl->applyVoiceFilter(v);
		}
	}

	// 6. Commit optional Steam Audio scene updates
	if (m_impl->steam.loaded && m_impl->steamSceneDirty && m_impl->steam.scene && m_impl->steam.iplSceneCommit)
	{
		m_impl->steam.iplSceneCommit(m_impl->steam.scene);
		m_impl->steamSceneDirty = false;
	}
}

void AudioNextGenBackend::setListenerTransform(
	const Vec3 & position,
	const Vec3 & forward,
	const Vec3 & up,
	float        dtSeconds)
{
	if (!isFiniteVec3(position))
		return;

	Vec3 safeFwd = m_impl->listenerFwd;
	Vec3 safeUp  = m_impl->listenerUp;
	if (isValidOrientation(forward, up))
	{
		safeFwd = forward;
		safeUp  = up;
	}
	m_impl->listenerFwd = safeFwd;
	m_impl->listenerUp  = safeUp;

	if (m_impl->config.enableDoppler && m_impl->listenerHasPrev && isFinitef(dtSeconds) && dtSeconds > 0.0001f)
	{
		m_impl->listenerVel = computeClampedDopplerVelocity(
			position, m_impl->listenerPos, dtSeconds,
			m_impl->config.teleportDistanceThreshold,
			m_impl->config.dopplerMaxSpeed);
	}
	else
	{
		m_impl->listenerVel = Vec3(0.0f, 0.0f, 0.0f);
	}

	m_impl->listenerPrevPos = m_impl->listenerPos;
	m_impl->listenerPos     = position;
	m_impl->listenerHasPrev = true;

	if (!m_impl->initialized)
		return;

	const Vec3 p = swgToOpenAl(position);
	const Vec3 f = swgToOpenAl(safeFwd);
	const Vec3 u = swgToOpenAl(safeUp);
	const Vec3 v = swgToOpenAl(m_impl->listenerVel);

	const float orientation[6] = { f.x, f.y, f.z, u.x, u.y, u.z };
	m_impl->al.alListener3f(kAL_POSITION, p.x, p.y, p.z);
	m_impl->al.alListener3f(kAL_VELOCITY, v.x, v.y, v.z);
	m_impl->al.alListenerfv(kAL_ORIENTATION, orientation);
}

void AudioNextGenBackend::setMasterVolume(float linearGain)
{
	m_impl->masterVolume = clampf(linearGain, 0.0f, 2.0f);
	if (m_impl->initialized)
		m_impl->al.alListenerf(kAL_GAIN, m_impl->masterVolume);
}

float AudioNextGenBackend::getMasterVolume() const
{
	return m_impl->masterVolume;
}

void AudioNextGenBackend::setCategoryVolume(SoundCategory category, float linearGain)
{
	if (category >= 0 && category < SC_count)
		m_impl->buses[category].userGain = clampf(linearGain, 0.0f, 2.0f);
}

float AudioNextGenBackend::getCategoryVolume(SoundCategory category) const
{
	return (category >= 0 && category < SC_count) ? m_impl->buses[category].userGain : 0.0f;
}

void AudioNextGenBackend::setCategoryMuted(SoundCategory category, bool muted)
{
	if (category >= 0 && category < SC_count)
		m_impl->buses[category].muted = muted;
}

bool AudioNextGenBackend::isCategoryMuted(SoundCategory category) const
{
	return (category >= 0 && category < SC_count) ? m_impl->buses[category].muted : true;
}

float AudioNextGenBackend::getEffectiveCategoryGain(SoundCategory category) const
{
	return (category >= 0 && category < SC_count) ? m_impl->buses[category].effectiveGain : 0.0f;
}

void AudioNextGenBackend::clearSidechainRules()
{
	m_impl->sidechainRules.clear();
}

void AudioNextGenBackend::addSidechainRule(const SidechainRule & rule)
{
	m_impl->sidechainRules.push_back(rule);
}

void AudioNextGenBackend::installDefaultSidechainRules()
{
	m_impl->sidechainRules.clear();

	SidechainRule r;
	// Voiceover ducks music and ambient beds
	r.triggerCategory = SC_voiceover;
	r.attackSeconds   = 0.08f;
	r.releaseSeconds  = 0.55f;

	r.targetCategory = SC_backGroundMusic; r.duckGain = 0.28f; addSidechainRule(r);
	r.targetCategory = SC_combatMusic;     r.duckGain = 0.35f; addSidechainRule(r);
	r.targetCategory = SC_playerMusic;     r.duckGain = 0.45f; addSidechainRule(r);
	r.targetCategory = SC_ambient;         r.duckGain = 0.55f; addSidechainRule(r);
	r.targetCategory = SC_machine;         r.duckGain = 0.65f; addSidechainRule(r);

	// Explosions briefly duck background music for cinematic punch
	r.triggerCategory = SC_explosion;
	r.targetCategory  = SC_backGroundMusic;
	r.duckGain        = 0.60f;
	r.attackSeconds   = 0.03f;
	r.releaseSeconds  = 0.80f;
	addSidechainRule(r);
}

void AudioNextGenBackend::setRoomType(RoomType roomType)
{
	if (roomType < 0 || roomType >= RT_notSupported)
		roomType = RT_generic;
	if (roomType == m_impl->currentRoomType && !m_impl->hasCustomReverbPreset)
		return;

	m_impl->currentRoomType = roomType;
	m_impl->currentReverbPreset = getEaxReverbPreset(roomType);
	m_impl->hasCustomReverbPreset = false;
	m_impl->beginReverbCrossfade(m_impl->currentReverbPreset);
}

void AudioNextGenBackend::setRoomPreset(RoomType roomType, const EaxReverbPreset & customPreset)
{
	if (roomType < 0 || roomType >= RT_notSupported)
		roomType = RT_generic;
	if (roomType == m_impl->currentRoomType &&
	    m_impl->hasCustomReverbPreset &&
	    presetsNearlyEqual(m_impl->currentReverbPreset, customPreset))
		return;

	m_impl->currentRoomType = roomType;
	m_impl->currentReverbPreset = customPreset;
	m_impl->hasCustomReverbPreset = true;
	m_impl->beginReverbCrossfade(m_impl->currentReverbPreset);
}

RoomType AudioNextGenBackend::getRoomType() const
{
	return m_impl->currentRoomType;
}

const EaxReverbPreset & AudioNextGenBackend::getActiveEaxReverbPreset() const
{
	return m_impl->currentReverbPreset;
}

const EaxReverbPreset & AudioNextGenBackend::getEaxReverbPreset(RoomType roomType)
{
	if (roomType < 0 || roomType >= RT_notSupported)
		return kRoomPresets[RT_generic];
	return kRoomPresets[roomType];
}

void AudioNextGenBackend::setOcclusionCallback(OcclusionRayCastFn fn, void * userData)
{
	m_impl->occlusionFn       = fn;
	m_impl->occlusionUserData = userData;
}

void AudioNextGenBackend::setWaterQueryCallback(WaterQueryFn fn, void * userData)
{
	m_impl->waterFn       = fn;
	m_impl->waterUserData = userData;
}

const WaterAmbienceState & AudioNextGenBackend::getWaterAmbienceState() const
{
	return m_impl->waterState;
}

BufferHandle AudioNextGenBackend::createBuffer(const SampleBufferDesc & desc)
{
	if (!m_impl->initialized || !desc.data || desc.byteSize == 0 || desc.sampleRateHz == 0)
		return INVALID_BUFFER_HANDLE;

	const ALenum fmt = toOpenAlFormat(desc.format, m_impl->al.hasFloat32);
	if (fmt == 0)
		return INVALID_BUFFER_HANDLE;

	ALuint buf = 0;
	m_impl->al.alGenBuffers(1, &buf);
	if (!buf)
		return INVALID_BUFFER_HANDLE;

	m_impl->al.alBufferData(
		buf,
		fmt,
		desc.data,
		static_cast<ALsizei>(desc.byteSize),
		static_cast<ALsizei>(desc.sampleRateHz));

	if (m_impl->al.alGetError() != 0)
	{
		m_impl->al.alDeleteBuffers(1, &buf);
		return INVALID_BUFFER_HANDLE;
	}

	const BufferHandle handle = m_impl->nextBufferHandle++;
	m_impl->buffers[handle] = buf;
	return handle;
}

void AudioNextGenBackend::destroyBuffer(BufferHandle buffer)
{
	if (!m_impl->initialized || buffer == INVALID_BUFFER_HANDLE)
		return;
	std::map<BufferHandle, ALuint>::iterator it = m_impl->buffers.find(buffer);
	if (it == m_impl->buffers.end())
		return;

	for (size_t i = 0; i < m_impl->voices.size(); ++i)
	{
		if (m_impl->voices[i].active && m_impl->voices[i].bufferHandle == buffer)
			m_impl->releaseVoice(m_impl->voices[i]);
	}
	m_impl->al.alDeleteBuffers(1, &it->second);
	m_impl->buffers.erase(it);
}

VoiceHandle AudioNextGenBackend::playVoice(const VoicePlayDesc & desc)
{
	if (!m_impl->initialized || desc.buffer == INVALID_BUFFER_HANDLE)
		return INVALID_VOICE_HANDLE;

	std::map<BufferHandle, ALuint>::const_iterator bit = m_impl->buffers.find(desc.buffer);
	if (bit == m_impl->buffers.end())
		return INVALID_VOICE_HANDLE;

	const bool posFinite = isFiniteVec3(desc.position);
	AudioLodTier initialLodTier = ALT_full;
	if (m_impl->config.lodConfig.enabled)
	{
		uint32_t activeCount = 0u;
		for (size_t i = 0; i < m_impl->voices.size(); ++i)
		{
			if (m_impl->voices[i].active)
				++activeCount;
		}
		float dist = 0.0f;
		if (desc.is3d)
		{
			if (posFinite && isFiniteVec3(m_impl->listenerPos))
			{
				const float distSq = vecDistSq(desc.position, m_impl->listenerPos);
				dist = (isFinitef(distSq) && distSq >= 0.0f)
					? std::sqrt(distSq)
					: std::numeric_limits<float>::quiet_NaN();
			}
			else
			{
				dist = std::numeric_limits<float>::quiet_NaN();
			}
		}
		const AudioLodResult lod = evaluateAudioLod(
			m_impl->config.lodConfig, dist, desc.priority, activeCount, desc.is3d);
		if (lod.tier == ALT_culled)
		{
			++m_impl->lodCulledVoicesTotal;
			return INVALID_VOICE_HANDLE;
		}
		initialLodTier = lod.tier;
	}

	// Find free voice slot, or steal lowest-priority farthest voice
	int chosenIdx = -1;
	for (size_t i = 0; i < m_impl->voices.size(); ++i)
	{
		if (!m_impl->voices[i].active && m_impl->voices[i].alSource != 0)
		{
			chosenIdx = static_cast<int>(i);
			break;
		}
	}

	if (chosenIdx < 0)
	{
		int32_t worstPriority = desc.priority;
		float   worstDistSq   = -1.0f;
		for (size_t i = 0; i < m_impl->voices.size(); ++i)
		{
			const VoiceSlot & cand = m_impl->voices[i];
			if (!cand.active || cand.alSource == 0)
				continue;
			const float dSq = cand.is3d ? vecDistSq(cand.position, m_impl->listenerPos) : 0.0f;
			if (cand.priority < worstPriority || (cand.priority == worstPriority && dSq > worstDistSq))
			{
				worstPriority = cand.priority;
				worstDistSq   = dSq;
				chosenIdx     = static_cast<int>(i);
			}
		}
		if (chosenIdx < 0)
			return INVALID_VOICE_HANDLE;
		m_impl->releaseVoice(m_impl->voices[static_cast<size_t>(chosenIdx)]);
		++m_impl->stolenVoicesTotal;
	}

	const bool velFinite = desc.hasExplicitVelocity && isFiniteVec3(desc.velocity);
	const Vec3 safePos = (desc.is3d && posFinite) ? desc.position : Vec3(0.0f, 0.0f, 0.0f);
	const Vec3 safeVel = (desc.is3d && velFinite) ? desc.velocity : Vec3(0.0f, 0.0f, 0.0f);

	const AudioCueVariation variation = m_impl->config.variationConfig.enabled
		? computeCueVariation(m_impl->config.variationConfig, m_impl->nextVariationCueIndex++)
		: AudioCueVariation();

	VoiceSlot & v = m_impl->voices[static_cast<size_t>(chosenIdx)];
	v.handle              = m_impl->nextVoiceHandle++;
	v.bufferHandle        = desc.buffer;
	v.category            = (desc.category >= 0 && desc.category < SC_count) ? desc.category : SC_item;
	v.active              = true;
	v.paused              = false;
	v.is3d                = desc.is3d;
	v.looping             = desc.looping;
	v.baseGain            = clampf(desc.gain * variation.volumeGain, 0.0f, 4.0f);
	v.pitch               = clampf(desc.pitch * variation.pitchFactor, 0.1f, 4.0f);
	v.priority            = desc.priority;
	v.position            = safePos;
	v.prevPosition        = safePos;
	v.hasPrevPosition     = desc.is3d ? posFinite : false;
	v.hasExplicitVelocity = desc.is3d && velFinite;
	v.velocity            = safeVel;
	v.lodTier             = initialLodTier;
	v.birthTick           = m_impl->tickCounter;

	const float busGain = m_impl->buses[v.category].effectiveGain;

	m_impl->al.alSourcei(v.alSource, kAL_BUFFER, static_cast<ALint>(bit->second));
	m_impl->al.alSourcei(v.alSource, kAL_LOOPING, desc.looping ? kAL_TRUE : kAL_FALSE);
	m_impl->al.alSourcei(v.alSource, kAL_SOURCE_RELATIVE, desc.is3d ? kAL_FALSE : kAL_TRUE);
	m_impl->al.alSourcef(v.alSource, kAL_GAIN, clampf(v.baseGain * busGain, 0.0f, 4.0f));
	m_impl->al.alSourcef(v.alSource, kAL_PITCH, v.pitch);

	if (desc.is3d)
	{
		const Vec3 p = swgToOpenAl(safePos);
		const Vec3 vel = swgToOpenAl(safeVel);
		const float refDist = (isFinitef(desc.minDistance) && desc.minDistance > 0.05f) ? desc.minDistance : 0.05f;
		const float maxDist = (isFinitef(desc.maxDistance) && desc.maxDistance >= refDist) ? desc.maxDistance : (refDist + 1.0f);
		m_impl->al.alSource3f(v.alSource, kAL_POSITION, p.x, p.y, p.z);
		m_impl->al.alSource3f(v.alSource, kAL_VELOCITY, vel.x, vel.y, vel.z);
		m_impl->al.alSourcef(v.alSource, kAL_REFERENCE_DISTANCE, refDist);
		m_impl->al.alSourcef(v.alSource, kAL_MAX_DISTANCE, maxDist);
		m_impl->al.alSourcef(v.alSource, kAL_ROLLOFF_FACTOR, clampf(desc.rolloffFactor, 0.0f, 10.0f));
	}
	else
	{
		m_impl->al.alSource3f(v.alSource, kAL_POSITION, 0.0f, 0.0f, 0.0f);
		m_impl->al.alSource3f(v.alSource, kAL_VELOCITY, 0.0f, 0.0f, 0.0f);
	}

	m_impl->bindReverbSends(v);
	m_impl->applyVoiceFilter(v);
	m_impl->al.alSourcePlay(v.alSource);
	return v.handle;
}

void AudioNextGenBackend::stopVoice(VoiceHandle voice)
{
	VoiceSlot * v = m_impl->findVoice(voice);
	if (v)
		m_impl->releaseVoice(*v);
}

void AudioNextGenBackend::pauseVoice(VoiceHandle voice, bool paused)
{
	VoiceSlot * v = m_impl->findVoice(voice);
	if (!v)
		return;
	v->paused = paused;
	if (paused)
		m_impl->al.alSourcePause(v->alSource);
	else
		m_impl->al.alSourcePlay(v->alSource);
}

bool AudioNextGenBackend::isVoicePlaying(VoiceHandle voice) const
{
	const VoiceSlot * v = m_impl->findVoiceConst(voice);
	if (!v || v->paused)
		return false;
	ALint state = 0;
	m_impl->al.alGetSourcei(v->alSource, kAL_SOURCE_STATE, &state);
	return state == kAL_PLAYING;
}

void AudioNextGenBackend::setVoicePosition(VoiceHandle voice, const Vec3 & position)
{
	if (!isFiniteVec3(position))
		return;
	VoiceSlot * v = m_impl->findVoice(voice);
	if (!v || !v->is3d)
		return;
	v->position = position;
	const Vec3 p = swgToOpenAl(position);
	m_impl->al.alSource3f(v->alSource, kAL_POSITION, p.x, p.y, p.z);
}

void AudioNextGenBackend::setVoiceVelocity(VoiceHandle voice, const Vec3 & velocity)
{
	if (!isFiniteVec3(velocity))
		return;
	VoiceSlot * v = m_impl->findVoice(voice);
	if (!v || !v->is3d)
		return;
	v->hasExplicitVelocity = true;
	v->velocity = velocity;
	const Vec3 vel = swgToOpenAl(velocity);
	m_impl->al.alSource3f(v->alSource, kAL_VELOCITY, vel.x, vel.y, vel.z);
}

void AudioNextGenBackend::setVoiceGain(VoiceHandle voice, float linearGain)
{
	VoiceSlot * v = m_impl->findVoice(voice);
	if (!v)
		return;
	v->baseGain = clampf(linearGain, 0.0f, 4.0f);
	const float busGain = m_impl->buses[v->category].effectiveGain;
	m_impl->al.alSourcef(v->alSource, kAL_GAIN, clampf(v->baseGain * busGain, 0.0f, 4.0f));
}

void AudioNextGenBackend::setVoicePitch(VoiceHandle voice, float pitchRatio)
{
	VoiceSlot * v = m_impl->findVoice(voice);
	if (!v)
		return;
	v->pitch = clampf(pitchRatio, 0.1f, 4.0f);
	m_impl->al.alSourcef(v->alSource, kAL_PITCH, v->pitch);
}

void AudioNextGenBackend::setVoiceManualOcclusion(VoiceHandle voice, float occlusion, float obstruction)
{
	VoiceSlot * v = m_impl->findVoice(voice);
	if (!v)
		return;
	v->targetOcclusion   = clampf(occlusion, 0.0f, 1.0f);
	v->targetObstruction = clampf(obstruction, 0.0f, 1.0f);
}

Vec3 AudioNextGenBackend::swgToOpenAl(const Vec3 & v)
{
	// SWG is left-handed Y-up (+Z forward). OpenAL is right-handed Y-up (-Z forward).
	return Vec3(v.x, v.y, -v.z);
}

Vec3 AudioNextGenBackend::computeClampedDopplerVelocity(
	const Vec3 & currentPos,
	const Vec3 & prevPos,
	float        dtSeconds,
	float        teleportDistanceThreshold,
	float        maxSpeed)
{
	if (!isFinitef(dtSeconds) || dtSeconds <= 0.0001f)
		return Vec3(0.0f, 0.0f, 0.0f);
	if (!isFiniteVec3(currentPos) || !isFiniteVec3(prevPos))
		return Vec3(0.0f, 0.0f, 0.0f);

	const Vec3 delta(currentPos.x - prevPos.x, currentPos.y - prevPos.y, currentPos.z - prevPos.z);
	if (!isFiniteVec3(delta))
		return Vec3(0.0f, 0.0f, 0.0f);
	const float dist = vecLength(delta);
	if (!isFinitef(dist))
		return Vec3(0.0f, 0.0f, 0.0f);
	if (isFinitef(teleportDistanceThreshold) && teleportDistanceThreshold > 0.0f && dist > teleportDistanceThreshold)
		return Vec3(0.0f, 0.0f, 0.0f);

	Vec3 vel(delta.x / dtSeconds, delta.y / dtSeconds, delta.z / dtSeconds);
	if (!isFiniteVec3(vel))
		return Vec3(0.0f, 0.0f, 0.0f);
	const float speed = vecLength(vel);
	if (!isFinitef(speed))
	{
		if (isFinitef(maxSpeed) && maxSpeed > 0.0f && dist > 0.0f)
		{
			const float dirScale = maxSpeed / dist;
			const Vec3 clamped(delta.x * dirScale, delta.y * dirScale, delta.z * dirScale);
			return isFiniteVec3(clamped) ? clamped : Vec3(0.0f, 0.0f, 0.0f);
		}
		return Vec3(0.0f, 0.0f, 0.0f);
	}
	if (isFinitef(maxSpeed) && maxSpeed > 0.0f && speed > maxSpeed)
	{
		const float scale = maxSpeed / speed;
		vel.x *= scale;
		vel.y *= scale;
		vel.z *= scale;
	}
	return isFiniteVec3(vel) ? vel : Vec3(0.0f, 0.0f, 0.0f);
}

float AudioNextGenBackend::computeWaterVolumeFromChunkGrid(
	int   waterChunkCount,
	int   totalChunkCount,
	float distanceToShore,
	float fadeDistanceMeters)
{
	if (totalChunkCount <= 0 || waterChunkCount <= 0)
		return 0.0f;
	const int halfTotal = totalChunkCount / 2;
	const int clampedCount = (waterChunkCount > halfTotal && halfTotal > 0) ? halfTotal : waterChunkCount;
	const float gridRatio = (halfTotal > 0)
		? static_cast<float>(clampedCount) / static_cast<float>(halfTotal)
		: static_cast<float>(waterChunkCount) / static_cast<float>(totalChunkCount);
	if (!isFinitef(distanceToShore) || !isFinitef(fadeDistanceMeters))
		return 0.0f;
	const float distAtten = (fadeDistanceMeters > 0.0f)
		? clampf(1.0f - (distanceToShore / fadeDistanceMeters), 0.0f, 1.0f)
		: 1.0f;
	return clampf(gridRatio * distAtten, 0.0f, 1.0f);
}

AudioLodResult AudioNextGenBackend::evaluateAudioLod(
	const AudioLodConfig & config,
	float                  distanceMeters,
	int32_t                priority,
	uint32_t               activeVoiceCount,
	bool                   is3d)
{
	AudioLodResult result;
	if (!config.enabled)
	{
		result.distanceMeters = (isFinitef(distanceMeters) && distanceMeters > 0.0f) ? distanceMeters : 0.0f;
		result.tier = ALT_full;
		return result;
	}

	if (!is3d && config.exemptNon3d)
	{
		result.distanceMeters = (isFinitef(distanceMeters) && distanceMeters > 0.0f) ? distanceMeters : 0.0f;
		result.tier = ALT_full;
		return result;
	}

	const float fullDist = (isFinitef(config.fullDistanceMeters) && config.fullDistanceMeters >= 0.0f)
		? config.fullDistanceMeters
		: 25.0f;
	const float cullDist = (isFinitef(config.cullDistanceMeters) && config.cullDistanceMeters >= fullDist)
		? config.cullDistanceMeters
		: ((100.0f > fullDist) ? 100.0f : fullDist);

	AudioLodTier tier = ALT_full;
	if (isNanf(distanceMeters))
	{
		result.distanceMeters = 0.0f;
		tier = ALT_culled;
	}
	else if (!isFinitef(distanceMeters))
	{
		// +Inf => beyond cull distance; -Inf => invalid non-finite distance
		result.distanceMeters = (distanceMeters > 0.0f) ? cullDist : 0.0f;
		tier = ALT_culled;
	}
	else if (distanceMeters < 0.0f)
	{
		result.distanceMeters = 0.0f;
		tier = ALT_full;
	}
	else
	{
		result.distanceMeters = distanceMeters;
		if (distanceMeters <= fullDist)
			tier = ALT_full;
		else if (distanceMeters <= cullDist)
			tier = ALT_reduced;
		else
			tier = ALT_culled;
	}

	const uint32_t totalBudget = (config.maxReducedVoices > 0xFFFFFFFFu - config.maxFullVoices)
		? 0xFFFFFFFFu
		: (config.maxFullVoices + config.maxReducedVoices);

	if (tier == ALT_full && activeVoiceCount >= config.maxFullVoices)
		tier = ALT_reduced;
	if (tier == ALT_reduced && activeVoiceCount >= totalBudget)
	{
		tier = ALT_culled;
		result.budgetCulled = true;
	}

	if (priority >= config.highPriorityOverride && tier != ALT_full)
	{
		tier = ALT_full;
		result.budgetCulled = false;
		result.priorityOverride = true;
	}

	result.tier = tier;
	return result;
}

AudioCueVariation AudioNextGenBackend::computeCueVariation(
	const AudioVariationConfig & config,
	uint32_t                     cueIndex)
{
	AudioCueVariation result;
	if (!config.enabled)
		return result;

	static const float kHardMaxPitchVar = 0.04f; // +/-4%
	static const float kHardMaxVolDbVar = 1.5f;  // +/-1.5 dB
	static const float kMinVolGain      = 0.84139514f; // 10^(-1.5 / 20)
	static const float kMaxVolGain      = 1.18850223f; // 10^(+1.5 / 20)

	const float pitchRange = clampf(config.maxPitchVariation, 0.0f, kHardMaxPitchVar);
	const float volDbRange = clampf(config.maxVolumeDbVariation, 0.0f, kHardMaxVolDbVar);

	if (pitchRange <= 0.0f && volDbRange <= 0.0f)
		return result;

	uint32_t state = config.seed ^ (cueIndex * 0x85EBCA6Bu);
	if (state == 0u)
		state = 0x6D2B79F5u;
	(void)xorshift32Next(state); // Warm up to decorrelate adjacent cueIndex values

	const float uPitch = uint32ToSignedUnit(xorshift32Next(state));
	const float uVol   = uint32ToSignedUnit(xorshift32Next(state));

	if (pitchRange > 0.0f)
	{
		result.pitchFactor = clampf(1.0f + uPitch * pitchRange, 1.0f - pitchRange, 1.0f + pitchRange);
		result.pitchFactor = clampf(result.pitchFactor, 1.0f - kHardMaxPitchVar, 1.0f + kHardMaxPitchVar);
	}
	if (volDbRange > 0.0f)
	{
		result.volumeDb = clampf(uVol * volDbRange, -volDbRange, volDbRange);
		result.volumeDb = clampf(result.volumeDb, -kHardMaxVolDbVar, kHardMaxVolDbVar);
		const float linear = std::pow(10.0f, result.volumeDb * 0.05f);
		result.volumeGain = isFinitef(linear) ? clampf(linear, kMinVolGain, kMaxVolGain) : 1.0f;
	}

	return result;
}

bool AudioNextGenBackend::isSteamAudioAvailable() const
{
	return m_impl->steam.loaded;
}

void AudioNextGenBackend::setSteamAudioHeadRotation(const Vec3 & forward, const Vec3 & up)
{
	m_impl->listenerFwd = forward;
	m_impl->listenerUp  = up;
	// Hook point: forward orientation to Steam Audio IPLCoordinateSpace3 in Wave 2+
}

void AudioNextGenBackend::setSteamAudioSceneDirty(bool dirty)
{
	m_impl->steamSceneDirty = dirty;
}

AudioTelemetry AudioNextGenBackend::getTelemetry() const
{
	AudioTelemetry t;
	std::memset(&t, 0, sizeof(t));
	t.openAlLoaded               = m_impl->al.loaded;
	t.hrtfActive                 = m_impl->al.hasHrtf;
	t.efxActive                  = m_impl->al.hasEfx;
	t.float32FormatSupported     = m_impl->al.hasFloat32;
	t.steamAudioLoaded           = m_impl->steam.loaded;
	t.steamAudioAmbisonicsReady  = m_impl->steam.ambisonicsReady;
	t.steamAudioConvolutionReady = m_impl->steam.convolutionReady;
	t.sampleRateHz               = m_impl->config.outputSampleRateHz;
	t.maxVoices                  = m_impl->config.maxVoices;
	t.stolenVoicesTotal          = m_impl->stolenVoicesTotal;
	t.lodCulledVoicesTotal       = m_impl->lodCulledVoicesTotal;
	t.loadedBuffers              = static_cast<uint32_t>(m_impl->buffers.size());
	t.activeRoomType             = m_impl->currentRoomType;
	t.masterGain                 = m_impl->masterVolume;
	t.waterAmbienceVolume        = m_impl->waterState.waterAmbienceVolume;
	t.submersionFactor           = m_impl->waterState.submersionFactor;

	uint32_t activeCount = 0;
	uint32_t reducedCount = 0;
	for (size_t i = 0; i < m_impl->voices.size(); ++i)
	{
		if (m_impl->voices[i].active)
		{
			++activeCount;
			if (m_impl->voices[i].lodTier == ALT_reduced)
				++reducedCount;
		}
	}
	t.activeVoices = activeCount;
	t.lodReducedVoices = reducedCount;
	return t;
}

} // namespace audio
} // namespace nextgen
} // namespace swg
