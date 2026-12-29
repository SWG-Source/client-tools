// ======================================================================
//
// mock_openal.cpp
//
// Minimal in-memory OpenAL Soft + EFX mock shared library used strictly by
// test_audio_nextgen.cpp to exercise live AudioNextGenBackend code paths
// (reverb crossfade, occlusion filter bounds, sidechain ducking, Doppler,
// voice stealing, water submersion) without requiring an audio device.
//
// ======================================================================

#include <cstring>
#include <cstdio>
#include <map>
#include <vector>

typedef char         ALboolean;
typedef char         ALchar;
typedef int          ALint;
typedef unsigned int ALuint;
typedef int          ALsizei;
typedef int          ALenum;
typedef float        ALfloat;
typedef void         ALCdevice;
typedef void         ALCcontext;

struct MockEffect
{
	std::map<ALenum, ALint>   ints;
	std::map<ALenum, ALfloat> floats;
};

struct MockFilter
{
	std::map<ALenum, ALint>   ints;
	std::map<ALenum, ALfloat> floats;
};

struct MockSlot
{
	ALint   effect;
	ALfloat gain;
	MockSlot() : effect(0), gain(0.0f) {}
};

struct MockSource
{
	ALint   state;
	ALint   buffer;
	ALint   directFilter;
	ALfloat gain;
	ALfloat pitch;
	ALfloat vel[3];
	ALfloat pos[3];
	MockSource() : state(0x1011), buffer(0), directFilter(0), gain(1.0f), pitch(1.0f)
	{
		vel[0] = vel[1] = vel[2] = 0.0f;
		pos[0] = pos[1] = pos[2] = 0.0f;
	}
};

struct MockState
{
	ALuint nextId;
	int    dummyDevice;
	int    dummyContext;
	std::map<ALuint, MockEffect> effects;
	std::map<ALuint, MockFilter> filters;
	std::map<ALuint, MockSlot>   slots;
	std::map<ALuint, MockSource> sources;
	std::map<ALuint, ALsizei>    buffers;
	ALfloat listenerGain;
	ALfloat listenerPos[3];
	ALfloat listenerVel[3];
	ALfloat listenerOri[6];
	int     playCount;
	int     stopCount;
	int     pauseCount;

	MockState() : nextId(1), dummyDevice(1), dummyContext(1), listenerGain(1.0f),
		playCount(0), stopCount(0), pauseCount(0)
	{
		std::memset(listenerPos, 0, sizeof(listenerPos));
		std::memset(listenerVel, 0, sizeof(listenerVel));
		std::memset(listenerOri, 0, sizeof(listenerOri));
	}
};

static MockState g_state;

