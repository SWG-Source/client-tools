// ======================================================================
//
// XInputHaptics.cpp
//
// Strict VS2013 (v120) / C++11 compatible. Zero external SDK dependencies.
//
// ======================================================================

#include "XInputHaptics.h"

#if defined(_WIN32)
#  ifndef WIN32_LEAN_AND_MEAN
#    define WIN32_LEAN_AND_MEAN
#  endif
#  ifndef NOMINMAX
#    define NOMINMAX
#  endif
#  include <windows.h>
#endif

#if defined(__EMSCRIPTEN__)
// Browser build: the motors are driven by the page (clientObject/src/linux/XInputHaptics.cpp).
bool swgBrowserRumble(float strong, float weak, bool stop);
#endif

namespace swg
{
namespace nextgen
{
namespace gamefeel
{

namespace
{
	// ABI-compatible mirror of XINPUT_VIBRATION (avoids <xinput.h> dependency).
	struct XInputVibrationRaw
	{
		uint16_t leftMotorSpeed;
		uint16_t rightMotorSpeed;
	};

#if defined(_WIN32)
	typedef unsigned long (__stdcall * XInputSetStateFn)(unsigned long userIndex, XInputVibrationRaw * vibration);
	const unsigned long kErrorSuccess = 0ul;
	const unsigned long kErrorDeviceNotConnected = 1167ul;
#endif

	const float kMaxDt = 0.10f;
	const float kReconnectIntervalSec = 2.0f;

	inline uint16_t normalizedToRaw(float normalized)
	{
		if (!isFiniteF(normalized))
			return 0u;
		const float clamped = clamp01(normalized);
		return static_cast<uint16_t>(clamped * 65535.0f + 0.5f);
	}

