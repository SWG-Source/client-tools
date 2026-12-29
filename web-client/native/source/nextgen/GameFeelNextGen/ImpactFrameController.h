// ======================================================================
//
// ImpactFrameController.h
//
// Strictly client-side visual micro-pulse controller for heavy impacts
// and critical hits in SWG Next-Gen (Wave 5.1 Item #5).
//
// ARCHITECTURAL GUARANTEE:
//   This module is 100% client-side and purely cosmetic. It NEVER
//   modifies Clock, gameplay timing, hitstop authority, combat state,
//   physics, or network traffic.
//
//   Default state is DISABLED. When enabled and triggered, it emits a
//   bounded (<= 60 ms) monotonically decaying normalized pulse intensity
//   in [0, 1] plus optional subtle desaturation, contrast, exposure, and
//   tint scalars suitable for post-processing consumption.
//
// Zero heap allocations. Fixed-size POD state.
// Strict VS2013 (v120) / C++11 compatible. Zero external dependencies.
//
// ======================================================================

#ifndef INCLUDED_GameFeel_ImpactFrameController_H
#define INCLUDED_GameFeel_ImpactFrameController_H

#include "EasingCurves.h"

namespace swg
{
namespace nextgen
{
namespace gamefeel
{

enum ImpactPulseKind
{
	IPK_Heavy = 0,
	IPK_Critical,
	IPK_Custom
};

enum ImpactPulseDecayCurve
{
	IPDC_Linear = 0,
	IPDC_QuadOut,
	IPDC_CubicOut,
	IPDC_ExpoOut
};

struct ImpactFrameConfig
{
	float                 maxDurationSec;       // hard-clamped to <= 0.060s (60 ms)
	float                 heavyDurationSec;     // default 40 ms
	float                 criticalDurationSec;  // default 55 ms
	float                 heavyIntensity;       // [0, 1]
	float                 criticalIntensity;    // [0, 1]
	float                 cooldownSec;          // minimum interval before next accepted trigger
	float                 maxDesaturation;      // [0, 1] subtle desaturation blend at pulse=1
	float                 maxContrastBoost;     // [0, 1] additive contrast delta at pulse=1
	float                 maxExposureTintDelta; // [0, 0.5] additive exposure delta at pulse=1
	float                 maxTintStrength;      // [0, 1] blend weight toward tint RGB at pulse=1
	float                 tintR;                // [0, 2] subtle target tint R multiplier
	float                 tintG;                // [0, 2] subtle target tint G multiplier
	float                 tintB;                // [0, 2] subtle target tint B multiplier
	float                 maxDt;                // finite dt upper clamp (default 100 ms)
	ImpactPulseDecayCurve decayCurve;

	ImpactFrameConfig()
		: maxDurationSec(0.060f)
		, heavyDurationSec(0.040f)
		, criticalDurationSec(0.055f)
		, heavyIntensity(0.65f)
		, criticalIntensity(1.00f)
		, cooldownSec(0.200f)
		, maxDesaturation(0.18f)
		, maxContrastBoost(0.12f)
		, maxExposureTintDelta(0.06f)
		, maxTintStrength(0.10f)
		, tintR(1.00f)
		, tintG(0.96f)
		, tintB(0.90f)
		, maxDt(0.100f)
		, decayCurve(IPDC_QuadOut)
	{
	}
};

struct ImpactFrameState
{
	bool  active;
	float pulseIntensity;      // normalized [0, 1]
	float desaturation;        // [0, maxDesaturation], 0 when idle
	float contrastMultiplier;  // >= 1.0, 1.0 when idle
	float exposureMultiplier;  // >= 1.0, 1.0 when idle
	float tintStrength;        // [0, maxTintStrength], 0 when idle
	float tintR;               // 1.0 when idle
	float tintG;               // 1.0 when idle
	float tintB;               // 1.0 when idle

	ImpactFrameState()
		: active(false)
		, pulseIntensity(0.0f)
		, desaturation(0.0f)
		, contrastMultiplier(1.0f)
		, exposureMultiplier(1.0f)
		, tintStrength(0.0f)
		, tintR(1.0f)
		, tintG(1.0f)
		, tintB(1.0f)
	{
	}
};

class ImpactFrameController
{
public:

	static float hardMaxDurationSec() { return 0.060f; }

	explicit ImpactFrameController(const ImpactFrameConfig & config = ImpactFrameConfig());

	void setConfig(const ImpactFrameConfig & config);
	const ImpactFrameConfig & getConfig() const { return m_config; }

	// Disabled by default. Disabling immediately resets active pulse & cooldown.
	void setEnabled(bool enabled);
	bool isEnabled() const { return m_enabled; }

	// Global visual strength multiplier in [0, 1].
	void setIntensityScale(float scale);
	float getIntensityScale() const { return m_intensityScale; }

	// Triggers a bounded visual micro-pulse.
	// Returns false if disabled, already active, on cooldown, or intensity <= 0.
	bool trigger(ImpactPulseKind kind = IPK_Critical);
	bool triggerHeavy(float intensityScale = 1.0f);
	bool triggerCritical(float intensityScale = 1.0f);
	bool triggerCustom(float intensity, float durationSec);

	// Advances the pulse and cooldown timers with sanitized client frame dt.
	// NaN, +/-Inf, and negative/zero dt are safely ignored (treated as 0).
	ImpactFrameState update(float frameDt);

	// Immediately clears active pulse, cooldown, and output state. Preserves m_enabled/m_config.
	void reset();

	bool isActive() const { return m_active; }
	bool isOnCooldown() const { return m_cooldownRemainingSec > 0.0f; }

	float getPulseIntensity() const { return m_state.pulseIntensity; }
	float getDesaturation() const { return m_state.desaturation; }
	float getContrastMultiplier() const { return m_state.contrastMultiplier; }
	float getExposureMultiplier() const { return m_state.exposureMultiplier; }
	float getTintStrength() const { return m_state.tintStrength; }
	float getRemainingTimeSec() const;
	float getCooldownRemainingSec() const { return m_cooldownRemainingSec; }
	const ImpactFrameState & getState() const { return m_state; }

private:

	static ImpactFrameConfig sanitizeConfig(const ImpactFrameConfig & config);
	static float evaluateDecay(float normalizedElapsed, ImpactPulseDecayCurve curve);
	bool startPulse(float intensity, float durationSec);
	void recomputeState();

	ImpactFrameConfig m_config;
	ImpactFrameState  m_state;
	bool              m_enabled;
	bool              m_active;
	float             m_intensityScale;
	float             m_elapsedSec;
	float             m_durationSec;
	float             m_peakIntensity;
	float             m_cooldownRemainingSec;
};

} // namespace gamefeel
} // namespace nextgen
} // namespace swg

#endif // INCLUDED_GameFeel_ImpactFrameController_H
