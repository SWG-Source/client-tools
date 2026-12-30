// ======================================================================
//
// TraumaCameraShake.cpp
//
// Strict VS2013 (v120) / C++11 compatible. Zero external dependencies.
//
// ======================================================================

#include "TraumaCameraShake.h"

namespace swg
{
namespace nextgen
{
namespace gamefeel
{

namespace
{
	// Deterministic integer hash (Wang/Murmur-inspired avalanche) for
	// reproducible, allocation-free gradient noise across 6 DOF channels.
	inline uint32_t hashInt(int32_t x, uint32_t seed)
	{
		uint32_t h = static_cast<uint32_t>(x) * 0x27d4eb2du ^ seed;
		h = (h ^ (h >> 15)) * 0x85ebca6bu;
		h = (h ^ (h >> 13)) * 0xc2b2ae35u;
		return h ^ (h >> 16);
	}

	// Maps integer lattice point to a smooth 1D gradient in [-1, 1].
	inline float grad1D(int32_t latticeX, uint32_t seed)
	{
		const uint32_t h = hashInt(latticeX, seed);
		// Use top 24 bits to map uniformly into [-1, 1].
		const float u = static_cast<float>(h & 0x00ffffffu) / static_cast<float>(0x00ffffffu);
		return u * 2.0f - 1.0f;
	}

	// Quintic C^2 fade curve (Ken Perlin's improved noise curve).
	inline float fadeQuintic(float t)
	{
		return t * t * t * (t * (t * 6.0f - 15.0f) + 10.0f);
	}

	// Six decorrelated channel seeds (translation X/Y/Z, yaw/pitch/roll).
	const uint32_t kSeedYaw   = 0x9e3779b9u;
	const uint32_t kSeedPitch = 0x7f4a7c15u;
	const uint32_t kSeedRoll  = 0xf39cc060u;
	const uint32_t kSeedTransX = 0x517cc1b7u;
	const uint32_t kSeedTransY = 0x6c8e9cf5u;
	const uint32_t kSeedTransZ = 0x2545f491u;