	inline float evaluateDecay(float t, HapticDecayCurve curve)
	{
		const float x = clamp01(t);
		const float inv = 1.0f - x;
		switch (curve)
		{
		case HDC_Linear: return inv;
		case HDC_Quad:   return inv * inv;
		case HDC_Cubic:  return inv * inv * inv;
		case HDC_Expo:   return (x >= 1.0f) ? 0.0f : std::pow(2.0f, -8.0f * x);
		default:         return inv * inv;
		}
	}
}

const uint32_t XInputHaptics::kMaxActiveEffects;

// ----------------------------------------------------------------------
// Static helpers
// ----------------------------------------------------------------------

HapticEnvelope XInputHaptics::getPresetEnvelope(HapticEvent event)
{
	switch (event)
	{
	case HE_BlasterFire:
		return HapticEnvelope(0.18f, 0.42f, 0.005f, 0.015f, 0.070f, HDC_Expo);
	case HE_HeavyBlasterFire:
		return HapticEnvelope(0.45f, 0.60f, 0.008f, 0.025f, 0.130f, HDC_Expo);
	case HE_LightsaberSwing:
		return HapticEnvelope(0.08f, 0.22f, 0.025f, 0.040f, 0.120f, HDC_Quad);
	case HE_LightsaberClash:
		return HapticEnvelope(0.48f, 0.78f, 0.005f, 0.025f, 0.140f, HDC_Expo);
	case HE_MeleeHit:
		return HapticEnvelope(0.55f, 0.45f, 0.005f, 0.020f, 0.110f, HDC_Quad);
	case HE_MeleeHeavyHit:
		return HapticEnvelope(0.82f, 0.68f, 0.005f, 0.035f, 0.180f, HDC_Quad);
	case HE_CriticalHit:
		return HapticEnvelope(0.95f, 0.90f, 0.005f, 0.045f, 0.240f, HDC_Cubic);
	case HE_PlayerDamaged:
		return HapticEnvelope(0.65f, 0.35f, 0.006f, 0.025f, 0.160f, HDC_Quad);
	case HE_ShieldHit:
		return HapticEnvelope(0.28f, 0.72f, 0.005f, 0.020f, 0.140f, HDC_Expo);
	case HE_Explosion:
		return HapticEnvelope(1.00f, 0.55f, 0.010f, 0.080f, 0.480f, HDC_Expo);
	case HE_ShipEngineBoost:
		return HapticEnvelope(0.32f, 0.18f, 0.060f, 0.180f, 0.220f, HDC_Quad);
	case HE_ShipImpact:
		return HapticEnvelope(1.00f, 0.85f, 0.005f, 0.060f, 0.320f, HDC_Cubic);
	default:
		return HapticEnvelope();
	}
}

bool XInputHaptics::evaluateEnvelope(
	const HapticEnvelope & env,
	float elapsedTimeSec,
	float & outLeft,
	float & outRight)
{
	if (elapsedTimeSec < 0.0f)
	{
		outLeft = 0.0f;
		outRight = 0.0f;
		return true;
	}

	const float attack = maxf(env.attackSec, 0.0f);
	const float hold   = maxf(env.holdSec, 0.0f);
	const float decay  = maxf(env.decaySec, 0.0f);

	float gain = 0.0f;
	if (elapsedTimeSec < attack && attack > 1.0e-5f)
	{
		gain = clamp01(elapsedTimeSec / attack);
	}
	else if (elapsedTimeSec < attack + hold)
	{
		gain = 1.0f;
	}
	else if (elapsedTimeSec < attack + hold + decay && decay > 1.0e-5f)
	{
		const float decayT = (elapsedTimeSec - attack - hold) / decay;
		gain = evaluateDecay(decayT, env.decayCurve);
	}
	else
	{
		outLeft = 0.0f;
		outRight = 0.0f;
		return false;
	}

	outLeft  = clamp01(env.leftPeak)  * gain;
	outRight = clamp01(env.rightPeak) * gain;
	return true;
}

// ----------------------------------------------------------------------
// XInputHaptics lifecycle
// ----------------------------------------------------------------------

XInputHaptics::XInputHaptics()
	: m_dllModule(0)
	, m_setStateFn(0)
	, m_loadedDllName("")
	, m_enabled(true)
	, m_masterGain(1.0f)
	, m_userIndex(0)
	, m_connected(false)
	, m_reconnectCooldownSec(0.0f)
	, m_continuousLeft(0.0f)
	, m_continuousRight(0.0f)
	, m_currentLeft(0.0f)
	, m_currentRight(0.0f)
	, m_lastSentLeftRaw(0)
	, m_lastSentRightRaw(0)
{
}

XInputHaptics::~XInputHaptics()
{
	shutdown();
}

bool XInputHaptics::initialize()
{
	if (m_setStateFn != 0)
		return true;

#if defined(_WIN32)
	const char * const candidates[3] = { "xinput1_4.dll", "xinput1_3.dll", "xinput9_1_0.dll" };
	for (int i = 0; i < 3; ++i)
	{
		HMODULE mod = LoadLibraryA(candidates[i]);
		if (!mod)
			continue;

		FARPROC proc = GetProcAddress(mod, "XInputSetState");
		if (proc)
		{
			m_dllModule = reinterpret_cast<void *>(mod);
			m_setStateFn = reinterpret_cast<void *>(proc);
			m_loadedDllName = candidates[i];
			m_reconnectCooldownSec = 0.0f;
			// Probe controller connectivity gracefully without vibrating.
			pushMotorState(0.0f, 0.0f, true);
			return true;
		}

		FreeLibrary(mod);
	}
#elif defined(__EMSCRIPTEN__)
	m_setStateFn = reinterpret_cast<void *>(&swgBrowserRumble);
	m_loadedDllName = "browser";
	m_connected = true;
	return true;
#endif

	m_loadedDllName = "";
	m_connected = false;
	return false;
}

void XInputHaptics::shutdown()
{
	stopAll();

#if defined(_WIN32)
	if (m_dllModule != 0)
	{
		FreeLibrary(reinterpret_cast<HMODULE>(m_dllModule));
		m_dllModule = 0;
	}
#endif

	m_setStateFn = 0;
	m_loadedDllName = "";
	m_connected = false;
	m_reconnectCooldownSec = 0.0f;
}

void XInputHaptics::setEnabled(bool enabled)
{
	m_enabled = enabled;
	if (!m_enabled)
		stopAll();
}

void XInputHaptics::setMasterGain(float gain)
{
	m_masterGain = clampf(gain, 0.0f, 1.5f);
}

void XInputHaptics::setUserIndex(uint32_t userIndex)
{
	const uint32_t clamped = (userIndex < 4u) ? userIndex : 0u;
	if (clamped != m_userIndex)
	{
		pushMotorState(0.0f, 0.0f, true);
		m_userIndex = clamped;
		m_reconnectCooldownSec = 0.0f;
		m_lastSentLeftRaw = 0;
		m_lastSentRightRaw = 0;
	}
}

// ----------------------------------------------------------------------
// Triggers
// ----------------------------------------------------------------------

void XInputHaptics::triggerEvent(HapticEvent event, float intensityScale)
{
	const int eventIndex = static_cast<int>(event);
	if (!m_enabled || eventIndex < 0 || eventIndex >= static_cast<int>(HE_Count))
		return;
	triggerEnvelope(getPresetEnvelope(event), intensityScale);
}

void XInputHaptics::triggerEnvelope(const HapticEnvelope & envelope, float intensityScale)
{
	if (!m_enabled || !(intensityScale > 0.0f))
		return;

	const float clampedScale = clampf(intensityScale, 0.0f, 2.0f);

	// Choose first free slot; if full, replace the effect with the lowest remaining energy.
	int targetIdx = -1;
	float lowestRemaining = 1.0e9f;

	for (uint32_t i = 0; i < kMaxActiveEffects; ++i)
	{
		if (!m_effects[i].active)
		{
			targetIdx = static_cast<int>(i);
			break;
		}
		const float total = m_effects[i].env.attackSec + m_effects[i].env.holdSec + m_effects[i].env.decaySec;
		const float remaining = maxf(total - m_effects[i].elapsedSec, 0.0f);
		if (remaining < lowestRemaining)
		{
			lowestRemaining = remaining;
			targetIdx = static_cast<int>(i);
		}
	}

	if (targetIdx >= 0)
	{
		ActiveEffect & fx = m_effects[targetIdx];
		fx.env = envelope;
		fx.scale = clampedScale;
		fx.elapsedSec = 0.0f;
		fx.active = true;
	}
}

float XInputHaptics::triggerExplosion(
	float baseIntensity,
	float distanceM,
	float innerRadiusM,
	float outerRadiusM,
	float falloffPower)
{
	if (!m_enabled || !(baseIntensity > 0.0f))
		return 0.0f;

	if (!(distanceM >= 0.0f))
		return 0.0f;

	const float safeInner = maxf(innerRadiusM, 0.0f);
	const float safeOuter = maxf(outerRadiusM, safeInner);
	float atten = 0.0f;
	if (distanceM <= safeInner)
		atten = 1.0f;
	else if (distanceM < safeOuter && safeOuter > safeInner)
		atten = std::pow(clamp01(1.0f - (distanceM - safeInner) / (safeOuter - safeInner)), maxf(falloffPower, 0.01f));

	if (atten <= 0.01f)
		return 0.0f;

	triggerEvent(HE_Explosion, clampf(baseIntensity * atten, 0.0f, 1.5f));
	return atten;
}

void XInputHaptics::setContinuousRumble(float leftNormalized, float rightNormalized)
{
	m_continuousLeft  = clamp01(leftNormalized);
	m_continuousRight = clamp01(rightNormalized);
}

// ----------------------------------------------------------------------
// Update / Mix / Output
// ----------------------------------------------------------------------

void XInputHaptics::update(float dt)
{
	const float safeDt = sanitizeDt(dt, kMaxDt);

	if (m_reconnectCooldownSec > 0.0f)
		m_reconnectCooldownSec = maxf(0.0f, m_reconnectCooldownSec - safeDt);

	if (!m_enabled)
	{
		m_currentLeft = 0.0f;
		m_currentRight = 0.0f;
		pushMotorState(0.0f, 0.0f, false);
		return;
	}

	// Mix continuous baseline + active impulse/fade envelopes via per-motor max.
	// Per-motor max preserves crisp high-frequency pulses alongside heavy explosions
	// without clipping everything to 1.0 during dense combat.
	float mixedLeft  = m_continuousLeft;
	float mixedRight = m_continuousRight;

	for (uint32_t i = 0; i < kMaxActiveEffects; ++i)
	{
		ActiveEffect & fx = m_effects[i];
		if (!fx.active)
			continue;

		float sampleL = 0.0f;
		float sampleR = 0.0f;
		const bool alive = evaluateEnvelope(fx.env, fx.elapsedSec, sampleL, sampleR);
		if (alive)
		{
			mixedLeft  = maxf(mixedLeft,  clamp01(sampleL * fx.scale));
			mixedRight = maxf(mixedRight, clamp01(sampleR * fx.scale));
			fx.elapsedSec += safeDt;
		}
		else
		{
			fx.active = false;
		}
	}

	m_currentLeft  = clamp01(mixedLeft  * m_masterGain);
	m_currentRight = clamp01(mixedRight * m_masterGain);

	pushMotorState(m_currentLeft, m_currentRight, false);
}

void XInputHaptics::stopAll()
{
	for (uint32_t i = 0; i < kMaxActiveEffects; ++i)
		m_effects[i].active = false;

	m_continuousLeft = 0.0f;
	m_continuousRight = 0.0f;
	m_currentLeft = 0.0f;
	m_currentRight = 0.0f;

	pushMotorState(0.0f, 0.0f, true);
}

bool XInputHaptics::pushMotorState(float leftNorm, float rightNorm, bool forceWrite)
{
	if (m_setStateFn == 0)
		return false;

	const uint16_t rawL = normalizedToRaw(leftNorm);
	const uint16_t rawR = normalizedToRaw(rightNorm);

	if (!m_connected && m_reconnectCooldownSec > 0.0f)
		return false;

#if defined(__EMSCRIPTEN__)
	// The page plays short pieces, so a level that stays the same has to be sent again; swgBrowserRumble spaces them out.
	bool const silent = rawL == 0 && rawR == 0;
	if (silent && !forceWrite && m_lastSentLeftRaw == 0 && m_lastSentRightRaw == 0)
		return true;
	if (swgBrowserRumble(leftNorm, rightNorm, silent))
	{
		m_lastSentLeftRaw = rawL;
		m_lastSentRightRaw = rawR;
	}
	return true;
#endif

	if (!forceWrite && m_connected && rawL == m_lastSentLeftRaw && rawR == m_lastSentRightRaw)
		return true;

#if defined(_WIN32)
	XInputVibrationRaw vib;
	vib.leftMotorSpeed = rawL;
	vib.rightMotorSpeed = rawR;

	const XInputSetStateFn fn = reinterpret_cast<XInputSetStateFn>(m_setStateFn);
	const unsigned long rc = fn(static_cast<unsigned long>(m_userIndex), &vib);
	if (rc == kErrorSuccess)
	{
		m_connected = true;
		m_reconnectCooldownSec = 0.0f;
		m_lastSentLeftRaw = rawL;
		m_lastSentRightRaw = rawR;
		return true;
	}
	if (rc == kErrorDeviceNotConnected)
	{
		m_connected = false;
		m_reconnectCooldownSec = kReconnectIntervalSec;
		m_lastSentLeftRaw = 0;
		m_lastSentRightRaw = 0;
		return false;
	}
	// Other transient error: back off briefly.
	m_connected = false;
	m_reconnectCooldownSec = kReconnectIntervalSec;
	return false;
#else
	(void)rawL;
	(void)rawR;
	(void)forceWrite;
	return false;
#endif
}

uint32_t XInputHaptics::getActiveEffectCount() const
{
	uint32_t count = 0;
	for (uint32_t i = 0; i < kMaxActiveEffects; ++i)
	{
		if (m_effects[i].active)
			++count;
	}
	return count;
}

} // namespace gamefeel
} // namespace nextgen
} // namespace swg
