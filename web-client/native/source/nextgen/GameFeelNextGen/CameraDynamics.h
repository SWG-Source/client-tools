// ======================================================================
//
// CameraDynamics.h
//
// Modern camera dynamics & optical model for SWG Next-Gen (Wave 3 wiring
// into FreeChaseCamera.cpp / GameCamera.cpp):
//   1. CameraFollowSmoother  - Critically-damped lag/smoothing for target
//                              position, shoulder offset, zoom, yaw, pitch
//                              (replaces legacy framerate-dependent lerp).
//   2. CameraLookAhead       - Velocity & bounded combat-target look-ahead.
//   3. DynamicFovController  - Sprint / speeder / starship booster FOV kick
//                              with asymmetric damping and hard clamps.
//   4. PhysicalCameraModel   - Aperture (f-stop), shutter, ISO -> EV100,
//                              linear exposure multiplier, focal length /
//                              sensor width -> hFov/vFov, thin-lens DoF
//                              Circle of Confusion & hyperfocal range.
//
// Strict VS2013 (v120) / C++11 compatible. Zero external dependencies.
//
// ======================================================================

#ifndef INCLUDED_GameFeel_CameraDynamics_H
#define INCLUDED_GameFeel_CameraDynamics_H

#include "EasingCurves.h"

namespace swg
{
namespace nextgen
{
namespace gamefeel
{

// ----------------------------------------------------------------------
// 1. CameraFollowSmoother (critically-damped FreeChaseCamera smoothing)
// ----------------------------------------------------------------------

struct CameraFollowConfig
{
	float positionSmoothTimeXZ; // horizontal follow settle time (seconds)
	float positionSmoothTimeY;  // vertical follow settle time (seconds)
	float offsetSmoothTime;     // posture / shoulder offset settle time
	float zoomSmoothTime;       // zoom distance settle time
	float yawSmoothTime;        // yaw settle time (angle-wrapped)
	float pitchSmoothTime;      // pitch settle time
	float maxPositionLagMeters; // hard tether preventing camera from falling behind vehicles/ships
	float maxPositionSpeed;     // <= 0 disables speed cap
	float maxDt;

	CameraFollowConfig()
		: positionSmoothTimeXZ(0.08f)
		, positionSmoothTimeY(0.11f)
		, offsetSmoothTime(0.16f)
		, zoomSmoothTime(0.12f)
		, yawSmoothTime(0.05f)
		, pitchSmoothTime(0.05f)
		, maxPositionLagMeters(6.0f)
		, maxPositionSpeed(-1.0f)
		, maxDt(0.10f)
	{
	}
};

struct CameraFollowTarget
{
	Vec3  position_w;
	Vec3  offset_l; // camera/shoulder offset (x, y, z)
	float zoom;
	float yawRad;
	float pitchRad;

	CameraFollowTarget()
		: position_w()
		, offset_l()
		, zoom(4.0f)
		, yawRad(0.0f)
		, pitchRad(0.0f)
	{
	}
};

struct CameraFollowOutput
{
	Vec3  position_w;
	Vec3  offset_l;
	float zoom;
	float yawRad;
	float pitchRad;

	CameraFollowOutput()
		: position_w()
		, offset_l()
		, zoom(4.0f)
		, yawRad(0.0f)
		, pitchRad(0.0f)
	{
	}
};

class CameraFollowSmoother
{
public:

	explicit CameraFollowSmoother(const CameraFollowConfig & config = CameraFollowConfig());

	void setConfig(const CameraFollowConfig & config) { m_config = config; }
	const CameraFollowConfig & getConfig() const { return m_config; }

	// Instantly snap all camera springs (teleports, zoning, initial frame).
	void snapTo(const CameraFollowTarget & target);

	// Advance critically-damped springs toward target.
	CameraFollowOutput update(const CameraFollowTarget & target, float dt);

	bool isInitialized() const { return m_initialized; }
	CameraFollowOutput getCurrent() const;

private:

	CameraFollowConfig m_config;
	bool               m_initialized;
	SpringState1D      m_posX;
	SpringState1D      m_posY;
	SpringState1D      m_posZ;
	SpringState3D      m_offset;
	SpringState1D      m_zoom;
	SpringState1D      m_yaw;
	SpringState1D      m_pitch;
};

// ----------------------------------------------------------------------
// 2. CameraLookAhead (velocity + combat-target lead bias)
// ----------------------------------------------------------------------

struct LookAheadConfig
{
	float velocityLeadTimeSec;   // seconds of motion projected forward
	float velocityDeadzoneSpeed; // m/s below which velocity lead stays zero
	float maxVelocityLeadMeters; // hard cap on velocity look-ahead magnitude
	float velocityVerticalScale; // 0 = horizontal only, 1 = full 3D velocity lead
	float velocitySmoothLambda;  // exponential damping rate for velocity lead

