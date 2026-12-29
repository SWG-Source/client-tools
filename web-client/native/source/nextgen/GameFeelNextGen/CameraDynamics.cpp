// ======================================================================
//
// CameraDynamics.cpp
//
// Strict VS2013 (v120) / C++11 compatible. Zero external dependencies.
//
// ======================================================================

#include "CameraDynamics.h"

namespace swg
{
namespace nextgen
{
namespace gamefeel
{

namespace
{
	const float kLn2 = 0.69314718055994530942f;
	const float kSbsNormalizationFactor = 1.2f;
	const float kInfiniteDistanceM = 1.0e6f;

	inline float safeLog2(float x)
	{
		return std::log(maxf(x, 1.0e-8f)) / kLn2;
	}
}

// ======================================================================
// CameraFollowSmoother
// ======================================================================

CameraFollowSmoother::CameraFollowSmoother(const CameraFollowConfig & config)
	: m_config(config)
	, m_initialized(false)
	, m_posX()
	, m_posY()
	, m_posZ()
	, m_offset()
	, m_zoom(4.0f)
	, m_yaw()
	, m_pitch()
{
}

void CameraFollowSmoother::snapTo(const CameraFollowTarget & target)
{
	m_posX.snap(target.position_w.x);
	m_posY.snap(target.position_w.y);
	m_posZ.snap(target.position_w.z);
	m_offset.snap(target.offset_l);
	m_zoom.snap(target.zoom);
	m_yaw.snap(wrapAnglePi(target.yawRad));
	m_pitch.snap(target.pitchRad);
	m_initialized = true;
}

CameraFollowOutput CameraFollowSmoother::update(const CameraFollowTarget & target, float dt)
{
	if (!m_initialized)
	{
		snapTo(target);
		return getCurrent();
	}

	const float safeDt = sanitizeDt(dt, m_config.maxDt);
	if (safeDt > 0.0f)
	{
		criticallyDampedSpring(m_posX, target.position_w.x, m_config.positionSmoothTimeXZ, safeDt, m_config.maxPositionSpeed);
		criticallyDampedSpring(m_posY, target.position_w.y, m_config.positionSmoothTimeY,  safeDt, m_config.maxPositionSpeed);
		criticallyDampedSpring(m_posZ, target.position_w.z, m_config.positionSmoothTimeXZ, safeDt, m_config.maxPositionSpeed);

		// Hard tether prevents fast speeders/starships from outrunning the spring.
		if (m_config.maxPositionLagMeters > 0.0f)
		{
			const Vec3 currentPos(m_posX.value, m_posY.value, m_posZ.value);
			const Vec3 delta = currentPos - target.position_w;
			const float distSq = lengthSq(delta);
			const float maxLag = m_config.maxPositionLagMeters;
			if (distSq > maxLag * maxLag)
			{
				const Vec3 clamped = target.position_w + delta * (maxLag / std::sqrt(distSq));
				m_posX.value = clamped.x;
				m_posY.value = clamped.y;
				m_posZ.value = clamped.z;
			}
		}

		criticallyDampedSpringVec3(m_offset, target.offset_l, m_config.offsetSmoothTime, safeDt);
		criticallyDampedSpring(m_zoom, target.zoom, m_config.zoomSmoothTime, safeDt);
		criticallyDampedSpringAngle(m_yaw, target.yawRad, m_config.yawSmoothTime, safeDt);
		criticallyDampedSpring(m_pitch, target.pitchRad, m_config.pitchSmoothTime, safeDt);
	}

	return getCurrent();
}

CameraFollowOutput CameraFollowSmoother::getCurrent() const
{
	CameraFollowOutput out;
	out.position_w = Vec3(m_posX.value, m_posY.value, m_posZ.value);
	out.offset_l   = m_offset.value;
	out.zoom       = m_zoom.value;
	out.yawRad     = m_yaw.value;
	out.pitchRad   = m_pitch.value;
	return out;
}

// ======================================================================
// CameraLookAhead
// ======================================================================

CameraLookAhead::CameraLookAhead(const LookAheadConfig & config)
	: m_config(config)
	, m_enabled(true)
	, m_velocityOffset_w()
	, m_targetOffset_w()
	, m_combinedOffset_w()
{
}

void CameraLookAhead::setEnabled(bool enabled)
{
	m_enabled = enabled;
	if (!m_enabled)
		reset();
}

void CameraLookAhead::reset()
{
	m_velocityOffset_w = Vec3();
	m_targetOffset_w = Vec3();
	m_combinedOffset_w = Vec3();
}

Vec3 CameraLookAhead::update(
	const Vec3 & ownerPos_w,
	const Vec3 & ownerVelocity_w,
	bool hasCombatTarget,
	const Vec3 & combatTargetPos_w,
	float dt)
{
	if (!m_enabled)
	{
		m_combinedOffset_w = Vec3();
		return m_combinedOffset_w;
	}

	const float safeDt = sanitizeDt(dt, m_config.maxDt);

	// 1. Velocity look-ahead
	Vec3 desiredVelOffset;
	const float speed = length(ownerVelocity_w);
	if (speed > m_config.velocityDeadzoneSpeed)
	{
		Vec3 scaledVel(
			ownerVelocity_w.x,
			ownerVelocity_w.y * clamp01(m_config.velocityVerticalScale),
			ownerVelocity_w.z);
		desiredVelOffset = scaledVel * maxf(m_config.velocityLeadTimeSec, 0.0f);

		const float leadLenSq = lengthSq(desiredVelOffset);
		const float maxLead = maxf(m_config.maxVelocityLeadMeters, 0.0f);
		if (leadLenSq > maxLead * maxLead && leadLenSq > 1.0e-8f)
		{
			desiredVelOffset *= maxLead / std::sqrt(leadLenSq);
		}
	}

	// 2. Bounded combat-target look-ahead bias
	Vec3 desiredTargetOffset;
	if (hasCombatTarget && m_config.targetWeight > 0.0f && m_config.maxTargetBiasMeters > 0.0f)
	{
		const Vec3 toTarget = combatTargetPos_w - ownerPos_w;
		const float dist = length(toTarget);
		if (dist > 1.0e-3f && dist < m_config.targetOuterRangeM)
		{
			const float rangeFade = (dist <= m_config.targetInnerRangeM)
				? 1.0f
				: (1.0f - smootherstepRange(m_config.targetInnerRangeM, m_config.targetOuterRangeM, dist));

			const float biasMag = minf(
				dist * clampf(m_config.targetWeight, 0.0f, 0.75f),
				m_config.maxTargetBiasMeters) * rangeFade;

			desiredTargetOffset = (toTarget / dist) * biasMag;
		}
	}

	if (safeDt > 0.0f)
	{
		m_velocityOffset_w = expDampVec3(m_velocityOffset_w, desiredVelOffset, m_config.velocitySmoothLambda, safeDt);
		m_targetOffset_w   = expDampVec3(m_targetOffset_w,   desiredTargetOffset, m_config.targetSmoothLambda, safeDt);
	}

	Vec3 combined = m_velocityOffset_w + m_targetOffset_w;
	const float combinedLenSq = lengthSq(combined);
	const float maxCombined = maxf(m_config.maxCombinedMeters, 0.0f);
	if (maxCombined > 0.0f && combinedLenSq > maxCombined * maxCombined)
	{
		combined *= maxCombined / std::sqrt(combinedLenSq);
	}

	m_combinedOffset_w = combined;
	return m_combinedOffset_w;
}

// ======================================================================
// DynamicFovController
// ======================================================================

DynamicFovController::DynamicFovController(const DynamicFovConfig & config)
	: m_config(config)
	, m_enabled(true)
	, m_currentDeltaDeg(0.0f)
	, m_kickDeg(0.0f)
	, m_currentFovDeg(60.0f)
{
}

void DynamicFovController::setEnabled(bool enabled)
{
	m_enabled = enabled;
	if (!m_enabled)
	{
		m_currentDeltaDeg = 0.0f;
		m_kickDeg = 0.0f;
	}
}

void DynamicFovController::addFovKick(float deltaDeg)
{
	if (!m_enabled)
		return;
	m_kickDeg = clampf(m_kickDeg + deltaDeg, -20.0f, 25.0f);
}

void DynamicFovController::reset(float baseFovDeg)
{
	m_currentDeltaDeg = 0.0f;
	m_kickDeg = 0.0f;
	m_currentFovDeg = clampf(baseFovDeg, m_config.minFovDeg, m_config.maxFovDeg);
}

float DynamicFovController::updateDeg(
	float baseFovDeg,
	float speedMps,
	bool isSprinting,
	bool isBoosterActive,
	float dt)
{
	const float safeBase = clampf(baseFovDeg, m_config.minFovDeg, m_config.maxFovDeg);
	if (!m_enabled)
	{
		m_currentFovDeg = safeBase;
		return m_currentFovDeg;
	}

	const float safeDt = sanitizeDt(dt, m_config.maxDt);

	float desiredDelta = 0.0f;
	const float speedT = smoothstepRange(m_config.speedStartMps, m_config.speedFullMps, maxf(speedMps, 0.0f));
	desiredDelta += speedT * maxf(m_config.maxSpeedFovDeltaDeg, 0.0f);

	if (isSprinting)
		desiredDelta += maxf(m_config.sprintBonusDeg, 0.0f);
	if (isBoosterActive)
		desiredDelta += maxf(m_config.boosterBonusDeg, 0.0f);

	if (safeDt > 0.0f)
	{
		const float lambda = (desiredDelta > m_currentDeltaDeg)
			? m_config.engageLambda
			: m_config.releaseLambda;
		m_currentDeltaDeg = expDamp(m_currentDeltaDeg, desiredDelta, lambda, safeDt);

		const float kickDecay = std::exp(-maxf(m_config.kickDecayLambda, 0.1f) * safeDt);
		m_kickDeg *= kickDecay;
		if (std::fabs(m_kickDeg) < 1.0e-3f)
			m_kickDeg = 0.0f;
	}

	m_currentFovDeg = clampf(
		safeBase + m_currentDeltaDeg + m_kickDeg,
		m_config.minFovDeg,
		m_config.maxFovDeg);
	return m_currentFovDeg;
}

float DynamicFovController::updateRad(
	float baseFovRad,
	float speedMps,
	bool isSprinting,
	bool isBoosterActive,
	float dt)
{
	return updateDeg(baseFovRad * radToDeg(), speedMps, isSprinting, isBoosterActive, dt) * degToRad();
}

// ======================================================================
// PhysicalCameraModel
// ======================================================================

float PhysicalCameraModel::computeEV100(
	float apertureFStop,
	float shutterSpeedSec,
	float iso,
	float exposureCompensationEV)
{
	const float safeN   = maxf(apertureFStop, 0.5f);
	const float safeT   = maxf(shutterSpeedSec, 1.0e-6f);
	const float safeIso = maxf(iso, 1.0f);

	// EV100 = log2(N^2 / t) - log2(ISO / 100) - EC
	const float ev = safeLog2((safeN * safeN) / safeT) - safeLog2(safeIso / 100.0f) - exposureCompensationEV;
	return ev;
}

float PhysicalCameraModel::computeExposureScaleFromEV100(float ev100)
{
	const float maxLuminance = kSbsNormalizationFactor * std::pow(2.0f, ev100);
	if (maxLuminance <= 1.0e-8f)
		return 1.0f;
	return 1.0f / maxLuminance;
}

float PhysicalCameraModel::computeHorizontalFovRad(float focalLengthMm, float sensorWidthMm)
{
	const float safeF = maxf(focalLengthMm, 1.0f);
	const float safeW = maxf(sensorWidthMm, 1.0f);
	return 2.0f * std::atan(safeW / (2.0f * safeF));
}

float PhysicalCameraModel::computeVerticalFovRad(float focalLengthMm, float sensorHeightMm)
{
	const float safeF = maxf(focalLengthMm, 1.0f);
	const float safeH = maxf(sensorHeightMm, 1.0f);
	return 2.0f * std::atan(safeH / (2.0f * safeF));
}

float PhysicalCameraModel::computeFocalLengthFromFovRad(float horizontalFovRad, float sensorWidthMm)
{
	const float safeFov = clampf(horizontalFovRad, 0.05f, pi() - 0.05f);
	const float safeW = maxf(sensorWidthMm, 1.0f);
	return safeW / (2.0f * std::tan(safeFov * 0.5f));
}

float PhysicalCameraModel::computeSignedCoCMm(
	float focusDistanceM,
	float objectDistanceM,
	float focalLengthMm,
	float apertureFStop)
{
	const float fMm  = maxf(focalLengthMm, 1.0f);
	const float N    = maxf(apertureFStop, 0.5f);
	const float s1Mm = maxf(focusDistanceM * 1000.0f, fMm + 1.0f);
	const float s2Mm = maxf(objectDistanceM * 1000.0f, 1.0f);

	// Thin-lens equation: CoC = (f^2 / (N * (s1 - f))) * ((s2 - s1) / s2)
	const float apertureFactor = (fMm * fMm) / (N * (s1Mm - fMm));
	return apertureFactor * ((s2Mm - s1Mm) / s2Mm);
}

float PhysicalCameraModel::computeNormalizedCoC(
	float focusDistanceM,
	float objectDistanceM,
	float focalLengthMm,
	float apertureFStop,
	float sensorWidthMm)
{
	const float cocMm = std::fabs(computeSignedCoCMm(focusDistanceM, objectDistanceM, focalLengthMm, apertureFStop));
	return cocMm / maxf(sensorWidthMm, 1.0f);
}

float PhysicalCameraModel::computeHyperfocalDistanceM(
	float focalLengthMm,
	float apertureFStop,
	float acceptableCoCMm)
{
	const float fMm = maxf(focalLengthMm, 1.0f);
	const float N   = maxf(apertureFStop, 0.5f);
	const float cMm = maxf(acceptableCoCMm, 1.0e-4f);

	// H = f^2 / (N * c) + f  (in mm -> convert to m)
	const float hMm = (fMm * fMm) / (N * cMm) + fMm;
	return hMm * 0.001f;
}

void PhysicalCameraModel::computeDepthOfFieldRangeM(
	float focusDistanceM,
	float focalLengthMm,
	float apertureFStop,
	float acceptableCoCMm,
	float & outNearM,
	float & outFarM)
{
	const float fM = maxf(focalLengthMm, 1.0f) * 0.001f;
	const float sM = maxf(focusDistanceM, fM + 0.001f);
	const float hM = computeHyperfocalDistanceM(focalLengthMm, apertureFStop, acceptableCoCMm);

	const float nearDenom = hM + (sM - fM);
	outNearM = (nearDenom > 1.0e-6f) ? ((hM * sM) / nearDenom) : sM;

	if (sM >= hM)
	{
		outFarM = kInfiniteDistanceM;
	}
	else
	{
		const float farDenom = hM - (sM - fM);
		outFarM = (farDenom > 1.0e-6f) ? ((hM * sM) / farDenom) : kInfiniteDistanceM;
	}
}

PhysicalCameraSnapshot PhysicalCameraModel::evaluate(const PhysicalCameraParams & params)
{
	PhysicalCameraSnapshot snap;
	snap.ev100 = computeEV100(
		params.apertureFStop,
		params.shutterSpeedSec,
		params.iso,
		params.exposureCompensationEV);
	snap.exposureScale = computeExposureScaleFromEV100(snap.ev100);
	snap.horizontalFovRad = computeHorizontalFovRad(params.focalLengthMm, params.sensorWidthMm);
	snap.verticalFovRad = computeVerticalFovRad(params.focalLengthMm, params.sensorHeightMm);
	snap.hyperfocalDistanceM = computeHyperfocalDistanceM(
		params.focalLengthMm,
		params.apertureFStop,
		params.acceptableCoCMm);
	computeDepthOfFieldRangeM(
		params.focusDistanceM,
		params.focalLengthMm,
		params.apertureFStop,
		params.acceptableCoCMm,
		snap.dofNearM,
		snap.dofFarM);
	return snap;
}

} // namespace gamefeel
} // namespace nextgen
} // namespace swg