	const float    kPerlinWrapPeriod = 65536.0f;
	const uint32_t kPerlinWrapMask   = 65535u;
	const float    kNoiseTimeWrapPeriod = 4096.0f;
}

// ----------------------------------------------------------------------
// Static helpers
// ----------------------------------------------------------------------

float TraumaCameraShake::perlinNoise1D(float x, uint32_t seed)
{
	if (!isFiniteF(x))
		return 0.0f;

	float wx = std::fmod(x, kPerlinWrapPeriod);
	if (!isFiniteF(wx))
		return 0.0f;
	if (wx < 0.0f)
		wx += kPerlinWrapPeriod;
	if (wx >= kPerlinWrapPeriod)
		wx -= kPerlinWrapPeriod;

	const float fx = std::floor(wx);
	const uint32_t ui0 = static_cast<uint32_t>(fx) & kPerlinWrapMask;
	const int32_t i0 = static_cast<int32_t>(ui0);
	const int32_t i1 = static_cast<int32_t>((ui0 + 1u) & kPerlinWrapMask);
	const float t = wx - fx;

	const float g0 = grad1D(i0, seed);
	const float g1 = grad1D(i1, seed);

	const float v0 = g0 * t;
	const float v1 = g1 * (t - 1.0f);

	// 1D gradient noise peak magnitude is 0.5 -> multiply by 2.0 to normalize near [-1, 1].
	return clampf(lerpf(v0, v1, fadeQuintic(t)) * 2.0f, -1.0f, 1.0f);
}

float TraumaCameraShake::computeDistanceAttenuation(
	float distance,
	float innerRadius,
	float outerRadius,
	float falloffPower)
{
	if (!(distance >= 0.0f)) // rejects NaN
		return 0.0f;
	const float safeInner = maxf(innerRadius, 0.0f);
	const float safeOuter = maxf(outerRadius, safeInner);

	if (distance <= safeInner)
		return 1.0f;
	if (distance >= safeOuter || safeOuter <= safeInner)
		return 0.0f;

	const float t = 1.0f - (distance - safeInner) / (safeOuter - safeInner);
	const float p = maxf(falloffPower, 0.01f);
	return std::pow(clamp01(t), p);
}

// ----------------------------------------------------------------------
// TraumaCameraShake
// ----------------------------------------------------------------------

TraumaCameraShake::TraumaCameraShake(const CameraShakeConfig & config)
	: m_config(config)
	, m_enabled(true)
	, m_intensityScale(1.0f)
	, m_trauma(0.0f)
	, m_noiseTime(0.0f)
	, m_activeFrequencyHz(config.baseFrequencyHz)
	, m_kickDir_w()
	, m_kickTranslation(0.0f)
	, m_kickAngleRad(0.0f)
	, m_legacyActive(false)
	, m_legacyRemainingSec(0.0f)
	, m_legacyTotalSec(0.0f)
	, m_legacyAngleRad(0.0f)
	, m_legacyFrequencyHz(config.baseFrequencyHz)
	, m_legacyDir_w()
	, m_currentOffset()
{
}

void TraumaCameraShake::setConfig(const CameraShakeConfig & config)
{
	m_config = config;
	if (!m_legacyActive)
		m_activeFrequencyHz = maxf(config.baseFrequencyHz, 0.1f);
}

void TraumaCameraShake::setEnabled(bool enabled)
{
	m_enabled = enabled;
	if (!m_enabled)
		m_currentOffset.clear();
}

void TraumaCameraShake::setIntensityScale(float scale)
{
	m_intensityScale = clampf(scale, 0.0f, 4.0f);
}

void TraumaCameraShake::addTrauma(float amount)
{
	if (!m_enabled || !(amount > 0.0f))
		return;
	m_trauma = clamp01(m_trauma + amount);
	m_activeFrequencyHz = maxf(m_config.baseFrequencyHz, 0.1f);
}

void TraumaCameraShake::addDirectionalTrauma(
	float traumaAmount,
	const Vec3 & kickDirection_w,
	float kickTranslationMeters,
	float kickAngleRad)
{
	if (!m_enabled)
		return;

	if (traumaAmount > 0.0f)
		addTrauma(traumaAmount);

	const Vec3 normDir = normalizeSafe(kickDirection_w, Vec3());
	if (lengthSq(normDir) > 0.5f)
	{
		// Blend incoming kick direction with existing residual kick so
		// simultaneous hits accumulate naturally rather than snapping.
		const float existingWeight = m_kickTranslation + m_kickAngleRad;
		const float incomingWeight = maxf(kickTranslationMeters, 0.0f) + maxf(kickAngleRad, 0.0f);
		if (existingWeight > 1.0e-5f && incomingWeight > 1.0e-5f)
		{
			m_kickDir_w = normalizeSafe(
				m_kickDir_w * existingWeight + normDir * incomingWeight,
				normDir);
		}
		else
		{
			m_kickDir_w = normDir;
		}

		m_kickTranslation = clampf(
			m_kickTranslation + maxf(kickTranslationMeters, 0.0f),
			0.0f,
			maxf(m_config.maxKickTranslation, 0.0f));

		m_kickAngleRad = clampf(
			m_kickAngleRad + maxf(kickAngleRad, 0.0f),
			0.0f,
			maxf(m_config.maxKickAngleRad, 0.0f));
	}
}

float TraumaCameraShake::addExplosionTrauma(
	float baseTrauma,
	const Vec3 & sourcePos_w,
	const Vec3 & cameraPos_w,
	float innerRadius,
	float outerRadius,
	float falloffPower,
	float kickTranslationMeters,
	float kickAngleRad)
{
	if (!m_enabled || !(baseTrauma > 0.0f))
		return 0.0f;

	const Vec3 toCamera = cameraPos_w - sourcePos_w;
	const float dist = length(toCamera);
	const float atten = computeDistanceAttenuation(dist, innerRadius, outerRadius, falloffPower);
	if (atten <= 0.0f)
		return 0.0f;

	const float trauma = baseTrauma * atten;
	const Vec3 kickDir = normalizeSafe(toCamera, Vec3(0.0f, 1.0f, 0.0f));
	addDirectionalTrauma(
		trauma,
		kickDir,
		kickTranslationMeters * atten,
		kickAngleRad * atten);
	return trauma;
}

void TraumaCameraShake::triggerLegacyJitter(
	const Vec3 & jitterDirection_w,
	float jitterTimeSec,
	float jitterAngleRad,
	float jitterFrequencyHz)
{
	if (!m_enabled || !isFiniteF(jitterTimeSec) || !(jitterTimeSec > 0.0f))
		return;

	m_legacyActive = true;
	m_legacyTotalSec = jitterTimeSec;
	m_legacyRemainingSec = jitterTimeSec;
	m_legacyAngleRad = isFiniteF(jitterAngleRad) ? maxf(jitterAngleRad, 0.0f) : 0.0f;
	m_legacyDir_w = normalizeSafe(jitterDirection_w, Vec3());

	// Legacy callers occasionally pass 0 for frequency; fall back gracefully.
	m_legacyFrequencyHz = (isFiniteF(jitterFrequencyHz) && jitterFrequencyHz > 0.1f)
		? clampf(jitterFrequencyHz, 0.1f, 60.0f)
		: maxf(m_config.baseFrequencyHz, 0.1f);
	m_activeFrequencyHz = m_legacyFrequencyHz;

	// Map legacy angle magnitude into trauma so directional kick + 6-DOF roll
	// integrate smoothly with modern explosions/hits.
	const float denom = maxf(m_config.maxYawRad, 0.01f);
	const float equivalentTrauma = clamp01(m_legacyAngleRad / (denom * 2.0f));
	m_trauma = maxf(m_trauma, equivalentTrauma);

	if (lengthSq(m_legacyDir_w) > 0.5f)
	{
		addDirectionalTrauma(
			0.0f,
			m_legacyDir_w,
			minf(m_config.maxKickTranslation, m_legacyAngleRad * 2.5f),
			minf(m_config.maxKickAngleRad, m_legacyAngleRad * 0.5f));
	}
}

CameraShakeOffset TraumaCameraShake::update(float dt, const CameraBasis & basis)
{
	m_currentOffset.clear();

	const float safeDt = sanitizeDt(dt, m_config.maxDt);
	if (!m_enabled)
		return m_currentOffset;

	// Advance continuous noise time using sanitized dt (stays frozen when dt <= 0 so paused reads remain stable).
	const float freq = maxf(
		m_legacyActive ? m_legacyFrequencyHz : m_activeFrequencyHz,
		0.1f);
	if (!isFiniteF(m_noiseTime))
		m_noiseTime = 0.0f;
	if (isFiniteF(freq))
	{
		m_noiseTime += safeDt * freq;
		if (!isFiniteF(m_noiseTime) || m_noiseTime >= kNoiseTimeWrapPeriod || m_noiseTime < 0.0f)
		{
			m_noiseTime = isFiniteF(m_noiseTime) ? std::fmod(m_noiseTime, kNoiseTimeWrapPeriod) : 0.0f;
			if (m_noiseTime < 0.0f)
				m_noiseTime += kNoiseTimeWrapPeriod;
		}
	}

	// 1. Sample 6 decorrelated smooth Perlin channels at current noise time.
	const float nYaw    = perlinNoise1D(m_noiseTime,        kSeedYaw);
	const float nPitch  = perlinNoise1D(m_noiseTime * 1.07f, kSeedPitch);
	const float nRoll   = perlinNoise1D(m_noiseTime * 0.93f, kSeedRoll);
	const float nTransX = perlinNoise1D(m_noiseTime * 1.13f, kSeedTransX);
	const float nTransY = perlinNoise1D(m_noiseTime * 0.97f, kSeedTransY);
	const float nTransZ = perlinNoise1D(m_noiseTime * 0.89f, kSeedTransZ);

	// 2. Compute trauma^power envelope (classic trauma^2 = strong peaks, silky tail).
	const float traumaPower = maxf(m_config.traumaPower, 1.0f);
	const float traumaShake = (m_trauma > 0.0f) ? std::pow(clamp01(m_trauma), traumaPower) : 0.0f;

	float yawRad   = nYaw   * m_config.maxYawRad   * traumaShake;
	float pitchRad = nPitch * m_config.maxPitchRad * traumaShake;
	float rollRad  = nRoll  * m_config.maxRollRad  * traumaShake;
	Vec3  trans(
		nTransX * m_config.maxTranslation.x * traumaShake,
		nTransY * m_config.maxTranslation.y * traumaShake,
		nTransZ * m_config.maxTranslation.z * traumaShake);

	// 3. Apply legacy GameCamera::jitter envelope using honored frequency + direction.
	//    NOTE: Single-ticked strictly ONCE per frame (fixes GameCamera.cpp:167,177 bug!).
	if (m_legacyActive && m_legacyTotalSec > 0.0f)
	{
		const float ratio = clamp01(m_legacyRemainingSec / m_legacyTotalSec);
		const float legacyAmp = m_legacyAngleRad * ratio * ratio;

		// Blend directional emphasis when legacy caller supplied jitterDirection_w.
		yawRad   += nYaw   * legacyAmp * 0.5f;
		pitchRad += nPitch * legacyAmp * 0.5f;
		rollRad  += nRoll  * legacyAmp * 0.35f;

		if (lengthSq(m_legacyDir_w) > 0.5f)
		{
			const float localRight = dot(m_legacyDir_w, basis.right_w);
			const float localUp    = dot(m_legacyDir_w, basis.up_w);
			const float localFwd   = dot(m_legacyDir_w, basis.forward_w);
			// Directional recoil oscillation modulated by remaining timer ratio.
			const float pulse = std::sin(m_noiseTime * halfPi());
			trans.x += localRight * legacyAmp * pulse * 2.0f;
			trans.y += localUp    * legacyAmp * pulse * 2.0f;
			trans.z += localFwd   * legacyAmp * pulse * 2.0f;
		}
	}

	// 4. Add decaying directional kick impulse projected onto camera-local basis.
	if (m_kickTranslation > 1.0e-5f || m_kickAngleRad > 1.0e-5f)
	{
		const float localRight = dot(m_kickDir_w, basis.right_w);
		const float localUp    = dot(m_kickDir_w, basis.up_w);
		const float localFwd   = dot(m_kickDir_w, basis.forward_w);

		trans.x += localRight * m_kickTranslation;
		trans.y += localUp    * m_kickTranslation;
		trans.z += localFwd   * m_kickTranslation;

		// Rotational punch: recoil pitches away from vertical/forward kick and yaws away from lateral kick.
		yawRad   += -localRight * m_kickAngleRad;
		pitchRad +=  localUp    * m_kickAngleRad;
		rollRad  += -localRight * m_kickAngleRad * 0.5f;
	}

	// 5. Apply global intensity scale (accessibility slider) and clamp the combined
	//    trauma + legacy jitter + directional kick output to configured limits.
	const float maxYaw   = maxf(m_config.maxYawRad, 0.0f);
	const float maxPitch = maxf(m_config.maxPitchRad, 0.0f);
	const float maxRoll  = maxf(m_config.maxRollRad, 0.0f);
	const float maxTx    = maxf(m_config.maxTranslation.x, 0.0f);
	const float maxTy    = maxf(m_config.maxTranslation.y, 0.0f);
	const float maxTz    = maxf(m_config.maxTranslation.z, 0.0f);

	m_currentOffset.yawRad        = clampf(yawRad   * m_intensityScale, -maxYaw,   maxYaw);
	m_currentOffset.pitchRad      = clampf(pitchRad * m_intensityScale, -maxPitch, maxPitch);
	m_currentOffset.rollRad       = clampf(rollRad  * m_intensityScale, -maxRoll,  maxRoll);
	m_currentOffset.translation.x = clampf(trans.x  * m_intensityScale, -maxTx,    maxTx);
	m_currentOffset.translation.y = clampf(trans.y  * m_intensityScale, -maxTy,    maxTy);
	m_currentOffset.translation.z = clampf(trans.z  * m_intensityScale, -maxTz,    maxTz);

	// 6. Decay states EXACTLY ONCE at the end of the update step.
	if (safeDt > 0.0f)
	{
		if (m_trauma > 0.0f)
		{
			m_trauma = maxf(0.0f, m_trauma - m_config.traumaDecayPerSec * safeDt);
		}

		if (m_legacyActive)
		{
			m_legacyRemainingSec -= safeDt;
			if (m_legacyRemainingSec <= 0.0f)
			{
				m_legacyRemainingSec = 0.0f;
				m_legacyActive = false;
				m_activeFrequencyHz = maxf(m_config.baseFrequencyHz, 0.1f);
			}
		}

		const float decay = std::exp(-maxf(m_config.kickDecayLambda, 0.1f) * safeDt);
		m_kickTranslation *= decay;
		m_kickAngleRad *= decay;
		if (m_kickTranslation < 1.0e-5f)
			m_kickTranslation = 0.0f;
		if (m_kickAngleRad < 1.0e-5f)
			m_kickAngleRad = 0.0f;
	}

	return m_currentOffset;
}

void TraumaCameraShake::reset()
{
	m_trauma = 0.0f;
	m_noiseTime = 0.0f;
	m_activeFrequencyHz = maxf(m_config.baseFrequencyHz, 0.1f);
	m_kickDir_w = Vec3();
	m_kickTranslation = 0.0f;
	m_kickAngleRad = 0.0f;
	m_legacyActive = false;
	m_legacyRemainingSec = 0.0f;
	m_legacyTotalSec = 0.0f;
	m_legacyAngleRad = 0.0f;
	m_legacyFrequencyHz = maxf(m_config.baseFrequencyHz, 0.1f);
	m_legacyDir_w = Vec3();
	m_currentOffset.clear();
}

bool TraumaCameraShake::isShaking() const
{
	return m_enabled && (
		m_trauma > 1.0e-4f ||
		m_legacyActive ||
		m_kickTranslation > 1.0e-4f ||
		m_kickAngleRad > 1.0e-4f);
}

float TraumaCameraShake::getEffectiveShake() const
{
	if (!m_enabled)
		return 0.0f;
	return std::pow(clamp01(m_trauma), maxf(m_config.traumaPower, 1.0f)) * m_intensityScale;
}

} // namespace gamefeel
} // namespace nextgen
} // namespace swg
