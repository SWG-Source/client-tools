// ======================================================================
//
// TraumaCameraShake.h
//
// 6-DOF Perlin-noise trauma^2 camera shake system for SWG Next-Gen.
//
// Fixes two legacy GameCamera.cpp defects (ready for Wave 3 wiring):
//   1. Legacy GameCamera.cpp:167,177 called m_jitterTimer.updateZero(dt)
//      twice per frame, expiring camera shake at 2x speed.
//   2. Legacy GameCamera stored m_jitterFrequency and m_jitterDirection_w
//      but ignored both in alter().
//
// Produces smooth, coherent yaw/pitch/roll + local translational offset
// plus decaying directional kick impulses and distance-attenuated
// explosion trauma.
//
// Strict VS2013 (v120) / C++11 compatible. Zero external dependencies.
//
// ======================================================================

#ifndef INCLUDED_GameFeel_TraumaCameraShake_H
#define INCLUDED_GameFeel_TraumaCameraShake_H

#include "EasingCurves.h"

namespace swg
{
namespace nextgen
{
namespace gamefeel
{

struct CameraShakeConfig
{
	float maxYawRad;
	float maxPitchRad;
	float maxRollRad;
	Vec3  maxTranslation;      // local camera space (x=right, y=up, z=forward)
	float baseFrequencyHz;     // default noise sampling rate (Hz)
	float traumaDecayPerSec;   // linear trauma decay per second (0.8 - 2.0 typical)
	float traumaPower;         // exponent applied to trauma (2.0 = trauma^2, 3.0 = snappier)
	float kickDecayLambda;     // exponential decay rate for directional kick impulse
	float maxKickTranslation;  // maximum directional translation punch (meters)
	float maxKickAngleRad;     // maximum directional rotational punch (radians)
	float maxDt;               // safety clamp against frame hitches

	CameraShakeConfig()
		: maxYawRad(0.035f)          // ~2.0 deg
		, maxPitchRad(0.030f)        // ~1.7 deg
		, maxRollRad(0.045f)         // ~2.6 deg
		, maxTranslation(0.18f, 0.14f, 0.10f)
		, baseFrequencyHz(14.0f)
		, traumaDecayPerSec(1.35f)
		, traumaPower(2.0f)
		, kickDecayLambda(14.0f)
		, maxKickTranslation(0.35f)
		, maxKickAngleRad(0.055f)
		, maxDt(0.10f)
	{
	}
};

struct CameraShakeOffset
{
	float yawRad;
	float pitchRad;
	float rollRad;
	Vec3  translation; // local camera space (x=right, y=up, z=forward)

	CameraShakeOffset()
		: yawRad(0.0f)
		, pitchRad(0.0f)
		, rollRad(0.0f)
		, translation()
	{
	}

	void clear()
	{
		yawRad = 0.0f;
		pitchRad = 0.0f;
		rollRad = 0.0f;
		translation = Vec3();
	}
};

// Camera world-space basis vectors used to project directional world kicks
// into camera-local axes (SWG LH Y-up, +Z forward).
struct CameraBasis
{
	Vec3 right_w;
	Vec3 up_w;
	Vec3 forward_w;

	CameraBasis()
		: right_w(1.0f, 0.0f, 0.0f)
		, up_w(0.0f, 1.0f, 0.0f)
		, forward_w(0.0f, 0.0f, 1.0f)
	{
	}

	CameraBasis(const Vec3 & right, const Vec3 & up, const Vec3 & forward)
		: right_w(right)
		, up_w(up)
		, forward_w(forward)
	{
	}
};

class TraumaCameraShake
{
public:

	explicit TraumaCameraShake(const CameraShakeConfig & config = CameraShakeConfig());

	void setConfig(const CameraShakeConfig & config);
	const CameraShakeConfig & getConfig() const { return m_config; }

	void setEnabled(bool enabled);
	bool isEnabled() const { return m_enabled; }

	void setIntensityScale(float scale);
	float getIntensityScale() const { return m_intensityScale; }

	// Adds trauma in [0, 1], clamped so combined shakes never exceed 1.0.
	void addTrauma(float amount);

	// Adds trauma with an optional world-space directional kick impulse.
	void addDirectionalTrauma(
		float traumaAmount,
		const Vec3 & kickDirection_w,
		float kickTranslationMeters,
		float kickAngleRad);

	// Distance-attenuated trauma + outward directional kick (explosions, artillery, ship impacts).
	// Returns the actual attenuated trauma added (0 if outside outerRadius).
	float addExplosionTrauma(
		float baseTrauma,
		const Vec3 & sourcePos_w,
		const Vec3 & cameraPos_w,
		float innerRadius,
		float outerRadius,
		float falloffPower = 2.0f,
		float kickTranslationMeters = 0.25f,
		float kickAngleRad = 0.035f);

	// Drop-in adapter for legacy GameCamera::jitter(direction_w, time, angle, frequency).
	// Fixes GameCamera.cpp:167,177 double-ticking and actively honors both
	// jitterFrequency (Hz) and jitterDirection_w.
	void triggerLegacyJitter(
		const Vec3 & jitterDirection_w,
		float jitterTimeSec,
		float jitterAngleRad,
		float jitterFrequencyHz);

	// Advances internal noise phase, trauma decay, directional kick, and legacy
	// jitter timer EXACTLY ONCE per frame.
	CameraShakeOffset update(float dt, const CameraBasis & basis = CameraBasis());

	void reset();

	bool  isShaking() const;
	float getTrauma() const { return m_trauma; }
	float getEffectiveShake() const;
	const CameraShakeOffset & getCurrentOffset() const { return m_currentOffset; }

	// Pure utility: smooth radial distance attenuation in [0, 1].
	static float computeDistanceAttenuation(
		float distance,
		float innerRadius,
		float outerRadius,
		float falloffPower = 2.0f);

	// Pure utility: smooth 1D gradient Perlin noise in approximately [-1, 1].
	static float perlinNoise1D(float x, uint32_t seed);

private:

	CameraShakeConfig m_config;
	bool              m_enabled;
	float             m_intensityScale;

	float             m_trauma;
	float             m_noiseTime;
	float             m_activeFrequencyHz;

	// Decaying directional kick impulse in world space.
	Vec3              m_kickDir_w;
	float             m_kickTranslation;
	float             m_kickAngleRad;

	// Legacy GameCamera::jitter compatibility state (single-ticked per frame).
	bool              m_legacyActive;
	float             m_legacyRemainingSec;
	float             m_legacyTotalSec;
	float             m_legacyAngleRad;
	float             m_legacyFrequencyHz;
	Vec3              m_legacyDir_w;

	CameraShakeOffset m_currentOffset;
};

} // namespace gamefeel
} // namespace nextgen
} // namespace swg

#endif
