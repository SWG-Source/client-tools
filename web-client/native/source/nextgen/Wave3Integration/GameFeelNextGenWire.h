// ======================================================================
//
// GameFeelNextGenWire.h
//
// Standalone Wave 3 wire-up header connecting clientObject (GameCamera.cpp)
// clientGame (FreeChaseCamera.cpp, ClientCombatPlaybackManager.cpp,
// ClientEffect.cpp), and clientSkeletalAnimation (SkeletalAppearance2.cpp)
// to swg::nextgen::gamefeel::*.
//
// Strict VS2013 (v120) / C++11 compatible. Zero external SDK dependencies.
// Do NOT alter existing live engine files until Wave 1 merges; see
// gamefeel_wave3.diff and GameFeelWireGuide.md for exact line-verified hooks.
//
// ======================================================================

#ifndef INCLUDED_GameFeelNextGenWire_H
#define INCLUDED_GameFeelNextGenWire_H

#include "../GameFeelNextGen/TraumaCameraShake.h"
#include "../GameFeelNextGen/CameraDynamics.h"
#include "../GameFeelNextGen/CosmeticHitStop.h"
#include "../GameFeelNextGen/XInputHaptics.h"

namespace swg
{
namespace nextgen
{
namespace wave3
{

struct GameFeelWireConfig
{
	bool enableTraumaShake;
	bool enableCameraFollowSmoothing;
	bool enableCameraLookAhead;
	bool enableDynamicFov;
	bool enableCosmeticHitStop;
	bool enableXInputHaptics;

	GameFeelWireConfig()
		: enableTraumaShake(true)
		, enableCameraFollowSmoothing(true)
		, enableCameraLookAhead(true)
		, enableDynamicFov(true)
		, enableCosmeticHitStop(false) // the original never holds an animation at a hit
		, enableXInputHaptics(true)
	{
	}
};

class GameFeelNextGenWireBridge
{
public:
	static GameFeelNextGenWireBridge & instance()
	{
		static GameFeelNextGenWireBridge s_instance;
		return s_instance;
	}

	void initialize(const GameFeelWireConfig & cfg)
	{
		m_config = cfg;
		m_shake.setEnabled(cfg.enableTraumaShake);
		m_lookAhead.setEnabled(cfg.enableCameraLookAhead);
		m_dynamicFov.setEnabled(cfg.enableDynamicFov);
		m_hitStop.setEnabled(cfg.enableCosmeticHitStop);
		m_haptics.setEnabled(cfg.enableXInputHaptics);
		if (cfg.enableXInputHaptics)
			m_haptics.initialize();
	}

	void shutdown()
	{
		m_haptics.shutdown();
		m_hitStop.clear();
		m_shake.reset();
	}

	// Hook: GameCamera::alter(elapsedTime) - updates trauma shake + hitStop + haptics ONCE per frame!
	gamefeel::CameraShakeOffset tickFrame(float elapsedTime, const gamefeel::CameraBasis & basis)
	{
		m_hitStop.update(elapsedTime);
		m_haptics.update(elapsedTime);
		return m_shake.update(elapsedTime, basis);
	}

	// Hook: GameCamera::jitter(dir_w, time, angle, freq)
	void onLegacyJitter(
		float dirX, float dirY, float dirZ,
		float jitterTimeSec,
		float jitterAngleRad,
		float jitterFrequencyHz)
	{
		if (!m_config.enableTraumaShake)
			return;
		m_shake.triggerLegacyJitter(
			gamefeel::Vec3(dirX, dirY, dirZ),
			jitterTimeSec,
			jitterAngleRad,
			jitterFrequencyHz);
	}

	// Hook: ClientCombatPlaybackManager.cpp:1046-1055 / 1978
	// Strictly cosmetic 2-4 frame hit-stop + directional XInput rumble on player hits/taken hits.
	void onCombatHit(
		uint64_t attackerId,
		uint64_t defenderId,
		bool     playerIsAttacker,
		bool     playerIsDefender,
		int      damageAmount)
	{
		bool const heavy = (damageAmount >= 750);
		gamefeel::HitStopStrength const strength = heavy ? gamefeel::HSS_Heavy : gamefeel::HSS_Light;

		if (m_config.enableCosmeticHitStop && (playerIsAttacker || playerIsDefender))
			m_hitStop.triggerPair(attackerId, defenderId, strength);

		if (m_config.enableXInputHaptics)
		{
			if (playerIsAttacker)
				m_haptics.triggerEvent(heavy ? gamefeel::HE_MeleeHeavyHit : gamefeel::HE_MeleeHit, 1.0f);
			else if (playerIsDefender)
				m_haptics.triggerEvent(gamefeel::HE_PlayerDamaged, heavy ? 1.25f : 0.85f);
		}
	}

	// Hook: ClientEffect.cpp:106-114 (playForceFeedbackEffect) and 242, 320 (shakeCamera)
	void onClientEffectImpact(
		float distanceM,
		float falloffRadiusM,
		float baseIntensity)
	{
		if (m_config.enableXInputHaptics && falloffRadiusM > 0.0f)
		{
			m_haptics.triggerExplosion(baseIntensity, distanceM, falloffRadiusM * 0.2f, falloffRadiusM, 2.0f);
		}
	}

	// Hook: SkeletalAppearance2.cpp:1464
	float resolveVisualAlterDt(uint64_t entityId, float frameDt) const
	{
		if (!m_config.enableCosmeticHitStop)
			return frameDt;
		return m_hitStop.resolveVisualAlterDt(entityId, frameDt);
	}

	gamefeel::TraumaCameraShake    & getShake()       { return m_shake; }
	gamefeel::CameraFollowSmoother & getFollow()      { return m_follow; }
	gamefeel::CameraLookAhead      & getLookAhead()   { return m_lookAhead; }
	gamefeel::DynamicFovController & getDynamicFov()  { return m_dynamicFov; }
	gamefeel::CosmeticHitStop      & getHitStop()     { return m_hitStop; }
	gamefeel::XInputHaptics        & getHaptics()     { return m_haptics; }
	const GameFeelWireConfig       & getConfig() const { return m_config; }

private:
	GameFeelNextGenWireBridge() {}
	GameFeelNextGenWireBridge(const GameFeelNextGenWireBridge &);
	GameFeelNextGenWireBridge & operator=(const GameFeelNextGenWireBridge &);

	GameFeelWireConfig             m_config;
	gamefeel::TraumaCameraShake    m_shake;
	gamefeel::CameraFollowSmoother m_follow;
	gamefeel::CameraLookAhead      m_lookAhead;
	gamefeel::DynamicFovController m_dynamicFov;
	gamefeel::CosmeticHitStop      m_hitStop;
	gamefeel::XInputHaptics        m_haptics;
};

} // namespace wave3
} // namespace nextgen
} // namespace swg

#endif // INCLUDED_GameFeelNextGenWire_H
