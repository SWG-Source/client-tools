// ======================================================================
//
// ImpactFrameController.cpp
//
// Strictly client-side visual micro-pulse controller (Wave 5.1 Item #5).
// Zero heap allocations. Zero gameplay timing / Clock / network access.
// Strict VS2013 (v120) / C++11 compatible. Zero external dependencies.
//
// ======================================================================

#include "ImpactFrameController.h"

#include <cmath>
#if defined(_MSC_VER) && (_MSC_VER < 1900)
#  include <float.h>
#endif

namespace swg
{
namespace nextgen
{
namespace gamefeel
{
namespace
{

inline bool isValidFinite(float x)
{
#if defined(_MSC_VER) && (_MSC_VER < 1900)
	const double d = static_cast<double>(x);
	return (_finite(d) != 0) && (_isnan(d) == 0);
#else
	return std::isfinite(x) != 0;
#endif
}

inline float sanitizeFiniteRange(float value, float lo, float hi, float fallback)
{
	if (!isValidFinite(value))
		return fallback;
	if (value < lo)
		return lo;
	if (value > hi)
		return hi;
	return value;
}

inline float sanitizeFiniteDt(float dt, float maxDt)
{
	if (!isValidFinite(dt) || !(dt > 0.0f))
		return 0.0f;
	const float safeMax = sanitizeFiniteRange(maxDt, 0.0f, 0.100f, 0.100f);
	return (dt > safeMax) ? safeMax : dt;
}

inline ImpactPulseDecayCurve sanitizeDecayCurve(ImpactPulseDecayCurve curve)
{
	switch (curve)
	{
	case IPDC_Linear:
	case IPDC_QuadOut:
	case IPDC_CubicOut:
	case IPDC_ExpoOut:
		return curve;
	default:
		return IPDC_QuadOut;
	}
}

} // unnamed namespace

ImpactFrameConfig ImpactFrameController::sanitizeConfig(const ImpactFrameConfig & config)
{
	const float hardMax = hardMaxDurationSec();
	ImpactFrameConfig out;
	out.maxDurationSec       = sanitizeFiniteRange(config.maxDurationSec, 0.001f, hardMax, hardMax);
	out.heavyDurationSec     = sanitizeFiniteRange(config.heavyDurationSec, 0.0f, out.maxDurationSec, minf(0.040f, out.maxDurationSec));
	out.criticalDurationSec  = sanitizeFiniteRange(config.criticalDurationSec, 0.0f, out.maxDurationSec, minf(0.055f, out.maxDurationSec));
	out.heavyIntensity       = sanitizeFiniteRange(config.heavyIntensity, 0.0f, 1.0f, 0.65f);
	out.criticalIntensity    = sanitizeFiniteRange(config.criticalIntensity, 0.0f, 1.0f, 1.00f);
	out.cooldownSec          = sanitizeFiniteRange(config.cooldownSec, 0.0f, 10.0f, 0.200f);
	out.maxDesaturation      = sanitizeFiniteRange(config.maxDesaturation, 0.0f, 1.0f, 0.18f);
	out.maxContrastBoost     = sanitizeFiniteRange(config.maxContrastBoost, 0.0f, 1.0f, 0.12f);
	out.maxExposureTintDelta = sanitizeFiniteRange(config.maxExposureTintDelta, 0.0f, 0.5f, 0.06f);
	out.maxTintStrength      = sanitizeFiniteRange(config.maxTintStrength, 0.0f, 1.0f, 0.10f);
	out.tintR                = sanitizeFiniteRange(config.tintR, 0.0f, 2.0f, 1.00f);
	out.tintG                = sanitizeFiniteRange(config.tintG, 0.0f, 2.0f, 0.96f);
	out.tintB                = sanitizeFiniteRange(config.tintB, 0.0f, 2.0f, 0.90f);
	out.maxDt                = sanitizeFiniteRange(config.maxDt, 0.0f, 0.100f, 0.100f);
	out.decayCurve           = sanitizeDecayCurve(config.decayCurve);
	return out;
}

float ImpactFrameController::evaluateDecay(float normalizedElapsed, ImpactPulseDecayCurve curve)
{
	const float u = sanitizeFiniteRange(normalizedElapsed, 0.0f, 1.0f, 1.0f);
	if (u >= 1.0f)
		return 0.0f;

	const float remain = 1.0f - u;
	switch (curve)
	{
	case IPDC_Linear:
		return remain;

	case IPDC_QuadOut:
		return remain * remain;

	case IPDC_CubicOut:
		return remain * remain * remain;

	case IPDC_ExpoOut:
		{
			const float k = 5.0f;
			const float endVal = std::exp(-k);
			const float denom = 1.0f - endVal;
			if (!(denom > 0.0f))
				return 0.0f;
			return sanitizeFiniteRange((std::exp(-k * u) - endVal) / denom, 0.0f, 1.0f, 0.0f);
		}

	default:
		return remain * remain;
	}
}

ImpactFrameController::ImpactFrameController(const ImpactFrameConfig & config)
	: m_config(sanitizeConfig(config))
	, m_state()
	, m_enabled(false) // Default disabled: explicit opt-in required.
	, m_active(false)
	, m_intensityScale(1.0f)
	, m_elapsedSec(0.0f)
	, m_durationSec(0.0f)
	, m_peakIntensity(0.0f)
	, m_cooldownRemainingSec(0.0f)
{
}

void ImpactFrameController::setConfig(const ImpactFrameConfig & config)
{
	m_config = sanitizeConfig(config);
	if (m_cooldownRemainingSec > m_config.cooldownSec)
		m_cooldownRemainingSec = m_config.cooldownSec;
	if (m_active)
	{
		if (m_durationSec > m_config.maxDurationSec)
			m_durationSec = m_config.maxDurationSec;
		if (m_elapsedSec >= m_durationSec)
		{
			m_active = false;
			m_elapsedSec = 0.0f;
			m_durationSec = 0.0f;
			m_peakIntensity = 0.0f;
			m_state = ImpactFrameState();
		}
		else
		{
			recomputeState();
		}
	}
}

void ImpactFrameController::setEnabled(bool enabled)
{
	m_enabled = enabled;
	if (!m_enabled)
		reset();
}

void ImpactFrameController::setIntensityScale(float scale)
{
	m_intensityScale = sanitizeFiniteRange(scale, 0.0f, 1.0f, 0.0f);
	if (m_intensityScale <= 0.0f && m_active)
	{
		m_active = false;
		m_elapsedSec = 0.0f;
		m_durationSec = 0.0f;
		m_peakIntensity = 0.0f;
		m_state = ImpactFrameState();
	}
}

bool ImpactFrameController::startPulse(float intensity, float durationSec)
{
	if (!m_enabled || m_active || m_cooldownRemainingSec > 0.0f)
		return false;

	if (!isValidFinite(intensity) || !isValidFinite(durationSec))
		return false;

	const float clampedDuration = sanitizeFiniteRange(durationSec, 0.0f, m_config.maxDurationSec, 0.0f);
	const float scaledIntensity = sanitizeFiniteRange(intensity * m_intensityScale, 0.0f, 1.0f, 0.0f);

	if (clampedDuration <= 0.0f || scaledIntensity <= 0.0f)
		return false;

	m_active = true;
	m_elapsedSec = 0.0f;
	m_durationSec = clampedDuration;
	m_peakIntensity = scaledIntensity;
	m_cooldownRemainingSec = m_config.cooldownSec;
	recomputeState();
	return true;
}

bool ImpactFrameController::trigger(ImpactPulseKind kind)
{
	switch (kind)
	{
	case IPK_Heavy:
		return triggerHeavy(1.0f);
	case IPK_Critical:
		return triggerCritical(1.0f);
	case IPK_Custom:
		return triggerCritical(1.0f);
	default:
		return false;
	}
}

bool ImpactFrameController::triggerHeavy(float intensityScale)
{
	if (!isValidFinite(intensityScale) || intensityScale <= 0.0f)
		return false;
	const float clampedScale = sanitizeFiniteRange(intensityScale, 0.0f, 1.0f, 0.0f);
	return startPulse(m_config.heavyIntensity * clampedScale, m_config.heavyDurationSec);
}

bool ImpactFrameController::triggerCritical(float intensityScale)
{
	if (!isValidFinite(intensityScale) || intensityScale <= 0.0f)
		return false;
	const float clampedScale = sanitizeFiniteRange(intensityScale, 0.0f, 1.0f, 0.0f);
	return startPulse(m_config.criticalIntensity * clampedScale, m_config.criticalDurationSec);
}

bool ImpactFrameController::triggerCustom(float intensity, float durationSec)
{
	if (!isValidFinite(intensity) || !isValidFinite(durationSec))
		return false;
	return startPulse(intensity, durationSec);
}

void ImpactFrameController::recomputeState()
{
	if (!m_enabled || !m_active || m_durationSec <= 0.0f || m_elapsedSec >= m_durationSec)
	{
		m_state = ImpactFrameState();
		return;
	}

	const float u = sanitizeFiniteRange(m_elapsedSec / m_durationSec, 0.0f, 1.0f, 1.0f);
	const float env = evaluateDecay(u, m_config.decayCurve);
	const float intensity = sanitizeFiniteRange(m_peakIntensity * env, 0.0f, 1.0f, 0.0f);

	if (intensity <= 0.0f)
	{
		m_state = ImpactFrameState();
		return;
	}

	const float tintWeight = sanitizeFiniteRange(intensity * m_config.maxTintStrength, 0.0f, 1.0f, 0.0f);

	m_state.active             = true;
	m_state.pulseIntensity     = intensity;
	m_state.desaturation       = sanitizeFiniteRange(intensity * m_config.maxDesaturation, 0.0f, 1.0f, 0.0f);
	m_state.contrastMultiplier = 1.0f + intensity * m_config.maxContrastBoost;
	m_state.exposureMultiplier = 1.0f + intensity * m_config.maxExposureTintDelta;
	m_state.tintStrength       = tintWeight;
	m_state.tintR              = lerpf(1.0f, m_config.tintR, tintWeight);
	m_state.tintG              = lerpf(1.0f, m_config.tintG, tintWeight);
	m_state.tintB              = lerpf(1.0f, m_config.tintB, tintWeight);
}

ImpactFrameState ImpactFrameController::update(float frameDt)
{
	if (!m_enabled)
	{
		m_state = ImpactFrameState();
		return m_state;
	}

	const float safeDt = sanitizeFiniteDt(frameDt, m_config.maxDt);
	if (safeDt <= 0.0f)
		return m_state;

	if (m_cooldownRemainingSec > 0.0f)
	{
		m_cooldownRemainingSec -= safeDt;
		if (m_cooldownRemainingSec <= 0.0f)
			m_cooldownRemainingSec = 0.0f;
	}

	if (m_active)
	{
		m_elapsedSec += safeDt;
		if (m_elapsedSec >= m_durationSec)
		{
			m_active = false;
			m_elapsedSec = 0.0f;
			m_durationSec = 0.0f;
			m_peakIntensity = 0.0f;
			m_state = ImpactFrameState();
		}
		else
		{
			recomputeState();
		}
	}

	return m_state;
}

void ImpactFrameController::reset()
{
	m_state = ImpactFrameState();
	m_active = false;
	m_elapsedSec = 0.0f;
	m_durationSec = 0.0f;
	m_peakIntensity = 0.0f;
	m_cooldownRemainingSec = 0.0f;
}

float ImpactFrameController::getRemainingTimeSec() const
{
	if (!m_active || m_elapsedSec >= m_durationSec)
		return 0.0f;
	return m_durationSec - m_elapsedSec;
}

} // namespace gamefeel
} // namespace nextgen
} // namespace swg