extern "C" {

// Test inspection hooks
void mock_al_reset()
{
	g_state = MockState();
}

int mock_al_get_effect_count() { return static_cast<int>(g_state.effects.size()); }
int mock_al_get_slot_count()   { return static_cast<int>(g_state.slots.size()); }
int mock_al_get_source_count() { return static_cast<int>(g_state.sources.size()); }
int mock_al_get_play_count()   { return g_state.playCount; }
int mock_al_get_stop_count()   { return g_state.stopCount; }

float mock_al_get_slot_gain(ALuint slotId)
{
	std::map<ALuint, MockSlot>::const_iterator it = g_state.slots.find(slotId);
	return (it != g_state.slots.end()) ? it->second.gain : -1.0f;
}

int mock_al_get_slot_gains(float * outGains, int maxCount)
{
	int n = 0;
	for (std::map<ALuint, MockSlot>::const_iterator it = g_state.slots.begin();
	     it != g_state.slots.end() && n < maxCount; ++it)
	{
		outGains[n++] = it->second.gain;
	}
	return n;
}

int mock_al_get_effect_float(ALuint effectId, ALenum param, float * outVal)
{
	std::map<ALuint, MockEffect>::const_iterator it = g_state.effects.find(effectId);
	if (it == g_state.effects.end()) return 0;
	std::map<ALenum, ALfloat>::const_iterator fit = it->second.floats.find(param);
	if (fit == it->second.floats.end()) return 0;
	*outVal = fit->second;
	return 1;
}

int mock_al_get_last_effect_float(ALenum param, float * outVal)
{
	for (std::map<ALuint, MockEffect>::const_reverse_iterator it = g_state.effects.rbegin();
	     it != g_state.effects.rend(); ++it)
	{
		std::map<ALenum, ALfloat>::const_iterator fit = it->second.floats.find(param);
		if (fit != it->second.floats.end())
		{
			*outVal = fit->second;
			return 1;
		}
	}
	return 0;
}

int mock_al_get_filter_bounds_for_active(float * minGain, float * maxGain, float * minGainHF, float * maxGainHF)
{
	int count = 0;
	*minGain = 999.0f; *maxGain = -999.0f;
	*minGainHF = 999.0f; *maxGainHF = -999.0f;
	for (std::map<ALuint, MockSource>::const_iterator sit = g_state.sources.begin();
	     sit != g_state.sources.end(); ++sit)
	{
		if (sit->second.directFilter == 0) continue;
		std::map<ALuint, MockFilter>::const_iterator fit = g_state.filters.find(static_cast<ALuint>(sit->second.directFilter));
		if (fit == g_state.filters.end()) continue;
		std::map<ALenum, ALfloat>::const_iterator g = fit->second.floats.find(0x0001);
		std::map<ALenum, ALfloat>::const_iterator ghf = fit->second.floats.find(0x0002);
		if (g != fit->second.floats.end())
		{
			if (g->second < *minGain) *minGain = g->second;
			if (g->second > *maxGain) *maxGain = g->second;
		}
		if (ghf != fit->second.floats.end())
		{
			if (ghf->second < *minGainHF) *minGainHF = ghf->second;
			if (ghf->second > *maxGainHF) *maxGainHF = ghf->second;
		}
		++count;
	}
	return count;
}

int mock_al_get_source_filter_vals(ALuint sourceIndex, float * outGain, float * outGainHF)
{
	std::map<ALuint, MockSource>::const_iterator sit = g_state.sources.begin();
	for (ALuint i = 0; i < sourceIndex && sit != g_state.sources.end(); ++i, ++sit) {}
	if (sit == g_state.sources.end() || sit->second.directFilter == 0) return 0;
	std::map<ALuint, MockFilter>::const_iterator fit = g_state.filters.find(static_cast<ALuint>(sit->second.directFilter));
	if (fit == g_state.filters.end()) return 0;
	std::map<ALenum, ALfloat>::const_iterator g = fit->second.floats.find(0x0001);
	std::map<ALenum, ALfloat>::const_iterator ghf = fit->second.floats.find(0x0002);
	if (g == fit->second.floats.end() || ghf == fit->second.floats.end()) return 0;
	*outGain = g->second;
	*outGainHF = ghf->second;
	return 1;
}

int mock_al_get_source_filter_by_buffer(ALint bufferVal, float * outGain, float * outGainHF)
{
	for (std::map<ALuint, MockSource>::const_iterator sit = g_state.sources.begin();
	     sit != g_state.sources.end(); ++sit)
	{
		if (sit->second.buffer == bufferVal && sit->second.directFilter != 0)
		{
			std::map<ALuint, MockFilter>::const_iterator fit = g_state.filters.find(static_cast<ALuint>(sit->second.directFilter));
			if (fit == g_state.filters.end()) return 0;
			std::map<ALenum, ALfloat>::const_iterator g = fit->second.floats.find(0x0001);
			std::map<ALenum, ALfloat>::const_iterator ghf = fit->second.floats.find(0x0002);
			if (g == fit->second.floats.end() || ghf == fit->second.floats.end()) return 0;
			*outGain = g->second;
			*outGainHF = ghf->second;
			return 1;
		}
	}
	return 0;
}

int mock_al_get_source_gain_and_vel(ALuint sourceId, float * outGain, float * outVel3)
{
	std::map<ALuint, MockSource>::const_iterator sit = g_state.sources.find(sourceId);
	if (sit == g_state.sources.end()) return 0;
	*outGain = sit->second.gain;
	outVel3[0] = sit->second.vel[0];
	outVel3[1] = sit->second.vel[1];
	outVel3[2] = sit->second.vel[2];
	return 1;
}

int mock_al_get_listener_ori(float * outOri6)
{
	std::memcpy(outOri6, g_state.listenerOri, sizeof(float) * 6);
	return 1;
}

int mock_al_get_listener_pos(float * outPos3)
{
	std::memcpy(outPos3, g_state.listenerPos, sizeof(float) * 3);
	return 1;
}

int mock_al_get_last_playing_source_id()
{
	for (std::map<ALuint, MockSource>::const_reverse_iterator sit = g_state.sources.rbegin();
	     sit != g_state.sources.rend(); ++sit)
	{
		if (sit->second.state == 0x1012)
			return static_cast<int>(sit->first);
	}
	return 0;
}

// ALC
ALCdevice * alcOpenDevice(const ALchar *) { return &g_state.dummyDevice; }
ALboolean   alcCloseDevice(ALCdevice *)   { return 1; }
ALCcontext *alcCreateContext(ALCdevice *, const ALint *) { return &g_state.dummyContext; }
ALboolean   alcMakeContextCurrent(ALCcontext *) { return 1; }
void        alcDestroyContext(ALCcontext *) {}
ALboolean   alcIsExtensionPresent(ALCdevice *, const ALchar * ext)
{
	if (!ext) return 0;
	return (std::strcmp(ext, "ALC_EXT_EFX") == 0 || std::strcmp(ext, "ALC_SOFT_HRTF") == 0) ? 1 : 0;
}
void alcGetIntegerv(ALCdevice *, ALenum param, ALsizei size, ALint * values)
{
	if (values && size >= 1)
		*values = (param == 0x1993) ? 1 : 0;
}

// EFX
void alGenEffects(ALsizei n, ALuint * effects)
{
	for (ALsizei i = 0; i < n; ++i)
	{
		ALuint id = g_state.nextId++;
		g_state.effects[id] = MockEffect();
		effects[i] = id;
	}
}
void alDeleteEffects(ALsizei n, const ALuint * effects)
{
	for (ALsizei i = 0; i < n; ++i)
		g_state.effects.erase(effects[i]);
}
void alEffecti(ALuint effect, ALenum param, ALint value)
{
	g_state.effects[effect].ints[param] = value;
}
void alEffectf(ALuint effect, ALenum param, ALfloat value)
{
	g_state.effects[effect].floats[param] = value;
}
void alGenAuxiliaryEffectSlots(ALsizei n, ALuint * slots)
{
	for (ALsizei i = 0; i < n; ++i)
	{
		ALuint id = g_state.nextId++;
		g_state.slots[id] = MockSlot();
		slots[i] = id;
	}
}
void alDeleteAuxiliaryEffectSlots(ALsizei n, const ALuint * slots)
{
	for (ALsizei i = 0; i < n; ++i)
		g_state.slots.erase(slots[i]);
}
void alAuxiliaryEffectSloti(ALuint slot, ALenum param, ALint value)
{
	if (param == 0x0001) g_state.slots[slot].effect = value;
}
void alAuxiliaryEffectSlotf(ALuint slot, ALenum param, ALfloat value)
{
	if (param == 0x0002) g_state.slots[slot].gain = value;
}
void alGenFilters(ALsizei n, ALuint * filters)
{
	for (ALsizei i = 0; i < n; ++i)
	{
		ALuint id = g_state.nextId++;
		g_state.filters[id] = MockFilter();
		filters[i] = id;
	}
}
void alDeleteFilters(ALsizei n, const ALuint * filters)
{
	for (ALsizei i = 0; i < n; ++i)
		g_state.filters.erase(filters[i]);
}
void alFilteri(ALuint filter, ALenum param, ALint value)
{
	g_state.filters[filter].ints[param] = value;
}
void alFilterf(ALuint filter, ALenum param, ALfloat value)
{
	g_state.filters[filter].floats[param] = value;
}

void * alcGetProcAddress(ALCdevice *, const ALchar * name)
{
	if (!name) return NULL;
	if (std::strcmp(name, "alGenEffects") == 0)                 return reinterpret_cast<void *>(&alGenEffects);
	if (std::strcmp(name, "alDeleteEffects") == 0)              return reinterpret_cast<void *>(&alDeleteEffects);
	if (std::strcmp(name, "alEffecti") == 0)                    return reinterpret_cast<void *>(&alEffecti);
	if (std::strcmp(name, "alEffectf") == 0)                    return reinterpret_cast<void *>(&alEffectf);
	if (std::strcmp(name, "alGenAuxiliaryEffectSlots") == 0)    return reinterpret_cast<void *>(&alGenAuxiliaryEffectSlots);
	if (std::strcmp(name, "alDeleteAuxiliaryEffectSlots") == 0) return reinterpret_cast<void *>(&alDeleteAuxiliaryEffectSlots);
	if (std::strcmp(name, "alAuxiliaryEffectSloti") == 0)       return reinterpret_cast<void *>(&alAuxiliaryEffectSloti);
	if (std::strcmp(name, "alAuxiliaryEffectSlotf") == 0)       return reinterpret_cast<void *>(&alAuxiliaryEffectSlotf);
	if (std::strcmp(name, "alGenFilters") == 0)                 return reinterpret_cast<void *>(&alGenFilters);
	if (std::strcmp(name, "alDeleteFilters") == 0)              return reinterpret_cast<void *>(&alDeleteFilters);
	if (std::strcmp(name, "alFilteri") == 0)                    return reinterpret_cast<void *>(&alFilteri);
	if (std::strcmp(name, "alFilterf") == 0)                    return reinterpret_cast<void *>(&alFilterf);
	return NULL;
}

// AL core
ALenum    alGetError(void) { return 0; }
ALboolean alIsExtensionPresent(const ALchar * ext)
{
	return (ext && std::strcmp(ext, "AL_EXT_FLOAT32") == 0) ? 1 : 0;
}
void alDistanceModel(ALenum) {}
void alDopplerFactor(ALfloat) {}
void alSpeedOfSound(ALfloat) {}
void alListenerf(ALenum param, ALfloat value)
{
	if (param == 0x100A) g_state.listenerGain = value;
}
void alListener3f(ALenum param, ALfloat x, ALfloat y, ALfloat z)
{
	if (param == 0x1004) { g_state.listenerPos[0] = x; g_state.listenerPos[1] = y; g_state.listenerPos[2] = z; }
	if (param == 0x1006) { g_state.listenerVel[0] = x; g_state.listenerVel[1] = y; g_state.listenerVel[2] = z; }
}
void alListenerfv(ALenum param, const ALfloat * vals)
{
	if (param == 0x100F && vals) std::memcpy(g_state.listenerOri, vals, sizeof(float) * 6);
}
void alGenBuffers(ALsizei n, ALuint * buffers)
{
	for (ALsizei i = 0; i < n; ++i)
	{
		ALuint id = g_state.nextId++;
		g_state.buffers[id] = 0;
		buffers[i] = id;
	}
}
void alDeleteBuffers(ALsizei n, const ALuint * buffers)
{
	for (ALsizei i = 0; i < n; ++i)
		g_state.buffers.erase(buffers[i]);
}
void alBufferData(ALuint buffer, ALenum, const void *, ALsizei size, ALsizei)
{
	g_state.buffers[buffer] = size;
}
void alGenSources(ALsizei n, ALuint * sources)
{
	for (ALsizei i = 0; i < n; ++i)
	{
		ALuint id = g_state.nextId++;
		g_state.sources[id] = MockSource();
		sources[i] = id;
	}
}
void alDeleteSources(ALsizei n, const ALuint * sources)
{
	for (ALsizei i = 0; i < n; ++i)
		g_state.sources.erase(sources[i]);
}
void alSourcei(ALuint source, ALenum param, ALint value)
{
	if (param == 0x1009)  g_state.sources[source].buffer = value;
	if (param == 0x20005) g_state.sources[source].directFilter = value;
}
void alSource3i(ALuint, ALenum, ALint, ALint, ALint) {}
void alSourcef(ALuint source, ALenum param, ALfloat value)
{
	if (param == 0x100A) g_state.sources[source].gain = value;
	if (param == 0x1003) g_state.sources[source].pitch = value;
}
void alSource3f(ALuint source, ALenum param, ALfloat x, ALfloat y, ALfloat z)
{
	if (param == 0x1004) { g_state.sources[source].pos[0] = x; g_state.sources[source].pos[1] = y; g_state.sources[source].pos[2] = z; }
	if (param == 0x1006) { g_state.sources[source].vel[0] = x; g_state.sources[source].vel[1] = y; g_state.sources[source].vel[2] = z; }
}
void alGetSourcei(ALuint source, ALenum param, ALint * value)
{
	if (!value) return;
	if (param == 0x1010) *value = g_state.sources[source].state;
}
void alSourcePlay(ALuint source)
{
	g_state.sources[source].state = 0x1012; // AL_PLAYING
	++g_state.playCount;
}
void alSourcePause(ALuint source)
{
	g_state.sources[source].state = 0x1013; // AL_PAUSED
	++g_state.pauseCount;
}
void alSourceStop(ALuint source)
{
	g_state.sources[source].state = 0x1014; // AL_STOPPED
	++g_state.stopCount;
}

} // extern "C"
