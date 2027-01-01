// ======================================================================
//
// CapsuleShadowSolver.cpp
//
// Strict VS2013 Update 5 (v120) / C++11 implementation of the CPU-only
// character capsule shadow solver (Wave 5.2 Item #2).
// Zero GPU usage, zero heap allocations, zero external SDKs.
//
// ======================================================================

#include "CapsuleShadowSolver.h"

#include <cmath>
#if defined(_MSC_VER) && (_MSC_VER < 1900)
#  include <float.h>
#endif

namespace swg
{
namespace nextgen
{
namespace anim
{

namespace
{

static const float kPi                = 3.14159265358979323846f;
static const float kTwoPi             = 6.28318530717958647692f;
static const float kHalfPi            = 1.57079632679489661923f;
static const float kEps               = 1.0e-6f;
static const float kEpsSq             = 1.0e-12f;
static const float kMinConeAngleRad   = 1.0e-3f;
static const float kMaxShadowStretch  = 4.0f;
static const float kMaxCapsuleRadius  = 16.0f;

inline bool isFiniteF(float v)
{
#if defined(_MSC_VER) && (_MSC_VER < 1900)
	return _finite(static_cast<double>(v)) != 0;
#else
	return std::isfinite(v) != 0;
#endif
}

inline bool isNaNF(float v)
{
#if defined(_MSC_VER) && (_MSC_VER < 1900)
	return _isnan(static_cast<double>(v)) != 0;
#else
	return std::isnan(v) != 0;
#endif
}

inline bool isFiniteV(const Vec3 & v)
{
	return isFiniteF(v.x) && isFiniteF(v.y) && isFiniteF(v.z);
}

inline float minf(float a, float b)
{
	return (a < b) ? a : b;
}

inline float maxf(float a, float b)
{
	return (a > b) ? a : b;
}

inline float clampf(float v, float lo, float hi)
{
	if (isNaNF(v))
		return lo;
	if (!isFiniteF(v))
		return (v > 0.0f) ? hi : lo;
	return (v < lo) ? lo : ((v > hi) ? hi : v);
}

inline float lerpf(float a, float b, float t)
{
	return a + (b - a) * t;
}

inline Vec3 add(const Vec3 & a, const Vec3 & b)
{
	return Vec3(a.x + b.x, a.y + b.y, a.z + b.z);
}

inline Vec3 sub(const Vec3 & a, const Vec3 & b)
{
	return Vec3(a.x - b.x, a.y - b.y, a.z - b.z);
}

inline Vec3 mul(const Vec3 & a, float s)
{
	return Vec3(a.x * s, a.y * s, a.z * s);
}

inline float dot(const Vec3 & a, const Vec3 & b)
{
	return a.x * b.x + a.y * b.y + a.z * b.z;
}

inline Vec3 cross(const Vec3 & a, const Vec3 & b)
{
	return Vec3(
		a.y * b.z - a.z * b.y,
		a.z * b.x - a.x * b.z,
		a.x * b.y - a.y * b.x);
}

inline float lengthSq(const Vec3 & v)
{
	return dot(v, v);
}

inline float length(const Vec3 & v)
{
	return std::sqrt(lengthSq(v));
}

inline bool tryNormalize(const Vec3 & v, Vec3 & out)
{
	if (!isFiniteV(v))
		return false;
	const float lenSq = lengthSq(v);
	if (!isFiniteF(lenSq) || lenSq <= kEpsSq)
		return false;
	const float invLen = 1.0f / std::sqrt(lenSq);
	out.x = v.x * invLen;
	out.y = v.y * invLen;
	out.z = v.z * invLen;
	return isFiniteV(out);
}

inline float safeAcos(float x)
{
	return std::acos(clampf(x, -1.0f, 1.0f));
}

inline float safeAsin(float x)
{
	return std::asin(clampf(x, -1.0f, 1.0f));
}

inline bool isCapsuleValid(const BoneCapsule & c)
{
	if (c.active == 0)
		return false;
	if (!isFiniteV(c.a) || !isFiniteV(c.b) || !isFiniteF(c.radius))
		return false;
	if (c.radius <= 0.0f)
		return false;
	return true;
}

// Builds a unit vector perpendicular to unit normal `n`.
inline Vec3 buildTangent(const Vec3 & n)
{
	const Vec3 ref = (std::fabs(n.y) < 0.9f) ? Vec3(0.0f, 1.0f, 0.0f) : Vec3(1.0f, 0.0f, 0.0f);
	Vec3 t;
	if (!tryNormalize(cross(ref, n), t))
		t = Vec3(1.0f, 0.0f, 0.0f);
	return t;
}

// 1 - cos(theta) computed accurately for small theta.
inline float oneMinusCos(float theta)
{
	const float s = std::sin(0.5f * theta);
	return 2.0f * s * s;
}

// Exact solid angle of intersection of two spherical caps on the unit sphere,
// with angular radii alpha, beta in [0, pi/2] and center separation gamma in [0, pi].
inline float capIntersectionAreaSmall(float alpha, float beta, float gamma)
{
	if (alpha <= 0.0f || beta <= 0.0f)
		return 0.0f;

	if (gamma >= alpha + beta)
		return 0.0f;

	if (gamma <= std::fabs(alpha - beta))
	{
		const float minAngle = minf(alpha, beta);
		return kTwoPi * oneMinusCos(minAngle);
	}

	const float sinA = std::sin(alpha);
	const float cosA = std::cos(alpha);
	const float sinB = std::sin(beta);
	const float cosB = std::cos(beta);
	const float sinG = std::sin(gamma);
	const float cosG = std::cos(gamma);

	const float denomAB = sinA * sinB;
	const float denomAG = sinA * sinG;
	const float denomBG = sinB * sinG;

	if (denomAB <= kEps || denomAG <= kEps || denomBG <= kEps)
	{
		const float minAngle = minf(alpha, beta);
		return kTwoPi * oneMinusCos(minAngle);
	}

	const float phiA = safeAcos((cosB - cosA * cosG) / denomAG);
	const float phiB = safeAcos((cosA - cosB * cosG) / denomBG);
	const float phiC = safeAcos((cosG - cosA * cosB) / denomAB);

	const float area = kTwoPi - 2.0f * phiC - 2.0f * phiA * cosA - 2.0f * phiB * cosB;
	const float maxArea = kTwoPi * oneMinusCos(minf(alpha, beta));
	return clampf(area, 0.0f, maxArea);
}

// Exact solid angle of intersection for alpha in [0, pi/2] and ANY beta in [0, pi].
// Uses complement reduction when beta > pi/2 so both caps remain <= pi/2.
inline float capIntersectionArea(float alpha, float beta, float cosGamma)
{
	alpha = clampf(alpha, 0.0f, kHalfPi);
	beta  = clampf(beta, 0.0f, kPi);

	if (alpha <= 0.0f || beta <= 0.0f)
		return 0.0f;

	if (beta <= kHalfPi)
	{
		const float gamma = safeAcos(cosGamma);
		return capIntersectionAreaSmall(alpha, beta, gamma);
	}

	// Complement of Cap(L, beta) is Cap(-L, pi - beta), which has radius < pi/2.
	const float compBeta  = kPi - beta;
	const float compGamma = safeAcos(-cosGamma);
	const float compInt   = capIntersectionAreaSmall(alpha, compBeta, compGamma);
	const float alphaArea = kTwoPi * oneMinusCos(alpha);
	return clampf(alphaArea - compInt, 0.0f, alphaArea);
}

// Distance squared from point p to segment [a, b].
inline float pointSegmentDistSq(const Vec3 & p, const Vec3 & a, const Vec3 & b, float & outT)
{
	const Vec3 ab = sub(b, a);
	const float abLenSq = lengthSq(ab);
	if (abLenSq <= kEpsSq)
	{
		outT = 0.0f;
		return lengthSq(sub(p, a));
	}
	const float t = clampf(dot(sub(p, a), ab) / abLenSq, 0.0f, 1.0f);
	outT = t;
	const Vec3 closest = add(a, mul(ab, t));
	return lengthSq(sub(p, closest));
}

// Closest parameter t in [0, 1] on segment [a, b] to ray (origin + s * dir, s >= 0).
inline float closestSegParamToRay(const Vec3 & a, const Vec3 & b, const Vec3 & origin, const Vec3 & dir)
{
	const Vec3 u = sub(b, a);
	const Vec3 w = sub(a, origin);
	const float uu = dot(u, u);
	if (uu <= kEpsSq)
		return 0.0f;

	const float uv = dot(u, dir);
	const float uw = dot(u, w);
	const float vw = dot(dir, w);
	const float denom = uu - uv * uv; // |dir| == 1

	float t = 0.0f;
	float s = 0.0f;

	if (denom <= kEpsSq)
	{
		// Segment nearly parallel to ray: pick the endpoint furthest along ray or closest.
		t = (uv >= 0.0f) ? 0.0f : 1.0f;
		s = dot(add(w, mul(u, t)), dir);
	}
	else
	{
		t = clampf((uv * vw - uw) / denom, 0.0f, 1.0f);
		s = dot(add(w, mul(u, t)), dir);
	}

	if (s < 0.0f)
	{
		// Ray clamped at origin (s = 0): closest point on segment to origin.
		t = clampf(-uw / uu, 0.0f, 1.0f);
	}
	return t;
}

inline float evalCapsuleMaxOcclusion(
	const BoneCapsule & capsule,
	const Vec3 &        point,
	const Vec3 &        normal,
	const Vec3 &        lightDir,
	float               coneAngleRad)
{
	const Vec3 d0 = sub(capsule.a, point);
	const Vec3 u  = sub(capsule.b, capsule.a);
	const float uu = lengthSq(u);
	const float r  = minf(capsule.radius, kMaxCapsuleRadius);

	// Zero-length bone degrades cleanly to a single sphere centered at capsule.a.
	if (uu <= kEpsSq)
		return computeSphereCapOcclusion(d0, r, normal, lightDir, coneAngleRad);

	// Analytical candidate parameters along segment [0, 1]:
	//   t0 = 0.0f (endpoint A)
	//   t1 = 1.0f (endpoint B)
	//   tClose = closest point on axis to shading point (catches interior/near contact)
	//   tRay   = closest point on axis to light ray
	//   tAngle = stationary point maximizing cos(angle to lightDir)
	float candidates[5];
	int numCandidates = 0;

	candidates[numCandidates++] = 0.0f;
	candidates[numCandidates++] = 1.0f;

	const float d0u = dot(d0, u);
	candidates[numCandidates++] = clampf(-d0u / uu, 0.0f, 1.0f);
	candidates[numCandidates++] = closestSegParamToRay(capsule.a, capsule.b, point, lightDir);

	const float d0l = dot(d0, lightDir);
	const float ul  = dot(u, lightDir);
	const float d0d0 = dot(d0, d0);
	const float angleDenom = d0u * ul - uu * d0l;
	if (std::fabs(angleDenom) > kEpsSq)
	{
		const float tAngle = (d0u * d0l - d0d0 * ul) / angleDenom;
		if (isFiniteF(tAngle) && tAngle > 0.0f && tAngle < 1.0f)
			candidates[numCandidates++] = tAngle;
	}

	float maxOcc = 0.0f;
	for (int i = 0; i < numCandidates; ++i)
	{
		const Vec3 toCenter = add(d0, mul(u, candidates[i]));
		const float occ = computeSphereCapOcclusion(toCenter, r, normal, lightDir, coneAngleRad);
		if (occ > maxOcc)
			maxOcc = occ;
		if (maxOcc >= 1.0f)
			return 1.0f;
	}

	return maxOcc;
}

inline float minDistSqToCapsuleSet(const Vec3 & point, const BoneCapsule * capsules, size_t count)
{
	float best = 1.0e30f;
	for (size_t i = 0; i < count; ++i)
	{
		if (!isCapsuleValid(capsules[i]))
			continue;
		float t = 0.0f;
		const float dSq = pointSegmentDistSq(point, capsules[i].a, capsules[i].b, t);
		if (dSq < best)
			best = dSq;
	}
	return best;
}

} // anonymous namespace

// ----------------------------------------------------------------------
// Struct constructors
// ----------------------------------------------------------------------

BoneCapsule::BoneCapsule()
	: a()
	, b()
	, radius(0.0f)
	, slot(0)
	, active(0)
	, reserved(0)
{
}

BoneCapsule::BoneCapsule(const Vec3 & ia, const Vec3 & ib, float iradius, uint8_t islot, uint8_t iactive)
	: a(ia)
	, b(ib)
	, radius(iradius)
	, slot(islot)
	, active(iactive)
	, reserved(0)
{
}

CharacterCapsuleSet::CharacterCapsuleSet()
	: count(0)
	, enabled(false)
{
}

void CharacterCapsuleSet::clear()
{
	for (size_t i = 0; i < kMaxBoneCapsules; ++i)
		capsules[i] = BoneCapsule();
	count = 0;
}

bool CharacterCapsuleSet::setCapsule(size_t index, const Vec3 & a, const Vec3 & b, float radius, uint8_t slot, bool active)
{
	if (index >= kMaxBoneCapsules)
		return false;

	if (!isFiniteV(a) || !isFiniteV(b) || !isFiniteF(radius) || radius <= 0.0f)
	{
		capsules[index] = BoneCapsule();
		capsules[index].slot = slot;
		if (index + 1 > count)
			count = index + 1;
		return false;
	}

	capsules[index] = BoneCapsule(a, b, minf(radius, kMaxCapsuleRadius), slot, active ? 1 : 0);
	if (index + 1 > count)
		count = index + 1;
	return true;
}

bool CharacterCapsuleSet::addCapsule(const Vec3 & a, const Vec3 & b, float radius, uint8_t slot)
{
	if (count >= kMaxBoneCapsules)
		return false;
	const size_t idx = count;
	count = idx + 1;
	return setCapsule(idx, a, b, radius, slot, true);
}

size_t CharacterCapsuleSet::sanitize()
{
	if (count > kMaxBoneCapsules)
		count = kMaxBoneCapsules;

	size_t validCount = 0;
	for (size_t i = 0; i < count; ++i)
	{
		BoneCapsule & c = capsules[i];
		if (!isFiniteV(c.a) || !isFiniteV(c.b) || !isFiniteF(c.radius) || c.radius <= 0.0f)
		{
			c.a = Vec3(0.0f, 0.0f, 0.0f);
			c.b = Vec3(0.0f, 0.0f, 0.0f);
			c.radius = 0.0f;
			c.active = 0;
			c.reserved = 0;
		}
		else
		{
			c.radius = minf(c.radius, kMaxCapsuleRadius);
			c.reserved = 0;
			if (c.active != 0)
				++validCount;
		}
	}
	for (size_t i = count; i < kMaxBoneCapsules; ++i)
	{
		capsules[i] = BoneCapsule();
	}
	return validCount;
}

CapsuleShadowConfig::CapsuleShadowConfig()
	: enabled(false)
	, coneAngleRad(0.25f)
	, strength(1.0f)
	, minVisibility(0.0f)
	, maxDistance(6.0f)
	, selfBias(0.005f)
{
}

GroundContactShadow::GroundContactShadow()
	: center()
	, majorAxis(1.0f, 0.0f, 0.0f)
	, minorAxis(0.0f, 0.0f, 1.0f)
	, majorRadius(0.0f)
	, minorRadius(0.0f)
	, opacity(0.0f)
	, valid(false)
{
}

// ----------------------------------------------------------------------
// Analytical spherical-cap directional cone occlusion
// ----------------------------------------------------------------------

float computeSphereCapOcclusion(
	const Vec3 & toCenter,
	float        radius,
	const Vec3 & normal,
	const Vec3 & lightDir,
	float        coneAngleRad)
{
	if (!isFiniteV(toCenter) || !isFiniteF(radius) || radius <= 0.0f || !isFiniteF(coneAngleRad))
		return 0.0f;

	Vec3 n;
	Vec3 l;
	if (!tryNormalize(normal, n) || !tryNormalize(lightDir, l))
		return 0.0f;

	const float r = minf(radius, kMaxCapsuleRadius);
	const float beta = clampf(coneAngleRad, kMinConeAngleRad, kPi);
	const float coneArea = kTwoPi * oneMinusCos(beta);
	if (!isFiniteF(coneArea) || coneArea <= kEpsSq)
		return 0.0f;

	// Reject spheres strictly behind the shading surface tangent plane.
	const float planeDist = dot(toCenter, n);
	if (!isFiniteF(planeDist) || planeDist <= -r)
		return 0.0f;

	const float distSq = lengthSq(toCenter);
	if (!isFiniteF(distSq))
		return 0.0f;

	// Strictly inside the sphere (on the visible side of the tangent plane).
	// When dist == r (tangent boundary), fall through to exact alpha = pi/2 hemisphere math.
	if (distSq < r * r)
		return 1.0f;

	const float dist = std::sqrt(distSq);
	const float invDist = 1.0f / dist;
	const Vec3 dir = mul(toCenter, invDist);

	const float alpha = safeAsin(r * invDist);
	const float cosGamma = clampf(dot(dir, l), -1.0f, 1.0f);

	const float interArea = capIntersectionArea(alpha, beta, cosGamma);
	return clampf(interArea / coneArea, 0.0f, 1.0f);
}

float computeCapsuleOcclusion(
	const Vec3 &        point,
	const Vec3 &        normal,
	const Vec3 &        lightDir,
	float               coneAngleRad,
	const BoneCapsule * capsules,
	size_t              count)
{
	if (capsules == 0 || count == 0)
		return 1.0f;

	if (!isFiniteV(point) || !isFiniteF(coneAngleRad))
		return 1.0f;

	Vec3 n;
	Vec3 l;
	if (!tryNormalize(normal, n) || !tryNormalize(lightDir, l))
		return 1.0f;

	const float beta = clampf(coneAngleRad, kMinConeAngleRad, kPi);
	const size_t clampedCount = (count > kMaxBoneCapsules) ? kMaxBoneCapsules : count;

	float visibility = 1.0f;
	for (size_t i = 0; i < clampedCount; ++i)
	{
		if (!isCapsuleValid(capsules[i]))
			continue;

		const float occ = evalCapsuleMaxOcclusion(capsules[i], point, n, l, beta);
		visibility *= (1.0f - occ);
		if (visibility <= 0.0f)
			return 0.0f;
	}

	return clampf(visibility, 0.0f, 1.0f);
}

float computeCharacterCapsuleOcclusion(
	const Vec3 &                point,
	const Vec3 &                normal,
	const Vec3 &                lightDir,
	const CharacterCapsuleSet & capsules,
	const CapsuleShadowConfig & config)
{
	// Disabled-by-default kill switch: exact 1.0f unoccluded identity.
	if (!config.enabled || !capsules.enabled)
		return 1.0f;

	if (capsules.count == 0)
		return 1.0f;

	if (!isFiniteV(point) || !isFiniteF(config.coneAngleRad) ||
		!isFiniteF(config.strength) || !isFiniteF(config.minVisibility) ||
		!isFiniteF(config.maxDistance) || !isFiniteF(config.selfBias))
	{
		return 1.0f;
	}

	const float strength = clampf(config.strength, 0.0f, 1.0f);
	if (strength <= 0.0f)
		return 1.0f;

	Vec3 n;
	Vec3 l;
	if (!tryNormalize(normal, n) || !tryNormalize(lightDir, l))
		return 1.0f;

	const size_t clampedCount = (capsules.count > kMaxBoneCapsules) ? kMaxBoneCapsules : capsules.count;
	const float bias = clampf(config.selfBias, 0.0f, 0.25f);
	const Vec3 biasedPoint = add(point, mul(n, bias));

	float distanceFade = 1.0f;
	if (config.maxDistance > 0.0f)
	{
		const float minDSq = minDistSqToCapsuleSet(biasedPoint, capsules.capsules, clampedCount);
		const float maxDSq = config.maxDistance * config.maxDistance;
		if (minDSq >= maxDSq)
			return 1.0f;
		const float t = std::sqrt(minDSq) / config.maxDistance;
		const float invT = 1.0f - clampf(t, 0.0f, 1.0f);
		distanceFade = invT * invT;
	}

	const float rawVis = computeCapsuleOcclusion(
		biasedPoint, n, l, config.coneAngleRad, capsules.capsules, clampedCount);

	const float minVis = clampf(config.minVisibility, 0.0f, 1.0f);
	const float blended = lerpf(1.0f, rawVis, strength * distanceFade);
	return clampf(blended, minVis, 1.0f);
}

// ----------------------------------------------------------------------
// Ground-plane soft contact shadow projection helpers
// ----------------------------------------------------------------------

GroundContactShadow computeCapsuleGroundShadow(
	const BoneCapsule & capsule,
	const Vec3 &        groundPoint,
	const Vec3 &        groundNormal,
	const Vec3 &        lightDir,
	float               maxHeight)
{
	GroundContactShadow out;

	if (!isCapsuleValid(capsule) || !isFiniteV(groundPoint) || !isFiniteF(maxHeight) || maxHeight <= kEps)
		return out;

	Vec3 n;
	Vec3 l;
	if (!tryNormalize(groundNormal, n) || !tryNormalize(lightDir, l))
		return out;

	const float nDotL = dot(n, l);
	if (!isFiniteF(nDotL) || nDotL <= kEps)
		return out;

	const float r = minf(capsule.radius, kMaxCapsuleRadius);
	const float hA = dot(sub(capsule.a, groundPoint), n);
	const float hB = dot(sub(capsule.b, groundPoint), n);
	if (!isFiniteF(hA) || !isFiniteF(hB))
		return out;

	// Reject capsules entirely below ground or above maxHeight.
	if (hA < -r && hB < -r)
		return out;
	if (hA > maxHeight + r && hB > maxHeight + r)
		return out;

	const float clampHA = maxf(0.0f, hA);
	const float clampHB = maxf(0.0f, hB);
	const Vec3 pA = sub(capsule.a, mul(l, clampHA / nDotL));
	const Vec3 pB = sub(capsule.b, mul(l, clampHB / nDotL));

	// Re-project strictly onto ground plane to avoid FP drift.
	const Vec3 projA = sub(pA, mul(n, dot(sub(pA, groundPoint), n)));
	const Vec3 projB = sub(pB, mul(n, dot(sub(pB, groundPoint), n)));

	const Vec3 center = mul(add(projA, projB), 0.5f);
	const Vec3 seg = sub(projB, projA);
	const float segLen = length(seg);

	// Radius stretch along projected light direction on the ground plane.
	const float stretch = minf(1.0f / nDotL, kMaxShadowStretch);
	const Vec3 lProjRaw = sub(l, mul(n, nDotL));
	Vec3 lProjDir;
	const bool hasLightSlope = tryNormalize(lProjRaw, lProjDir);

	Vec3 axis0;
	if (segLen > kEps)
		axis0 = mul(seg, 1.0f / segLen);
	else if (hasLightSlope)
		axis0 = lProjDir;
	else
		axis0 = buildTangent(n);

	Vec3 axis1;
	if (!tryNormalize(cross(n, axis0), axis1))
		axis1 = buildTangent(n);

	// Effective sphere radius contribution along axis0 and axis1.
	float r0 = r;
	float r1 = r;
	if (hasLightSlope)
	{
		const float c0 = dot(axis0, lProjDir);
		const float c1 = dot(axis1, lProjDir);
		const float extra = stretch - 1.0f;
		r0 = r * std::sqrt(1.0f + (extra * extra + 2.0f * extra) * c0 * c0);
		r1 = r * std::sqrt(1.0f + (extra * extra + 2.0f * extra) * c1 * c1);
	}

	const float ext0 = 0.5f * segLen + r0;
	const float ext1 = r1;

	const float minSurfaceH = maxf(0.0f, minf(hA, hB) - r);
	const float t = clampf(minSurfaceH / maxHeight, 0.0f, 1.0f);
	const float heightFade = (1.0f - t) * (1.0f - t);
	const float opacity = clampf(heightFade * clampf(nDotL, 0.0f, 1.0f), 0.0f, 1.0f);

	out.center = center;
	if (ext0 >= ext1)
	{
		out.majorAxis = axis0;
		out.minorAxis = axis1;
		out.majorRadius = ext0;
		out.minorRadius = ext1;
	}
	else
	{
		out.majorAxis = axis1;
		out.minorAxis = axis0;
		out.majorRadius = ext1;
		out.minorRadius = ext0;
	}
	out.opacity = opacity;
	out.valid = (opacity > 0.0f) && isFiniteV(out.center) && isFiniteF(out.majorRadius) && isFiniteF(out.minorRadius);
	return out;
}

GroundContactShadow computeCharacterGroundShadow(
	const CharacterCapsuleSet & capsules,
	const Vec3 &                groundPoint,
	const Vec3 &                groundNormal,
	const Vec3 &                lightDir,
	float                       maxHeight)
{
	GroundContactShadow out;

	// Disabled-by-default kill switch: returns invalid shadow with 0 opacity.
	if (!capsules.enabled || capsules.count == 0)
		return out;

	if (!isFiniteV(groundPoint) || !isFiniteF(maxHeight) || maxHeight <= kEps)
		return out;

	Vec3 n;
	Vec3 l;
	if (!tryNormalize(groundNormal, n) || !tryNormalize(lightDir, l))
		return out;

	if (dot(n, l) <= kEps)
		return out;

	const size_t clampedCount = (capsules.count > kMaxBoneCapsules) ? kMaxBoneCapsules : capsules.count;

	// Build a stable tangent basis on the ground plane aligned with projected light slope.
	const Vec3 lProjRaw = sub(l, mul(n, dot(n, l)));
	Vec3 uAxis;
	if (!tryNormalize(lProjRaw, uAxis))
		uAxis = buildTangent(n);
	Vec3 vAxis;
	if (!tryNormalize(cross(n, uAxis), vAxis))
		vAxis = buildTangent(n);

	float minU = 1.0e30f;
	float maxU = -1.0e30f;
	float minV = 1.0e30f;
	float maxV = -1.0e30f;
	float trans = 1.0f;
	bool anyValid = false;

	for (size_t i = 0; i < clampedCount; ++i)
	{
		const GroundContactShadow s = computeCapsuleGroundShadow(
			capsules.capsules[i], groundPoint, n, l, maxHeight);
		if (!s.valid)
			continue;

		anyValid = true;
		trans *= (1.0f - s.opacity);

		const Vec3 rel = sub(s.center, groundPoint);
		const float cu = dot(rel, uAxis);
		const float cv = dot(rel, vAxis);

		const float maU = dot(s.majorAxis, uAxis) * s.majorRadius;
		const float miU = dot(s.minorAxis, uAxis) * s.minorRadius;
		const float halfU = std::sqrt(maU * maU + miU * miU);

		const float maV = dot(s.majorAxis, vAxis) * s.majorRadius;
		const float miV = dot(s.minorAxis, vAxis) * s.minorRadius;
		const float halfV = std::sqrt(maV * maV + miV * miV);

		minU = minf(minU, cu - halfU);
		maxU = maxf(maxU, cu + halfU);
		minV = minf(minV, cv - halfV);
		maxV = maxf(maxV, cv + halfV);
	}

	if (!anyValid)
		return out;

	const float centerU = 0.5f * (minU + maxU);
	const float centerV = 0.5f * (minV + maxV);
	const float extU = 0.5f * (maxU - minU);
	const float extV = 0.5f * (maxV - minV);

	out.center = add(groundPoint, add(mul(uAxis, centerU), mul(vAxis, centerV)));
	if (extU >= extV)
	{
		out.majorAxis = uAxis;
		out.minorAxis = vAxis;
		out.majorRadius = extU;
		out.minorRadius = extV;
	}
	else
	{
		out.majorAxis = vAxis;
		out.minorAxis = uAxis;
		out.majorRadius = extV;
		out.minorRadius = extU;
	}
	out.opacity = clampf(1.0f - trans, 0.0f, 1.0f);
	out.valid = (out.opacity > 0.0f) && isFiniteV(out.center) && isFiniteF(out.majorRadius) && isFiniteF(out.minorRadius);
	return out;
}

float evaluateGroundContactShadow(
	const Vec3 &        point,
	const Vec3 &        groundNormal,
	const Vec3 &        lightDir,
	const BoneCapsule * capsules,
	size_t              count,
	float               softness,
	float               maxHeight)
{
	if (capsules == 0 || count == 0)
		return 1.0f;

	if (!isFiniteV(point) || !isFiniteF(softness) || !isFiniteF(maxHeight) || maxHeight <= kEps)
		return 1.0f;

	Vec3 n;
	Vec3 l;
	if (!tryNormalize(groundNormal, n) || !tryNormalize(lightDir, l))
		return 1.0f;

	const float nDotL = dot(n, l);
	if (!isFiniteF(nDotL) || nDotL <= kEps)
		return 1.0f;

	const float safeSoft = maxf(0.0f, softness);
	const size_t clampedCount = (count > kMaxBoneCapsules) ? kMaxBoneCapsules : count;

	float visibility = 1.0f;
	for (size_t i = 0; i < clampedCount; ++i)
	{
		if (!isCapsuleValid(capsules[i]))
			continue;

		const float r = minf(capsules[i].radius, kMaxCapsuleRadius);
		const float hA = dot(sub(capsules[i].a, point), n);
		const float hB = dot(sub(capsules[i].b, point), n);
		if (!isFiniteF(hA) || !isFiniteF(hB))
			continue;

		if (hA < -r && hB < -r)
			continue;
		if (hA > maxHeight + r && hB > maxHeight + r)
			continue;

		const float clampHA = maxf(0.0f, hA);
		const float clampHB = maxf(0.0f, hB);
		const Vec3 projA = sub(capsules[i].a, mul(l, clampHA / nDotL));
		const Vec3 projB = sub(capsules[i].b, mul(l, clampHB / nDotL));

		float t = 0.0f;
		const float dSq = pointSegmentDistSq(point, projA, projB, t);
		const float hAtT = maxf(0.0f, lerpf(clampHA, clampHB, t) - r);
		if (hAtT >= maxHeight)
			continue;

		const float hNorm = clampf(hAtT / maxHeight, 0.0f, 1.0f);
		const float penumbra = r + safeSoft * (0.25f + hNorm);
		const float d = std::sqrt(dSq);

		// Smooth Hermite radial falloff from core radius to outer penumbra.
		float radial = 0.0f;
		if (penumbra <= kEps)
		{
			radial = (d <= r) ? 1.0f : 0.0f;
		}
		else if (d < penumbra)
		{
			const float u = clampf((penumbra - d) / penumbra, 0.0f, 1.0f);
			radial = u * u * (3.0f - 2.0f * u);
		}

		const float heightFade = (1.0f - hNorm) * (1.0f - hNorm);
		const float occ = clampf(radial * heightFade * clampf(nDotL, 0.0f, 1.0f), 0.0f, 1.0f);
		visibility *= (1.0f - occ);
		if (visibility <= 0.0f)
			return 0.0f;
	}

	return clampf(visibility, 0.0f, 1.0f);
}

float evaluateCharacterGroundContactShadow(
	const Vec3 &                point,
	const Vec3 &                groundNormal,
	const Vec3 &                lightDir,
	const CharacterCapsuleSet & capsules,
	const CapsuleShadowConfig & config,
	float                       softness,
	float                       maxHeight)
{
	// Disabled-by-default kill switch: exact 1.0f unoccluded identity.
	if (!config.enabled || !capsules.enabled)
		return 1.0f;

	if (!isFiniteF(config.strength) || !isFiniteF(config.minVisibility))
		return 1.0f;

	const float strength = clampf(config.strength, 0.0f, 1.0f);
	if (strength <= 0.0f)
		return 1.0f;

	const float rawVis = evaluateGroundContactShadow(
		point, groundNormal, lightDir, capsules.capsules, capsules.count, softness, maxHeight);
	const float minVis = clampf(config.minVisibility, 0.0f, 1.0f);
	return clampf(lerpf(1.0f, rawVis, strength), minVis, 1.0f);
}

} // namespace anim
} // namespace nextgen
} // namespace swg
