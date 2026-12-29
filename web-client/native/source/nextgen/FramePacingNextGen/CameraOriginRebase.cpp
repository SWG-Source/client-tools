// ======================================================================
//
// CameraOriginRebase.cpp
//
// Zero-allocation camera-relative origin rebasing (double -> float32)
// and quantized CSM shadow-map texel snapping implementation.
//
// Strictly VS2013 Update 5 (v120), C++98, and C++11 compatible.
// Zero external dependencies. Zero heap allocations.
//
// ======================================================================

#include "CameraOriginRebase.h"

#include <cfloat>
#include <cmath>

#if defined(_MSC_VER) && (_MSC_VER < 1900)
#  include <float.h>
#endif

namespace swg
{
namespace nextgen
{
namespace pacing
{

namespace
{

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

inline float safeDoubleToFloat(double x)
{
	if (!isFiniteD(x))
		return 0.0f;

	const double maxF = static_cast<double>(FLT_MAX);
	if (x > maxF)
		return FLT_MAX;
	if (x < -maxF)
		return -FLT_MAX;
	return static_cast<float>(x);
}

inline float rebaseAxis(double worldCoord, double originCoord, bool enabled)
{
	if (!isFiniteD(worldCoord))
		return 0.0f;

	if (!enabled)
		return safeDoubleToFloat(worldCoord);

	if (!isFiniteD(originCoord))
		return 0.0f;

	const double diff = worldCoord - originCoord;
	if (!isFiniteD(diff))
		return 0.0f;

	return safeDoubleToFloat(diff);
}

inline double unrebaseAxis(float relCoord, double originCoord, bool enabled)
{
	if (!isFiniteF(relCoord))
		return 0.0;

	const double relD = static_cast<double>(relCoord);
	if (!enabled)
		return relD;

	if (!isFiniteD(originCoord))
		return 0.0;

	const double sum = originCoord + relD;
	if (!isFiniteD(sum))
		return 0.0;

	return sum;
}

inline double sanitizeAxis(double value)
{
	return isFiniteD(value) ? value : 0.0;
}

inline double snapAxisToTexelGrid(double value, double texelSize, bool enabled)
{
	if (!isFiniteD(value))
		return 0.0;

	if (!enabled)
		return value;

	if (!isFiniteD(texelSize) || texelSize <= 0.0)
		return value;

	const double texelCoord = value / texelSize;
	if (!isFiniteD(texelCoord))
		return value;

	const double shifted = texelCoord + 0.5;
	if (!isFiniteD(shifted))
		return value;

	const double snapped = std::floor(shifted) * texelSize;
	if (!isFiniteD(snapped))
		return value;

	return snapped;
}

} // anonymous namespace

// ======================================================================
// CameraOriginRebase
// ======================================================================

CameraOriginRebase::CameraOriginRebase()
	: m_origin()
	, m_enabled(false)
{
}

CameraOriginRebase::CameraOriginRebase(bool enabled)
	: m_origin()
	, m_enabled(enabled)
{
}

void CameraOriginRebase::setEnabled(bool enabled)
{
	m_enabled = enabled;
}

void CameraOriginRebase::reset()
{
	m_origin = Vec3d();
}

bool CameraOriginRebase::setOrigin(const Vec3d & worldOrigin)
{
	if (!isFiniteD(worldOrigin.x) || !isFiniteD(worldOrigin.y) || !isFiniteD(worldOrigin.z))
		return false;

	m_origin = worldOrigin;
	return true;
}

Vec3f CameraOriginRebase::worldToCameraRelative(const Vec3d & worldPos) const
{
	return worldToCameraRelative(worldPos, m_origin);
}

Vec3f CameraOriginRebase::worldToCameraRelative(const Vec3d & worldPos, const Vec3d & cameraOrigin) const
{
	return Vec3f(
		rebaseAxis(worldPos.x, cameraOrigin.x, m_enabled),
		rebaseAxis(worldPos.y, cameraOrigin.y, m_enabled),
		rebaseAxis(worldPos.z, cameraOrigin.z, m_enabled));
}

Vec3d CameraOriginRebase::cameraRelativeToWorld(const Vec3f & cameraRelativePos) const
{
	return cameraRelativeToWorld(cameraRelativePos, m_origin);
}

Vec3d CameraOriginRebase::cameraRelativeToWorld(const Vec3f & cameraRelativePos, const Vec3d & cameraOrigin) const
{
	return Vec3d(
		unrebaseAxis(cameraRelativePos.x, cameraOrigin.x, m_enabled),
		unrebaseAxis(cameraRelativePos.y, cameraOrigin.y, m_enabled),
		unrebaseAxis(cameraRelativePos.z, cameraOrigin.z, m_enabled));
}

double CameraOriginRebase::computeTexelSize(double cascadeWorldWidth, double shadowMapResolution)
{
	if (!isFiniteD(cascadeWorldWidth) || cascadeWorldWidth <= 0.0)
		return 0.0;
	if (!isFiniteD(shadowMapResolution) || shadowMapResolution <= 0.0)
		return 0.0;

	const double texelSize = cascadeWorldWidth / shadowMapResolution;
	return (isFiniteD(texelSize) && texelSize > 0.0) ? texelSize : 0.0;
}

Vec2d CameraOriginRebase::snapCascadeCenterToTexelGrid(const Vec2d & lightSpaceCenter, double texelSize) const
{
	return Vec2d(
		snapAxisToTexelGrid(lightSpaceCenter.x, texelSize, m_enabled),
		snapAxisToTexelGrid(lightSpaceCenter.y, texelSize, m_enabled));
}

Vec3d CameraOriginRebase::snapCascadeCenterToTexelGrid(const Vec3d & lightSpaceCenter, double texelSize) const
{
	return Vec3d(
		snapAxisToTexelGrid(lightSpaceCenter.x, texelSize, m_enabled),
		snapAxisToTexelGrid(lightSpaceCenter.y, texelSize, m_enabled),
		sanitizeAxis(lightSpaceCenter.z));
}

} // namespace pacing
} // namespace nextgen
} // namespace swg
