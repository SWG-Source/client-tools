// ======================================================================
//
// PhotoModeController.cpp
//
// Strictly client-side Photo Mode camera & optical override controller
// for SWG Next-Gen (Wave 5.2 Item #4).
//
// Zero heap allocations. Strict VS2013 Update 5 (v120), C++98, and
// C++11 compatible. Zero external dependencies.
//
// ======================================================================

#include "PhotoModeController.h"

#include <cmath>
#if defined(_MSC_VER) && (_MSC_VER < 1900)
#  include <float.h>
#endif

namespace swg
{
namespace nextgen
{
namespace photomode
{

namespace
{

inline double pmPiD()       { return 3.14159265358979323846; }
inline double pmDegToRadD() { return pmPiD() / 180.0; }
inline double pmRadToDegD() { return 180.0 / pmPiD(); }

inline bool isFiniteF(float x)
{
#if defined(_MSC_VER) && (_MSC_VER < 1900)
	const double d = static_cast<double>(x);
	return (_isnan(d) == 0) && (_finite(d) != 0);
#elif (__cplusplus >= 201103L) || (defined(_MSC_VER) && (_MSC_VER >= 1900))
	return std::isfinite(x) != 0;
#else
	return (x == x) && ((x - x) == 0.0f);
#endif
}

inline bool isFiniteD(double x)
{
#if defined(_MSC_VER) && (_MSC_VER < 1900)
	return (_isnan(x) == 0) && (_finite(x) != 0);
#elif (__cplusplus >= 201103L) || (defined(_MSC_VER) && (_MSC_VER >= 1900))
	return std::isfinite(x) != 0;
#else
	return (x == x) && ((x - x) == 0.0);
#endif
}

inline bool isFiniteVec3(const PhotoVec3 & v)
{
	return isFiniteF(v.x) && isFiniteF(v.y) && isFiniteF(v.z);
}

inline PhotoVec3 sanitizeVec3(const PhotoVec3 & v, const PhotoVec3 & fallback)
{
	PhotoVec3 out;
	out.x = isFiniteF(v.x) ? v.x : fallback.x;
	out.y = isFiniteF(v.y) ? v.y : fallback.y;
	out.z = isFiniteF(v.z) ? v.z : fallback.z;
	return out;
}

inline float pmClampF(float value, float lo, float hi)
{
	if (value < lo) return lo;
	if (value > hi) return hi;
	return value;
}

inline float pmSanitizeClampF(float value, float lo, float hi, float fallback)
{
	if (!isFiniteF(value))
		return pmClampF(fallback, lo, hi);
	return pmClampF(value, lo, hi);
}

inline double pmAbsD(double x)
{
	return (x < 0.0) ? -x : x;
}

inline double pmMaxD(double a, double b)
{
	return (a > b) ? a : b;
}

// Wraps angle in degrees into (-180, +180].
// Safe for extreme finite inputs via std::fmod.
float wrapYawDeg(float deg)
{
	if (!isFiniteF(deg))
		return 0.0f;
	double d = std::fmod(static_cast<double>(deg), 360.0);
	if (!isFiniteD(d))
		return 0.0f;
	if (d > 180.0)
		d -= 360.0;
	else if (d <= -180.0)
		d += 360.0;
	return static_cast<float>(d);
}

inline int clampLutIndex(int index)
{
	if (index < 0 || index >= PML_Count)
		return PML_Neutral;
	return index;
}

// Overflow-safe Euclidean distance in double precision.
double safeDistanceD(const PhotoVec3 & a, const PhotoVec3 & b)
{
	const double dx = static_cast<double>(a.x) - static_cast<double>(b.x);
	const double dy = static_cast<double>(a.y) - static_cast<double>(b.y);
	const double dz = static_cast<double>(a.z) - static_cast<double>(b.z);
	if (!isFiniteD(dx) || !isFiniteD(dy) || !isFiniteD(dz))
		return 0.0;

	const double maxAbs = pmMaxD(pmAbsD(dx), pmMaxD(pmAbsD(dy), pmAbsD(dz)));
	if (maxAbs <= 0.0)
		return 0.0;

	const double sx = dx / maxAbs;
	const double sy = dy / maxAbs;
	const double sz = dz / maxAbs;
	const double dist = maxAbs * std::sqrt(sx * sx + sy * sy + sz * sz);
	return isFiniteD(dist) ? dist : 0.0;
}

// Safe single-precision Euclidean distance check for strict post-clamp verification.
float safeFloatDistanceCheck(const PhotoVec3 & pos, const PhotoVec3 & anchor)
{
	const double distD = safeDistanceD(pos, anchor);
	if (!isFiniteD(distD))
		return 0.0f;
	return static_cast<float>(distD);
}

// Adds a scaled direction vector safely in double precision before clamping.
PhotoVec3 addDeltaSafe(const PhotoVec3 & base, const PhotoVec3 & delta)
{
	const double nx = static_cast<double>(base.x) + static_cast<double>(delta.x);
	const double ny = static_cast<double>(base.y) + static_cast<double>(delta.y);
	const double nz = static_cast<double>(base.z) + static_cast<double>(delta.z);

	const double kMaxSafe = 1.0e30;
	if (!isFiniteD(nx) || !isFiniteD(ny) || !isFiniteD(nz) ||
	    pmAbsD(nx) > kMaxSafe || pmAbsD(ny) > kMaxSafe || pmAbsD(nz) > kMaxSafe)
	{
		return base;
	}
	return PhotoVec3(static_cast<float>(nx), static_cast<float>(ny), static_cast<float>(nz));
}

} // anonymous namespace

// ======================================================================
// Static helpers
// ======================================================================

const char * PhotoModeController::getLutPresetName(int index)
{
	switch (index)
	{
	case PML_Neutral:  return "Neutral";
	case PML_Aces:     return "ACES";
	case PML_Tatooine: return "Tatooine";
	case PML_Hoth:     return "Hoth";
	case PML_Cantina:  return "Cantina";
	case PML_Station:  return "Station";
	case PML_Protan:   return "Protan";
	case PML_Deutan:   return "Deutan";
	case PML_Tritan:   return "Tritan";
	default:           return "Neutral";
	}
}

float PhotoModeController::computeExposureMultiplier(float exposureBiasEv)
{
	const float clampedEv = pmSanitizeClampF(
		exposureBiasEv,
		minExposureBiasEv(),
		maxExposureBiasEv(),
		0.0f);
	const double mul = std::pow(2.0, static_cast<double>(clampedEv));
	return isFiniteD(mul) ? static_cast<float>(mul) : 1.0f;
}

PhotoVec3 PhotoModeController::clampToLeashSphere(
	const PhotoVec3 & candidateWorldPos,
	const PhotoVec3 & anchorWorldPos,
	float radiusMeters)
{
	const PhotoVec3 safeAnchor = sanitizeVec3(anchorWorldPos, PhotoVec3(0.0f, 0.0f, 0.0f));
	const float maxR = pmSanitizeClampF(radiusMeters, 0.0f, hardMaxLeashRadiusMeters(), hardMaxLeashRadiusMeters());

	if (!isFiniteVec3(candidateWorldPos) || maxR <= 0.0f)
		return safeAnchor;

	// Compute offset in double precision to avoid float overflow / precision loss.
	double dx = static_cast<double>(candidateWorldPos.x) - static_cast<double>(safeAnchor.x);
	double dy = static_cast<double>(candidateWorldPos.y) - static_cast<double>(safeAnchor.y);
	double dz = static_cast<double>(candidateWorldPos.z) - static_cast<double>(safeAnchor.z);

	if (!isFiniteD(dx) || !isFiniteD(dy) || !isFiniteD(dz))
		return safeAnchor;

	const double maxAbs = pmMaxD(pmAbsD(dx), pmMaxD(pmAbsD(dy), pmAbsD(dz)));
	if (maxAbs <= 0.0)
		return safeAnchor;

	const double sx = dx / maxAbs;
	const double sy = dy / maxAbs;
	const double sz = dz / maxAbs;
	const double normScaled = std::sqrt(sx * sx + sy * sy + sz * sz);
	const double dist = maxAbs * normScaled;

	if (!isFiniteD(dist) || !isFiniteD(normScaled) || normScaled <= 0.0)
		return safeAnchor;

	const double maxRd = static_cast<double>(maxR);
	if (dist <= maxRd)
	{
		// Double-check float representation distance does not round above maxR.
		if (safeFloatDistanceCheck(candidateWorldPos, safeAnchor) <= maxR)
			return candidateWorldPos;
	}

	// Unit direction from scaled components (immune to overflow even for FLT_MAX inputs).
	const double ux = sx / normScaled;
	const double uy = sy / normScaled;
	const double uz = sz / normScaled;

	// Pull inward slightly if float rounding at large world coordinates pushes dist > maxR.
	double scale = maxRd;
	PhotoVec3 clamped = safeAnchor;
	for (int iter = 0; iter < 8; ++iter)
	{
		const double nx = static_cast<double>(safeAnchor.x) + ux * scale;
		const double ny = static_cast<double>(safeAnchor.y) + uy * scale;
		const double nz = static_cast<double>(safeAnchor.z) + uz * scale;
		if (!isFiniteD(nx) || !isFiniteD(ny) || !isFiniteD(nz))
			return safeAnchor;

		clamped.x = static_cast<float>(nx);
		clamped.y = static_cast<float>(ny);
		clamped.z = static_cast<float>(nz);

		if (safeFloatDistanceCheck(clamped, safeAnchor) <= maxR)
			return clamped;

		// Tighten radius conservatively relative to anchor magnitude / maxR.
		const double step = pmMaxD(1.0e-5, pmAbsD(scale) * 1.0e-5);
		scale -= step;
		if (scale <= 0.0)
			return safeAnchor;
	}

	return safeAnchor;
}

void PhotoModeController::computeBasis(
	float yawDeg,
	float pitchDeg,
	float rollDeg,
	PhotoVec3 & outRight,
	PhotoVec3 & outUp,
	PhotoVec3 & outForward)
{
	const double yaw   = static_cast<double>(wrapYawDeg(yawDeg)) * pmDegToRadD();
	const double pitch = static_cast<double>(pmSanitizeClampF(pitchDeg, -89.0f, 89.0f, 0.0f)) * pmDegToRadD();
	const double roll  = static_cast<double>(pmSanitizeClampF(rollDeg, minRollDeg(), maxRollDeg(), 0.0f)) * pmDegToRadD();

	const double cy = std::cos(yaw);
	const double sy = std::sin(yaw);
	const double cp = std::cos(pitch);
	const double sp = std::sin(pitch);

	// SWG left-handed, Y-up, +Z forward:
	//   yaw=0, pitch=0 => forward=(0,0,1), right=(1,0,0), up=(0,1,0)
	const double fx = sy * cp;
	const double fy = sp;
	const double fz = cy * cp;

	const double rx0 = cy;
	const double ry0 = 0.0;
	const double rz0 = -sy;

	// unrolledUp = cross(forward, right0) in LH basis:
	// check at (0,0,1) x (1,0,0) = (0, 1, 0)
	const double ux0 = fy * rz0 - fz * ry0;
	const double uy0 = fz * rx0 - fx * rz0;
	const double uz0 = fx * ry0 - fy * rx0;

	const double cr = std::cos(roll);
	const double sr = std::sin(roll);

	outForward.x = static_cast<float>(fx);
	outForward.y = static_cast<float>(fy);
	outForward.z = static_cast<float>(fz);

	outRight.x = static_cast<float>(rx0 * cr + ux0 * sr);
	outRight.y = static_cast<float>(ry0 * cr + uy0 * sr);
	outRight.z = static_cast<float>(rz0 * cr + uz0 * sr);

	outUp.x = static_cast<float>(ux0 * cr - rx0 * sr);
	outUp.y = static_cast<float>(uy0 * cr - ry0 * sr);
	outUp.z = static_cast<float>(uz0 * cr - rz0 * sr);
}

// ======================================================================
// Private sanitizers
// ======================================================================

PhotoModeConfig PhotoModeController::sanitizeConfig(const PhotoModeConfig & config)
{
	PhotoModeConfig c;
	c.maxLeashRadiusMeters  = pmSanitizeClampF(config.maxLeashRadiusMeters, 0.0f, hardMaxLeashRadiusMeters(), hardMaxLeashRadiusMeters());
	c.moveSpeedMetersPerSec = pmSanitizeClampF(config.moveSpeedMetersPerSec, 0.0f, 30.0f, 6.0f);
	c.orbitSpeedDegPerSec   = pmSanitizeClampF(config.orbitSpeedDegPerSec, 0.0f, 360.0f, 90.0f);
	c.lookSpeedDegPerSec    = pmSanitizeClampF(config.lookSpeedDegPerSec, 0.0f, 360.0f, 90.0f);
	c.maxPitchDeg           = pmSanitizeClampF(config.maxPitchDeg, 10.0f, 89.0f, 85.0f);
	c.maxDtSec              = pmSanitizeClampF(config.maxDtSec, 0.0f, 1.0f, 0.100f);
	c.hideHudOnEnter        = config.hideHudOnEnter;
	return c;
}

PhotoModeSettings PhotoModeController::sanitizeSettings(
	const PhotoModeSettings & settings,
	const PhotoModeSettings & fallback)
{
	PhotoModeSettings s;
	s.fovDeg              = pmSanitizeClampF(settings.fovDeg, minFovDeg(), maxFovDeg(), fallback.fovDeg);
	s.rollDeg             = pmSanitizeClampF(settings.rollDeg, minRollDeg(), maxRollDeg(), fallback.rollDeg);
	s.apertureFStop       = pmSanitizeClampF(settings.apertureFStop, minApertureFStop(), maxApertureFStop(), fallback.apertureFStop);
	s.focusDistanceMeters = pmSanitizeClampF(settings.focusDistanceMeters, minFocusDistanceMeters(), maxFocusDistanceMeters(), fallback.focusDistanceMeters);
	s.exposureBiasEv      = pmSanitizeClampF(settings.exposureBiasEv, minExposureBiasEv(), maxExposureBiasEv(), fallback.exposureBiasEv);
	s.hideHud             = settings.hideHud;
	s.lutOverrideEnabled  = settings.lutOverrideEnabled;
	s.lutPresetIndex      = clampLutIndex(settings.lutPresetIndex);
	return s;
}

void PhotoModeController::reClampToLeash()
{
	m_camera.positionWorld = clampToLeashSphere(
		m_camera.positionWorld,
		m_anchorWorld,
		m_config.maxLeashRadiusMeters);
}

// ======================================================================
// Lifecycle
// ======================================================================

PhotoModeController::PhotoModeController(const PhotoModeConfig & config)
	: m_config(sanitizeConfig(config))
	, m_savedGameplay()
	, m_camera()
	, m_anchorWorld()
	, m_enterCount(0u)
	, m_exitCount(0u)
	, m_enabled(false) // kill switch strictly OFF by default
	, m_active(false)
	, m_restorePending(false)
{
}

void PhotoModeController::setConfig(const PhotoModeConfig & config)
{
	m_config = sanitizeConfig(config);
	if (m_active)
	{
		m_camera.pitchDeg = pmSanitizeClampF(m_camera.pitchDeg, -m_config.maxPitchDeg, m_config.maxPitchDeg, 0.0f);
		reClampToLeash();
	}
}

void PhotoModeController::setEnabled(bool enabled)
{
	m_enabled = enabled;
	if (!m_enabled && m_active)
	{
		exit();
	}
}

bool PhotoModeController::enter(
	const PhotoModeCameraState & gameplayCamera,
	const PhotoVec3 & anchorWorldPos)
{
	if (!m_enabled || m_active)
		return false;

	// Save the EXACT gameplay camera state verbatim so exit() restores it bit-for-bit.
	m_savedGameplay = gameplayCamera;

	const PhotoVec3 defaultAnchor(0.0f, 0.0f, 0.0f);
	m_anchorWorld = sanitizeVec3(anchorWorldPos, defaultAnchor);

	const PhotoModeSettings defaults;
	m_camera.settings = sanitizeSettings(gameplayCamera.settings, defaults);
	if (m_config.hideHudOnEnter)
		m_camera.settings.hideHud = true;

	m_camera.yawDeg = isFiniteF(gameplayCamera.yawDeg) ? wrapYawDeg(gameplayCamera.yawDeg) : 0.0f;
	m_camera.pitchDeg = pmSanitizeClampF(gameplayCamera.pitchDeg, -m_config.maxPitchDeg, m_config.maxPitchDeg, 0.0f);

	const PhotoVec3 initialPos = sanitizeVec3(gameplayCamera.positionWorld, m_anchorWorld);
	m_camera.positionWorld = clampToLeashSphere(initialPos, m_anchorWorld, m_config.maxLeashRadiusMeters);

	m_active = true;
	m_restorePending = false;
	++m_enterCount;
	return true;
}

bool PhotoModeController::exit(PhotoModeCameraState & outRestored)
{
	if (!m_active)
		return false;

	m_camera = m_savedGameplay;
	outRestored = m_savedGameplay;
	m_active = false;
	m_restorePending = false;
	++m_exitCount;
	return true;
}

bool PhotoModeController::exit()
{
	if (!m_active)
		return false;

	m_camera = m_savedGameplay;
	m_active = false;
	m_restorePending = true;
	++m_exitCount;
	return true;
}

bool PhotoModeController::consumePendingRestore(PhotoModeCameraState & outRestored)
{
	if (!m_restorePending)
		return false;

	outRestored = m_savedGameplay;
	m_restorePending = false;
	return true;
}

// ======================================================================
// Per-frame update
// ======================================================================

PhotoModeCameraState PhotoModeController::update(
	const PhotoModeInput & input,
	const PhotoVec3 & anchorWorldPos,
	float dtSec)
{
	if (!m_enabled || !m_active)
		return m_camera;

	// Always track valid avatar anchor and enforce leash even if dt is invalid/0.
	if (isFiniteVec3(anchorWorldPos))
		m_anchorWorld = anchorWorldPos;
	reClampToLeash();

	// Sanitize dt: NaN, +/-Inf, negative, and 0 become 0.
	float dt = 0.0f;
	if (isFiniteF(dtSec) && dtSec > 0.0f)
		dt = pmClampF(dtSec, 0.0f, m_config.maxDtSec);

	// Apply direct optical deltas (sanitized regardless of dt).
	if (isFiniteF(input.fovDeltaDeg) && input.fovDeltaDeg != 0.0f)
		setFovDeg(m_camera.settings.fovDeg + input.fovDeltaDeg);
	if (isFiniteF(input.rollDeltaDeg) && input.rollDeltaDeg != 0.0f)
		setRollDeg(m_camera.settings.rollDeg + input.rollDeltaDeg);
	if (isFiniteF(input.exposureDeltaEv) && input.exposureDeltaEv != 0.0f)
		setExposureBiasEv(m_camera.settings.exposureBiasEv + input.exposureDeltaEv);
	if (isFiniteF(input.focusDeltaMeters) && input.focusDeltaMeters != 0.0f)
		setFocusDistanceMeters(m_camera.settings.focusDistanceMeters + input.focusDeltaMeters);
	if (isFiniteF(input.apertureDeltaStop) && input.apertureDeltaStop != 0.0f)
		setApertureFStop(m_camera.settings.apertureFStop + input.apertureDeltaStop);

	if (dt > 0.0f)
	{
		// In-place look.
		const float lookYawAxis   = pmSanitizeClampF(input.lookYaw, -1.0f, 1.0f, 0.0f);
		const float lookPitchAxis = pmSanitizeClampF(input.lookPitch, -1.0f, 1.0f, 0.0f);
		if (lookYawAxis != 0.0f || lookPitchAxis != 0.0f)
		{
			look(
				lookYawAxis * m_config.lookSpeedDegPerSec * dt,
				lookPitchAxis * m_config.lookSpeedDegPerSec * dt);
		}

		// Orbit around anchor avatar.
		const float orbitYawAxis   = pmSanitizeClampF(input.orbitYaw, -1.0f, 1.0f, 0.0f);
		const float orbitPitchAxis = pmSanitizeClampF(input.orbitPitch, -1.0f, 1.0f, 0.0f);
		if (orbitYawAxis != 0.0f || orbitPitchAxis != 0.0f)
		{
			orbitAroundAnchor(
				orbitYawAxis * m_config.orbitSpeedDegPerSec * dt,
				orbitPitchAxis * m_config.orbitSpeedDegPerSec * dt);
		}

		// Free-cam pan / elevation relative to current horizontal/forward basis.
		const float panRightAxis   = pmSanitizeClampF(input.panRight, -1.0f, 1.0f, 0.0f);
		const float panForwardAxis = pmSanitizeClampF(input.panForward, -1.0f, 1.0f, 0.0f);
		const float elevationAxis  = pmSanitizeClampF(input.elevation, -1.0f, 1.0f, 0.0f);
		if (panRightAxis != 0.0f || panForwardAxis != 0.0f || elevationAxis != 0.0f)
		{
			const float stepDist = m_config.moveSpeedMetersPerSec * dt;
			panLocal(
				panRightAxis * stepDist,
				panForwardAxis * stepDist,
				elevationAxis * stepDist);
		}
	}

	reClampToLeash();
	return m_camera;
}

// ======================================================================
// Direct pose manipulation
// ======================================================================

bool PhotoModeController::panLocal(float rightMeters, float forwardMeters, float elevationMeters)
{
	if (!m_enabled || !m_active)
		return false;

	const float r = isFiniteF(rightMeters) ? rightMeters : 0.0f;
	const float f = isFiniteF(forwardMeters) ? forwardMeters : 0.0f;
	const float e = isFiniteF(elevationMeters) ? elevationMeters : 0.0f;

	PhotoVec3 right;
	PhotoVec3 up;
	PhotoVec3 forward;
	// Pan uses unrolled orientation so camera roll doesn't tilt strafing into sky/ground.
	computeBasis(m_camera.yawDeg, m_camera.pitchDeg, 0.0f, right, up, forward);

	const double dx = static_cast<double>(right.x) * static_cast<double>(r)
	                + static_cast<double>(forward.x) * static_cast<double>(f);
	const double dy = static_cast<double>(right.y) * static_cast<double>(r)
	                + static_cast<double>(forward.y) * static_cast<double>(f)
	                + static_cast<double>(e);
	const double dz = static_cast<double>(right.z) * static_cast<double>(r)
	                + static_cast<double>(forward.z) * static_cast<double>(f);

	if (!isFiniteD(dx) || !isFiniteD(dy) || !isFiniteD(dz))
		return false;

	PhotoVec3 delta;
	delta.x = static_cast<float>(dx);
	delta.y = static_cast<float>(dy);
	delta.z = static_cast<float>(dz);

	if (!isFiniteVec3(delta))
	{
		// Extreme finite pan delta: move along its normalized direction straight to leash edge.
		const double maxAbs = pmMaxD(pmAbsD(dx), pmMaxD(pmAbsD(dy), pmAbsD(dz)));
		if (maxAbs > 0.0)
		{
			const double s = static_cast<double>(hardMaxLeashRadiusMeters()) * 2.0 / maxAbs;
			delta.x = static_cast<float>(dx * s);
			delta.y = static_cast<float>(dy * s);
			delta.z = static_cast<float>(dz * s);
		}
		else
		{
			return false;
		}
	}

	const PhotoVec3 candidate = addDeltaSafe(m_camera.positionWorld, delta);
	m_camera.positionWorld = clampToLeashSphere(candidate, m_anchorWorld, m_config.maxLeashRadiusMeters);
	return true;
}

bool PhotoModeController::look(float deltaYawDeg, float deltaPitchDeg)
{
	if (!m_enabled || !m_active)
		return false;

	if (isFiniteF(deltaYawDeg))
		m_camera.yawDeg = wrapYawDeg(m_camera.yawDeg + deltaYawDeg);
	if (isFiniteF(deltaPitchDeg))
		m_camera.pitchDeg = pmSanitizeClampF(
			m_camera.pitchDeg + deltaPitchDeg,
			-m_config.maxPitchDeg,
			m_config.maxPitchDeg,
			m_camera.pitchDeg);
	return true;
}

bool PhotoModeController::orbitAroundAnchor(float deltaYawDeg, float deltaPitchDeg)
{
	if (!m_enabled || !m_active)
		return false;

	const double dYaw   = isFiniteF(deltaYawDeg) ? static_cast<double>(deltaYawDeg) : 0.0;
	const double dPitch = isFiniteF(deltaPitchDeg) ? static_cast<double>(deltaPitchDeg) : 0.0;

	const double ox = static_cast<double>(m_camera.positionWorld.x) - static_cast<double>(m_anchorWorld.x);
	const double oy = static_cast<double>(m_camera.positionWorld.y) - static_cast<double>(m_anchorWorld.y);
	const double oz = static_cast<double>(m_camera.positionWorld.z) - static_cast<double>(m_anchorWorld.z);

	double radius = safeDistanceD(m_camera.positionWorld, m_anchorWorld);
	const double maxR = static_cast<double>(m_config.maxLeashRadiusMeters);
	if (radius > maxR)
		radius = maxR;

	// If sitting directly on anchor, orient camera only (cannot infer orbit azimuth).
	if (radius <= 1.0e-5)
	{
		look(static_cast<float>(dYaw), static_cast<float>(dPitch));
		return true;
	}

	const double horiz = std::sqrt(ox * ox + oz * oz);
	double curAzimuthDeg = std::atan2(ox, oz) * pmRadToDegD();
	double curElevDeg    = std::atan2(oy, horiz) * pmRadToDegD();

	const double newAzimuthDeg = wrapYawDeg(static_cast<float>(curAzimuthDeg + dYaw));
	const double maxPitchD     = static_cast<double>(m_config.maxPitchDeg);
	double newElevDeg = curElevDeg + dPitch;
	if (!isFiniteD(newElevDeg))
		newElevDeg = curElevDeg;
	if (newElevDeg < -maxPitchD) newElevDeg = -maxPitchD;
	if (newElevDeg >  maxPitchD) newElevDeg =  maxPitchD;

	const double azRad = newAzimuthDeg * pmDegToRadD();
	const double elRad = newElevDeg * pmDegToRadD();
	const double ce = std::cos(elRad);
	const double se = std::sin(elRad);

	PhotoVec3 candidate;
	candidate.x = static_cast<float>(static_cast<double>(m_anchorWorld.x) + radius * ce * std::sin(azRad));
	candidate.y = static_cast<float>(static_cast<double>(m_anchorWorld.y) + radius * se);
	candidate.z = static_cast<float>(static_cast<double>(m_anchorWorld.z) + radius * ce * std::cos(azRad));

	m_camera.positionWorld = clampToLeashSphere(candidate, m_anchorWorld, m_config.maxLeashRadiusMeters);

	// Aim camera back toward the anchor avatar.
	m_camera.yawDeg   = wrapYawDeg(static_cast<float>(newAzimuthDeg + 180.0));
	m_camera.pitchDeg = pmSanitizeClampF(static_cast<float>(-newElevDeg), -m_config.maxPitchDeg, m_config.maxPitchDeg, 0.0f);
	return true;
}

bool PhotoModeController::setPositionWorld(const PhotoVec3 & positionWorld)
{
	if (!m_enabled || !m_active)
		return false;

	if (!isFiniteVec3(positionWorld))
		return false;

	m_camera.positionWorld = clampToLeashSphere(positionWorld, m_anchorWorld, m_config.maxLeashRadiusMeters);
	return true;
}

bool PhotoModeController::setAnchorWorld(const PhotoVec3 & anchorWorld)
{
	if (!m_enabled || !m_active)
		return false;

	if (!isFiniteVec3(anchorWorld))
		return false;

	m_anchorWorld = anchorWorld;
	reClampToLeash();
	return true;
}

bool PhotoModeController::resetPoseToGameplay()
{
	if (!m_enabled || !m_active)
		return false;

	m_camera.yawDeg = isFiniteF(m_savedGameplay.yawDeg) ? wrapYawDeg(m_savedGameplay.yawDeg) : 0.0f;
	m_camera.pitchDeg = pmSanitizeClampF(m_savedGameplay.pitchDeg, -m_config.maxPitchDeg, m_config.maxPitchDeg, 0.0f);
	const PhotoVec3 initialPos = sanitizeVec3(m_savedGameplay.positionWorld, m_anchorWorld);
	m_camera.positionWorld = clampToLeashSphere(initialPos, m_anchorWorld, m_config.maxLeashRadiusMeters);
	return true;
}

bool PhotoModeController::resetSettingsToDefaults()
{
	if (!m_enabled || !m_active)
		return false;

	m_camera.settings = PhotoModeSettings();
	if (m_config.hideHudOnEnter)
		m_camera.settings.hideHud = true;
	return true;
}

// ======================================================================
// Optical / post-process parameter setters
// ======================================================================

bool PhotoModeController::setFovDeg(float fovDeg)
{
	if (!m_enabled || !m_active)
		return false;
	m_camera.settings.fovDeg = pmSanitizeClampF(fovDeg, minFovDeg(), maxFovDeg(), m_camera.settings.fovDeg);
	return true;
}

bool PhotoModeController::setRollDeg(float rollDeg)
{
	if (!m_enabled || !m_active)
		return false;
	m_camera.settings.rollDeg = pmSanitizeClampF(rollDeg, minRollDeg(), maxRollDeg(), m_camera.settings.rollDeg);
	return true;
}

bool PhotoModeController::setApertureFStop(float fStop)
{
	if (!m_enabled || !m_active)
		return false;
	m_camera.settings.apertureFStop = pmSanitizeClampF(fStop, minApertureFStop(), maxApertureFStop(), m_camera.settings.apertureFStop);
	return true;
}

bool PhotoModeController::setFocusDistanceMeters(float meters)
{
	if (!m_enabled || !m_active)
		return false;
	m_camera.settings.focusDistanceMeters = pmSanitizeClampF(meters, minFocusDistanceMeters(), maxFocusDistanceMeters(), m_camera.settings.focusDistanceMeters);
	return true;
}

bool PhotoModeController::focusOnAnchor()
{
	if (!m_enabled || !m_active)
		return false;
	const float dist = safeFloatDistanceCheck(m_camera.positionWorld, m_anchorWorld);
	m_camera.settings.focusDistanceMeters = pmSanitizeClampF(dist, minFocusDistanceMeters(), maxFocusDistanceMeters(), m_camera.settings.focusDistanceMeters);
	return true;
}

bool PhotoModeController::setExposureBiasEv(float ev)
{
	if (!m_enabled || !m_active)
		return false;
	m_camera.settings.exposureBiasEv = pmSanitizeClampF(ev, minExposureBiasEv(), maxExposureBiasEv(), m_camera.settings.exposureBiasEv);
	return true;
}

bool PhotoModeController::setHideHud(bool hide)
{
	if (!m_enabled || !m_active)
		return false;
	m_camera.settings.hideHud = hide;
	return true;
}

bool PhotoModeController::setLutOverride(bool enabled, int presetIndex)
{
	if (!m_enabled || !m_active)
		return false;
	m_camera.settings.lutOverrideEnabled = enabled;
	m_camera.settings.lutPresetIndex = clampLutIndex(presetIndex);
	return true;
}

bool PhotoModeController::setLutPresetIndex(int presetIndex)
{
	if (!m_enabled || !m_active)
		return false;
	m_camera.settings.lutPresetIndex = clampLutIndex(presetIndex);
	return true;
}

bool PhotoModeController::setLutOverrideEnabled(bool enabled)
{
	if (!m_enabled || !m_active)
		return false;
	m_camera.settings.lutOverrideEnabled = enabled;
	return true;
}

// ======================================================================
// Queries
// ======================================================================

float PhotoModeController::getDistanceFromAnchorMeters() const
{
	return safeFloatDistanceCheck(m_camera.positionWorld, m_anchorWorld);
}

float PhotoModeController::getExposureMultiplier() const
{
	return computeExposureMultiplier(m_camera.settings.exposureBiasEv);
}

bool PhotoModeController::isHudHidden() const
{
	return m_active && m_camera.settings.hideHud;
}

bool PhotoModeController::isLutOverrideActive() const
{
	return m_active && m_camera.settings.lutOverrideEnabled;
}

int PhotoModeController::getLutPresetIndex() const
{
	return m_camera.settings.lutPresetIndex;
}

} // namespace photomode
} // namespace nextgen
} // namespace swg