	float targetWeight;          // fraction of vector toward combat target [0, 0.5 typical]
	float maxTargetBiasMeters;   // hard cap on combat-target offset
	float targetInnerRangeM;     // full bias inside this distance
	float targetOuterRangeM;     // bias smoothly fades to 0 beyond this distance
	float targetSmoothLambda;    // exponential damping rate for target bias

	float maxCombinedMeters;     // final safety clamp on combined offset
	float maxDt;

	LookAheadConfig()
		: velocityLeadTimeSec(0.22f)
		, velocityDeadzoneSpeed(1.25f)
		, maxVelocityLeadMeters(2.5f)
		, velocityVerticalScale(0.25f)
		, velocitySmoothLambda(7.5f)
		, targetWeight(0.22f)
		, maxTargetBiasMeters(2.2f)
		, targetInnerRangeM(18.0f)
		, targetOuterRangeM(55.0f)
		, targetSmoothLambda(5.5f)
		, maxCombinedMeters(3.5f)
		, maxDt(0.10f)
	{
	}
};

class CameraLookAhead
{
public:

	explicit CameraLookAhead(const LookAheadConfig & config = LookAheadConfig());

	void setConfig(const LookAheadConfig & config) { m_config = config; }
	const LookAheadConfig & getConfig() const { return m_config; }

	void setEnabled(bool enabled);
	bool isEnabled() const { return m_enabled; }

	Vec3 update(
		const Vec3 & ownerPos_w,
		const Vec3 & ownerVelocity_w,
		bool hasCombatTarget,
		const Vec3 & combatTargetPos_w,
		float dt);

	void reset();
	const Vec3 & getCurrentOffset() const { return m_combinedOffset_w; }

private:

	LookAheadConfig m_config;
	bool            m_enabled;
	Vec3            m_velocityOffset_w;
	Vec3            m_targetOffset_w;
	Vec3            m_combinedOffset_w;
};

// ----------------------------------------------------------------------
// 3. DynamicFovController (sprint / vehicle / starship booster FOV kick)
// ----------------------------------------------------------------------

struct DynamicFovConfig
{
	float minFovDeg;             // safety lower bound
	float maxFovDeg;             // safety upper bound
	float speedStartMps;         // speed where dynamic widening begins
	float speedFullMps;          // speed where maxSpeedFovDeltaDeg is reached
	float maxSpeedFovDeltaDeg;   // continuous speed widening (deg)
	float sprintBonusDeg;        // extra FOV while sprinting on foot
	float boosterBonusDeg;       // extra FOV while starship booster / speeder boost active
	float engageLambda;          // damping when widening (snappy punch)
	float releaseLambda;         // damping when relaxing back to base FOV
	float kickDecayLambda;       // exponential decay for transient impulse kicks
	float maxDt;

	DynamicFovConfig()
		: minFovDeg(30.0f)
		, maxFovDeg(120.0f)
		, speedStartMps(4.0f)
		, speedFullMps(45.0f)
		, maxSpeedFovDeltaDeg(12.0f)
		, sprintBonusDeg(5.5f)
		, boosterBonusDeg(14.0f)
		, engageLambda(9.5f)
		, releaseLambda(5.5f)
		, kickDecayLambda(10.0f)
		, maxDt(0.10f)
	{
	}
};

class DynamicFovController
{
public:

	explicit DynamicFovController(const DynamicFovConfig & config = DynamicFovConfig());

	void setConfig(const DynamicFovConfig & config) { m_config = config; }
	const DynamicFovConfig & getConfig() const { return m_config; }

	void setEnabled(bool enabled);
	bool isEnabled() const { return m_enabled; }

	// Adds a transient FOV punch (positive widens, negative zooms in slightly).
	void addFovKick(float deltaDeg);

	// Snap current dynamic delta directly to zero.
	void reset(float baseFovDeg);

	// Returns final horizontal FOV in degrees.
	float updateDeg(
		float baseFovDeg,
		float speedMps,
		bool isSprinting,
		bool isBoosterActive,
		float dt);

	// Convenience radian wrapper.
	float updateRad(
		float baseFovRad,
		float speedMps,
		bool isSprinting,
		bool isBoosterActive,
		float dt);

