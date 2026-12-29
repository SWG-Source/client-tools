// ======================================================================
//
// AudioNextGenWire.h
//
// Standalone Wave 3 wire-up header connecting clientAudio / clientTerrain
// / clientGame to swg::nextgen::audio::AudioNextGenBackend.
//
// Strict VS2013 (v120) / C++11 compatible. Zero hard SDK dependencies.
//
// ======================================================================

#ifndef INCLUDED_AudioNextGenWire_H
#define INCLUDED_AudioNextGenWire_H

#include "../AudioNextGen/AudioNextGenBackend.h"
#include <math.h>

namespace swg
{
namespace nextgen
{
namespace wave3
{

struct AudioWireConfig
{
	bool  enableNextGenBackend;
	bool  enableInteriorReverb;
	bool  enableListenerDoppler;
	bool  enableWaterAmbience;
	float dopplerTeleportThresholdMeters;
	float dopplerMaxSpeedMps;
	float waterFadeDistanceMeters;

	AudioWireConfig()
		: enableNextGenBackend(true)
		, enableInteriorReverb(true)
		, enableListenerDoppler(true)
		, enableWaterAmbience(true)
		, dopplerTeleportThresholdMeters(25.0f)
		, dopplerMaxSpeedMps(120.0f)
		, waterFadeDistanceMeters(48.0f)
	{
	}
};

// Safe enum cast from SWG Audio::RoomType / InteriorEnvironmentBlock::getRoomType()
// int value into nextgen audio::RoomType.
inline audio::RoomType mapSwgRoomType(int swgRoomTypeInt)
{
	if (swgRoomTypeInt < static_cast<int>(audio::RT_alley) ||
		swgRoomTypeInt >= static_cast<int>(audio::RT_notSupported))
	{
		return audio::RT_generic;
	}
	return static_cast<audio::RoomType>(swgRoomTypeInt);
}

// Compute clamped listener velocity from current and previous world positions
// for SoundObject3d::alter(float const deltaTime).
// Fixes SoundObject3d.cpp:37 hardcoded (0.0f, 0.0f, 0.0f) Doppler vector.
inline audio::Vec3 computeSafeListenerVelocity(
	float curX, float curY, float curZ,
	float prevX, float prevY, float prevZ,
	float deltaTimeSeconds,
	float teleportThresholdMeters,
	float maxSpeedMps)
{
	return audio::AudioNextGenBackend::computeClampedDopplerVelocity(
		audio::Vec3(curX, curY, curZ),
		audio::Vec3(prevX, prevY, prevZ),
		deltaTimeSeconds,
		teleportThresholdMeters,
		maxSpeedMps);
}

// Lightweight singleton wire bridge used by Audio.cpp, GroundEnvironment.cpp,
// SoundObject3d.cpp, and GameMusicManager.cpp.
class AudioNextGenWireBridge
{
public:
	static AudioNextGenWireBridge & instance()
	{
		static AudioNextGenWireBridge s_instance;
		return s_instance;
	}

	bool initialize(const audio::AudioBackendConfig & backendCfg, const AudioWireConfig & wireCfg)
	{
		m_wireConfig = wireCfg;
		if (!m_wireConfig.enableNextGenBackend)
			return false;
		m_lastRoomType = audio::RT_generic;
		return m_backend.initialize(backendCfg);
	}

	void shutdown()
	{
		m_backend.shutdown();
	}

	bool isActive() const
	{
		return m_wireConfig.enableNextGenBackend && m_backend.isInitialized();
	}

	audio::AudioNextGenBackend & getBackend() { return m_backend; }
	const audio::AudioNextGenBackend & getBackend() const { return m_backend; }
	const AudioWireConfig & getConfig() const { return m_wireConfig; }

	// Hook target: GroundEnvironment.cpp:1558-1565
	// Call whenever interior block changes (or reset to RT_plain/RT_generic when returning to world cell).
	void onInteriorRoomTypeChanged(int swgRoomTypeInt)
	{
		if (!m_wireConfig.enableInteriorReverb)
			return;
		audio::RoomType const mapped = mapSwgRoomType(swgRoomTypeInt);
		if (mapped == m_lastRoomType)
			return;
		m_lastRoomType = mapped;
		if (m_backend.isInitialized())
			m_backend.setRoomType(mapped);
	}

	// Hook target: Audio.cpp:3868 (Audio::setRoomType)
	void mirrorSetRoomType(int swgRoomTypeInt)
	{
		audio::RoomType const mapped = mapSwgRoomType(swgRoomTypeInt);
		m_lastRoomType = mapped;
		if (m_backend.isInitialized())
			m_backend.setRoomType(mapped);
	}

	// Hook target: Audio.cpp:3987 (Audio::setSampleEffectsLevel)
	// Converts SWG effectLevel [0..1] into wet reverb send / occlusion hint.
	void mirrorSampleEffectsLevel(audio::VoiceHandle voice, float effectLevel)
	{
		if (!m_backend.isInitialized() || voice == audio::INVALID_VOICE_HANDLE)
			return;
		float clamped = effectLevel;
		if (clamped < 0.0f) clamped = 0.0f;
		if (clamped > 1.0f) clamped = 1.0f;
		// SWG uses 1.0 = dry, 0.0 = fully occluded/attenuated via AIL_set_sample_reverb_levels(dry, 0.0).
		float const occlusion = 1.0f - clamped;
		m_backend.setVoiceManualOcclusion(voice, occlusion, occlusion * 0.5f);
	}

	audio::RoomType getLastRoomType() const { return m_lastRoomType; }

private:
	AudioNextGenWireBridge()
		: m_lastRoomType(audio::RT_generic)
	{
	}

	AudioNextGenWireBridge(const AudioNextGenWireBridge &);
	AudioNextGenWireBridge & operator=(const AudioNextGenWireBridge &);

	audio::AudioNextGenBackend m_backend;
	AudioWireConfig            m_wireConfig;
	audio::RoomType            m_lastRoomType;
};

} // namespace wave3
} // namespace nextgen
} // namespace swg

#endif // INCLUDED_AudioNextGenWire_H
