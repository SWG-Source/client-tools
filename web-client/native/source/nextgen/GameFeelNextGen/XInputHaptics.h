// ======================================================================
//
// XInputHaptics.h
//
// Dynamic XInput rumble driver with impulse/fade envelope mixing for
// SWG Next-Gen.
//
// ZERO external SDK dependencies:
//   - Dynamically loads "xinput1_4.dll" (Windows 8+/10/11) with fallback
//     to "xinput9_1_0.dll" (Vista/7+ inbox) via LoadLibraryA / GetProcAddress.
//   - Never requires <xinput.h> or xinput.lib at compile/link time.
//   - Gracefully no-ops when no DLL or gamepad is present, with reconnect
//     backoff to avoid per-frame driver polling overhead.
//   - Compiles cleanly as a pure envelope mixer on non-Windows targets.
//
// Strict VS2013 (v120) / C++11 compatible.
//
// ======================================================================

#ifndef INCLUDED_GameFeel_XInputHaptics_H
#define INCLUDED_GameFeel_XInputHaptics_H

#include "EasingCurves.h"

namespace swg
{
namespace nextgen
{
namespace gamefeel
{

enum HapticDecayCurve
{
	HDC_Linear = 0,
	HDC_Quad,
	HDC_Cubic,
	HDC_Expo
};

struct HapticEnvelope
{
	float            leftPeak;    // low-frequency heavy motor [0, 1]
	float            rightPeak;   // high-frequency crisp motor [0, 1]
	float            attackSec;   // ramp-up time (seconds)
	float            holdSec;     // sustain time at peak (seconds)
	float            decaySec;    // fade-out time (seconds)
	HapticDecayCurve decayCurve;

	HapticEnvelope()
		: leftPeak(0.0f)
		, rightPeak(0.0f)
		, attackSec(0.0f)
		, holdSec(0.0f)
		, decaySec(0.10f)
		, decayCurve(HDC_Quad)
	{
	}

	HapticEnvelope(
		float inLeftPeak,
		float inRightPeak,
		float inAttackSec,
		float inHoldSec,
		float inDecaySec,
		HapticDecayCurve inDecayCurve = HDC_Quad)
		: leftPeak(inLeftPeak)
		, rightPeak(inRightPeak)
		, attackSec(inAttackSec)
		, holdSec(inHoldSec)
		, decaySec(inDecaySec)
		, decayCurve(inDecayCurve)
	{
	}
};

enum HapticEvent
{
	HE_BlasterFire = 0,
	HE_HeavyBlasterFire,
	HE_LightsaberSwing,
	HE_LightsaberClash,
	HE_MeleeHit,
	HE_MeleeHeavyHit,
	HE_CriticalHit,
	HE_PlayerDamaged,
	HE_ShieldHit,
	HE_Explosion,
	HE_ShipEngineBoost,
	HE_ShipImpact,
	HE_Count
};

class XInputHaptics
{
public:

	static const uint32_t kMaxActiveEffects = 16;

	XInputHaptics();
	~XInputHaptics();

	// Dynamically loads xinput1_4.dll (fallback: xinput9_1_0.dll) and prepares driver.
	// Safe to call multiple times; returns true if XInput runtime is available.
	bool initialize();

	// Stops all rumble motors cleanly and frees the loaded XInput DLL.
	void shutdown();

	void setEnabled(bool enabled);
	bool isEnabled() const { return m_enabled; }

	void setMasterGain(float gain);
	float getMasterGain() const { return m_masterGain; }

	void setUserIndex(uint32_t userIndex);
	uint32_t getUserIndex() const { return m_userIndex; }

	// Triggers a preset haptic event scaled by intensityScale in [0, 2].
	void triggerEvent(HapticEvent event, float intensityScale = 1.0f);

	// Triggers a custom impulse/fade envelope scaled by intensityScale in [0, 2].
	void triggerEnvelope(const HapticEnvelope & envelope, float intensityScale = 1.0f);

	// Distance-attenuated explosion rumble (low-frequency punch + expo tail).
	// Returns the attenuation factor applied (0 if outside outerRadiusM).
	float triggerExplosion(
		float baseIntensity,
		float distanceM,
		float innerRadiusM,
		float outerRadiusM,
		float falloffPower = 2.0f);

	// Sustained background rumble (e.g. starship booster / speeder vibration).
	// Set both to 0 to stop continuous channel.
	void setContinuousRumble(float leftNormalized, float rightNormalized);

	// Advances all active envelopes, mixes channels, and pushes to XInputSetState
	// only when motor values change or heartbeat/reconnect is due.
	void update(float dt);

	// Immediately cancels all active effects and zeros controller motors.
	void stopAll();

	// Returns default envelope definition for a given preset event.
	static HapticEnvelope getPresetEnvelope(HapticEvent event);

	// Evaluates an envelope at elapsedTimeSec into (outLeft, outRight) in [0, 1].
	// Returns true while the envelope is still active; false once completed.
	static bool evaluateEnvelope(
		const HapticEnvelope & env,
		float elapsedTimeSec,
		float & outLeft,
		float & outRight);

	// Diagnostics / telemetry
	bool        isLibraryLoaded() const { return m_setStateFn != 0; }
	const char * getLoadedDllName() const { return m_loadedDllName; }
	bool        isControllerConnected() const { return m_connected; }
	float       getCurrentLeftMotor() const { return m_currentLeft; }
	float       getCurrentRightMotor() const { return m_currentRight; }
	uint32_t    getActiveEffectCount() const;

private:

	XInputHaptics(const XInputHaptics &);
	XInputHaptics & operator=(const XInputHaptics &);

	struct ActiveEffect
	{
		HapticEnvelope env;
		float          scale;
		float          elapsedSec;
		bool           active;

		ActiveEffect()
			: env()
			, scale(1.0f)
			, elapsedSec(0.0f)
			, active(false)
		{
		}
	};

	bool pushMotorState(float leftNorm, float rightNorm, bool forceWrite);

	void *       m_dllModule;
	void *       m_setStateFn;
	const char * m_loadedDllName;

	bool         m_enabled;
	float        m_masterGain;
	uint32_t     m_userIndex;

	bool         m_connected;
	float        m_reconnectCooldownSec;

	float        m_continuousLeft;
	float        m_continuousRight;

	float        m_currentLeft;
	float        m_currentRight;
	uint16_t     m_lastSentLeftRaw;
	uint16_t     m_lastSentRightRaw;

	ActiveEffect m_effects[kMaxActiveEffects];
};

} // namespace gamefeel
} // namespace nextgen
} // namespace swg

#endif
