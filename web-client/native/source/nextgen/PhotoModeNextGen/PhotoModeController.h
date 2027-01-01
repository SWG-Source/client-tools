// ======================================================================
//
// PhotoModeController.h
//
// Strictly client-side Photo Mode camera & optical override controller
// for SWG Next-Gen (Wave 5.2 Item #4).
//
// ARCHITECTURAL & SAFETY GUARANTEES:
//   - 100% client-side and purely cosmetic. NEVER mutates server state,
//     network traffic, physics, combat, Clock, or gameplay authority.
//   - Strictly leashed camera sphere (hard-clamped <= 15.0 m radius
//     around the anchor avatar position) so players can never spy
//     around walls, interiors, or arenas.
//   - Kill switch (`enabled`) defaults to FALSE. Exiting or disabling
//     restores the exact bit-for-bit saved gameplay camera state.
//   - Zero heap allocations anywhere (flat fixed-size POD state).
//   - Strictly VS2013 Update 5 (v120), C++98, and C++11 compatible.
//     Zero external SDK or platform dependencies.
//   - Full NaN, +/-Inf, negative-dt, and extreme-value sanitization.
//
// Coordinate convention matches SWG: left-handed, Y-up, +Z forward.
//
// ======================================================================

#ifndef INCLUDED_PhotoModeNextGen_PhotoModeController_H
#define INCLUDED_PhotoModeNextGen_PhotoModeController_H

#include <stdint.h>

namespace swg
{
namespace nextgen
{
namespace photomode
{

// ----------------------------------------------------------------------
// Minimal self-contained 3D vector (SWG LH, Y-up, +Z forward)
// ----------------------------------------------------------------------

struct PhotoVec3
{
	float x;
	float y;
	float z;

	PhotoVec3() : x(0.0f), y(0.0f), z(0.0f) {}
	PhotoVec3(float ix, float iy, float iz) : x(ix), y(iy), z(iz) {}
};

// ----------------------------------------------------------------------
// Color LUT preset override indices (9 presets: 0..8)
// ----------------------------------------------------------------------

enum PhotoModeLutPreset
{
	PML_Neutral  = 0,
	PML_Aces     = 1,
	PML_Tatooine = 2,
	PML_Hoth     = 3,
	PML_Cantina  = 4,
	PML_Station  = 5,
	PML_Protan   = 6,
	PML_Deutan   = 7,
	PML_Tritan   = 8,
	PML_Count    = 9
};

// ----------------------------------------------------------------------
// Optical, HUD, and post-process override parameters
// ----------------------------------------------------------------------

struct PhotoModeSettings
{
	float fovDeg;               // clamped [20.0, 110.0] degrees
	float rollDeg;              // clamped [-45.0, +45.0] degrees
	float apertureFStop;        // clamped [1.4, 22.0] f-stop (DoF)
	float focusDistanceMeters;  // clamped [0.25, 500.0] meters
	float exposureBiasEv;       // clamped [-3.0, +3.0] EV
	bool  hideHud;              // true hides client HUD while in photo mode
	bool  lutOverrideEnabled;   // true applies lutPresetIndex override
	int   lutPresetIndex;       // clamped [0, PML_Count - 1]

	PhotoModeSettings()
		: fovDeg(60.0f)
		, rollDeg(0.0f)
		, apertureFStop(5.6f)
		, focusDistanceMeters(5.0f)
		, exposureBiasEv(0.0f)
		, hideHud(false)
		, lutOverrideEnabled(false)
		, lutPresetIndex(PML_Neutral)
	{
	}
};

// ----------------------------------------------------------------------
// Full camera snapshot saved on enter() and restored verbatim on exit()
// ----------------------------------------------------------------------

struct PhotoModeCameraState
{
	PhotoVec3         positionWorld;
	float             yawDeg;
	float             pitchDeg;
	PhotoModeSettings settings;

	PhotoModeCameraState()
		: positionWorld()
		, yawDeg(0.0f)
		, pitchDeg(0.0f)
		, settings()
	{
	}
};

// ----------------------------------------------------------------------
// Controller configuration (all fields sanitized; leash hard <= 15.0 m)
// ----------------------------------------------------------------------

struct PhotoModeConfig
{
	float maxLeashRadiusMeters;   // hard-clamped [0.0, 15.0]
	float moveSpeedMetersPerSec;  // pan/elevation speed [0.0, 30.0]
	float orbitSpeedDegPerSec;    // orbit angular speed [0.0, 360.0]
	float lookSpeedDegPerSec;     // look angular speed [0.0, 360.0]
	float maxPitchDeg;            // clamped [10.0, 89.0] to avoid gimbal lock
	float maxDtSec;               // finite dt upper clamp [0.0, 1.0]
	bool  hideHudOnEnter;         // initial hideHud state when entering