	float getCurrentDeltaDeg() const { return m_currentDeltaDeg + m_kickDeg; }
	float getCurrentFovDeg() const { return m_currentFovDeg; }

private:

	DynamicFovConfig m_config;
	bool             m_enabled;
	float            m_currentDeltaDeg;
	float            m_kickDeg;
	float            m_currentFovDeg;
};

// ----------------------------------------------------------------------
// 4. PhysicalCameraModel (EV100, optics, DoF Circle of Confusion)
// ----------------------------------------------------------------------

struct PhysicalCameraParams
{
	float focalLengthMm;          // e.g. 35mm, 50mm, 85mm
	float sensorWidthMm;          // full-frame 35mm = 36.0mm
	float sensorHeightMm;         // full-frame 35mm 16:9 ~ 20.25mm, 3:2 = 24.0mm
	float apertureFStop;          // N (f/1.4 .. f/22)
	float shutterSpeedSec;        // t in seconds (e.g. 1/125 = 0.008f)
	float iso;                    // ISO film/sensor speed (e.g. 100.0f)
	float exposureCompensationEV; // artist / player EV trim (+/- stops)
	float focusDistanceM;         // distance to focal plane (meters)
	float acceptableCoCMm;        // circle of confusion threshold for DoF limits

	PhysicalCameraParams()
		: focalLengthMm(35.0f)
		, sensorWidthMm(36.0f)
		, sensorHeightMm(20.25f)
		, apertureFStop(4.0f)
		, shutterSpeedSec(1.0f / 125.0f)
		, iso(100.0f)
		, exposureCompensationEV(0.0f)
		, focusDistanceM(10.0f)
		, acceptableCoCMm(0.030f) // classic 35mm full-frame CoC criterion
	{
	}
};

struct PhysicalCameraSnapshot
{
	float ev100;
	float exposureScale;       // SBS linear multiplier 1 / (1.2 * 2^EV100)
	float horizontalFovRad;
	float verticalFovRad;
	float hyperfocalDistanceM;
	float dofNearM;            // near sharp limit (meters)
	float dofFarM;             // far sharp limit (meters; large finite value if beyond hyperfocal)

	PhysicalCameraSnapshot()
		: ev100(0.0f)
		, exposureScale(1.0f)
		, horizontalFovRad(1.0f)
		, verticalFovRad(0.6f)
		, hyperfocalDistanceM(0.0f)
		, dofNearM(0.0f)
		, dofFarM(0.0f)
	{
	}
};

class PhysicalCameraModel
{
public:

	// Standard EV100 = log2(N^2 / t) - log2(ISO / 100)
	static float computeEV100(
		float apertureFStop,
		float shutterSpeedSec,
		float iso,
		float exposureCompensationEV = 0.0f);

	// Saturation-based speed (SBS) exposure multiplier matching Frostbite/UE convention:
	//   L_max = (78 / (q * S)) * (N^2 / t), with q=0.65 -> 1.2 * 2^EV100
	static float computeExposureScaleFromEV100(float ev100);

	// Optics: focal length & sensor dimensions <-> FOV.
	static float computeHorizontalFovRad(float focalLengthMm, float sensorWidthMm);
	static float computeVerticalFovRad(float focalLengthMm, float sensorHeightMm);
	static float computeFocalLengthFromFovRad(float horizontalFovRad, float sensorWidthMm);

	// Signed thin-lens Circle of Confusion on the sensor plane (in mm).
	// Positive = behind focal plane (background blur), negative = in front (foreground blur).
	static float computeSignedCoCMm(
		float focusDistanceM,
		float objectDistanceM,
		float focalLengthMm,
		float apertureFStop);

	// Unsigned CoC diameter normalized to sensor width (0..1+) or pixel radius.
	static float computeNormalizedCoC(
		float focusDistanceM,
		float objectDistanceM,
		float focalLengthMm,
		float apertureFStop,
		float sensorWidthMm);

	// Hyperfocal distance in meters (distance beyond which infinity is acceptably sharp).
	static float computeHyperfocalDistanceM(
		float focalLengthMm,
		float apertureFStop,
		float acceptableCoCMm = 0.030f);

	// Near and far depth-of-field sharp limits in meters.
	static void computeDepthOfFieldRangeM(
		float focusDistanceM,
		float focalLengthMm,
		float apertureFStop,
		float acceptableCoCMm,
		float & outNearM,
		float & outFarM);

	// Computes full camera optical/exposure snapshot in one call.
	static PhysicalCameraSnapshot evaluate(const PhysicalCameraParams & params);
};

} // namespace gamefeel
} // namespace nextgen
} // namespace swg

#endif