	PhotoModeConfig()
		: maxLeashRadiusMeters(15.0f)
		, moveSpeedMetersPerSec(6.0f)
		, orbitSpeedDegPerSec(90.0f)
		, lookSpeedDegPerSec(90.0f)
		, maxPitchDeg(85.0f)
		, maxDtSec(0.100f)
		, hideHudOnEnter(true)
	{
	}
};

// ----------------------------------------------------------------------
// Per-frame client input (normalized/rate axes, all NaN/Inf sanitized)
// ----------------------------------------------------------------------

struct PhotoModeInput
{
	float panRight;          // [-1, +1] strafe along camera right axis
	float panForward;        // [-1, +1] move along camera horizontal/forward axis
	float elevation;         // [-1, +1] move along world +Y/-Y axis
	float lookYaw;           // [-1, +1] yaw camera in place (deg/sec * dt)
	float lookPitch;         // [-1, +1] pitch camera in place (deg/sec * dt)
	float orbitYaw;          // [-1, +1] orbit camera around anchor avatar (yaw)
	float orbitPitch;        // [-1, +1] orbit camera around anchor avatar (pitch)
	float fovDeltaDeg;       // direct FOV adjustment (degrees this frame)
	float rollDeltaDeg;      // direct roll adjustment (degrees this frame)
	float exposureDeltaEv;   // direct exposure bias adjustment (EV this frame)
	float focusDeltaMeters;  // direct focus distance adjustment (meters this frame)
	float apertureDeltaStop; // direct aperture f-stop adjustment (this frame)

	PhotoModeInput()
		: panRight(0.0f)
		, panForward(0.0f)
		, elevation(0.0f)
		, lookYaw(0.0f)
		, lookPitch(0.0f)
		, orbitYaw(0.0f)
		, orbitPitch(0.0f)
		, fovDeltaDeg(0.0f)
		, rollDeltaDeg(0.0f)
		, exposureDeltaEv(0.0f)
		, focusDeltaMeters(0.0f)
		, apertureDeltaStop(0.0f)
	{
	}
};

// ----------------------------------------------------------------------
// Client-side Photo Mode Camera Controller
// ----------------------------------------------------------------------

class PhotoModeController
{
public:

	// Hard safety constants (VS2013/C++98 compatible static inline getters).
	static float hardMaxLeashRadiusMeters() { return 15.0f; }
	static float minFovDeg()                { return 20.0f; }
	static float maxFovDeg()                { return 110.0f; }
	static float minRollDeg()               { return -45.0f; }
	static float maxRollDeg()               { return 45.0f; }
	static float minApertureFStop()         { return 1.4f; }
	static float maxApertureFStop()         { return 22.0f; }
	static float minFocusDistanceMeters()   { return 0.25f; }
	static float maxFocusDistanceMeters()   { return 500.0f; }
	static float minExposureBiasEv()        { return -3.0f; }
	static float maxExposureBiasEv()        { return 3.0f; }
	static int   lutPresetCount()           { return PML_Count; }

	// Static zero-allocation lookup for LUT preset display name.
	// Returns "Neutral" for out-of-range indices.
	static const char * getLutPresetName(int index);

	// Converts EV exposure bias (clamped to [-3, +3]) to linear multiplier 2^EV.
	static float computeExposureMultiplier(float exposureBiasEv);

	// Clamps candidateWorldPos strictly inside sphere(anchorWorldPos, radiusMeters)
	// where radiusMeters is itself hard-clamped to [0.0, 15.0].
	// Overflow- and NaN/Inf-safe (falls back to anchorWorldPos on invalid input).
	static PhotoVec3 clampToLeashSphere(
		const PhotoVec3 & candidateWorldPos,
		const PhotoVec3 & anchorWorldPos,
		float radiusMeters);

	// Computes camera basis vectors in SWG LH Y-up (+Z forward) convention.
	static void computeBasis(
		float yawDeg,
		float pitchDeg,
		float rollDeg,
		PhotoVec3 & outRight,
		PhotoVec3 & outUp,
		PhotoVec3 & outForward);

	// Constructor: kill switch defaults to disabled (enabled = false).
	explicit PhotoModeController(const PhotoModeConfig & config = PhotoModeConfig());

	void setConfig(const PhotoModeConfig & config);
	const PhotoModeConfig & getConfig() const { return m_config; }

	// Master kill switch (defaults to false).
	// Disabling while active cleanly exits and preserves exact saved gameplay state.
	void setEnabled(bool enabled);
	bool isEnabled() const { return m_enabled; }

	// Enters photo mode, saving exact gameplayCamera for verbatim restoration on exit().
	// Returns false if kill switch is disabled or already active.
	// Anchor defaults to safe finite position; initial photo camera position is
	// immediately clamped to <= maxLeashRadiusMeters around anchorWorldPos.
	bool enter(const PhotoModeCameraState & gameplayCamera, const PhotoVec3 & anchorWorldPos);

	// Exits photo mode and writes the exact saved gameplay camera state to outRestored.
	// Returns true if photo mode was active and outRestored received the restored state.
	bool exit(PhotoModeCameraState & outRestored);

	// Convenience exit() overload without output parameter.
	bool exit();

	bool isActive() const { return m_active; }

	// Advances photo camera pose and optical controls using sanitized dt and anchor.
	// When inactive or disabled, performs no movement and returns current camera state.
	PhotoModeCameraState update(
		const PhotoModeInput & input,
		const PhotoVec3 & anchorWorldPos,
		float dtSec);

	// Direct camera manipulation helpers (no-ops returning false when inactive).
	bool panLocal(float rightMeters, float forwardMeters, float elevationMeters);
	bool look(float deltaYawDeg, float deltaPitchDeg);
	bool orbitAroundAnchor(float deltaYawDeg, float deltaPitchDeg);
	bool setPositionWorld(const PhotoVec3 & positionWorld);
	bool setAnchorWorld(const PhotoVec3 & anchorWorld);
	bool resetPoseToGameplay();
	bool resetSettingsToDefaults();

	// Direct optical / post-process parameter setters (sanitized & clamped).
	// Effective immediately while active; returns false if inactive.
	bool setFovDeg(float fovDeg);
	bool setRollDeg(float rollDeg);
	bool setApertureFStop(float fStop);
	bool setFocusDistanceMeters(float meters);
	bool focusOnAnchor();
	bool setExposureBiasEv(float ev);
	bool setHideHud(bool hide);
	bool setLutOverride(bool enabled, int presetIndex);
	bool setLutPresetIndex(int presetIndex);
	bool setLutOverrideEnabled(bool enabled);

	// Read-only state queries.
	const PhotoModeCameraState & getCameraState() const        { return m_camera; }
	const PhotoModeCameraState & getSavedGameplayState() const { return m_savedGameplay; }
	const PhotoVec3 & getAnchorWorld() const                   { return m_anchorWorld; }
	float getDistanceFromAnchorMeters() const;
	float getExposureMultiplier() const;
	bool  isHudHidden() const;
	bool  isLutOverrideActive() const;
	int   getLutPresetIndex() const;
	uint32_t getEnterCount() const                             { return m_enterCount; }
	uint32_t getExitCount() const                              { return m_exitCount; }

	// True once after exit()/disable until consumed by caller or re-entered.
	bool hasPendingRestore() const { return m_restorePending; }
	bool consumePendingRestore(PhotoModeCameraState & outRestored);

private:

	static PhotoModeConfig sanitizeConfig(const PhotoModeConfig & config);
	static PhotoModeSettings sanitizeSettings(const PhotoModeSettings & settings, const PhotoModeSettings & fallback);
	void reClampToLeash();

	PhotoModeConfig      m_config;
	PhotoModeCameraState m_savedGameplay;
	PhotoModeCameraState m_camera;
	PhotoVec3            m_anchorWorld;
	uint32_t             m_enterCount;
	uint32_t             m_exitCount;
	bool                 m_enabled;
	bool                 m_active;
	bool                 m_restorePending;
};

} // namespace photomode
} // namespace nextgen
} // namespace swg

#endif // INCLUDED_PhotoModeNextGen_PhotoModeController_H
