// ======================================================================
//
// SkeletonNextGenSolver.cpp
//
// Strict VS2013 (v120) / C++11 compatible implementation of:
//   - 2-bone analytic IK
//   - Multi-iteration FABRIK & CCD chain IK
//   - Foot IK (pelvis drop + ankle terrain-normal alignment)
//   - Procedural breathing, locomotion lean & spring-damper chains
//   - CPU XPBD cloth solver (pin constraints + sphere colliders)
//   - Dynamic TAG_BLTS morph blending helper
//   - Cosmetic death ragdoll adapter defaults
//
// ======================================================================

#include "SkeletonNextGenSolver.h"

#include <cmath>
#if defined(_MSC_VER) && (_MSC_VER < 1900)
#  include <float.h>
#endif
#include <cstring>
#include <algorithm>

namespace swg
{
namespace nextgen
{
namespace anim
{

namespace
{

static const float kPi  = 3.14159265358979323846f;
static const float kEps = 1.0e-6f;

inline bool isFiniteF(float v)
{
#if defined(_MSC_VER) && (_MSC_VER < 1900)
	return _finite(static_cast<double>(v)) != 0;
#else
	return std::isfinite(v) != 0;
#endif
}

inline bool isFiniteV(const Vec3 & v)
{
	return isFiniteF(v.x) && isFiniteF(v.y) && isFiniteF(v.z);
}

inline float clampf(float v, float lo, float hi)
{
#if defined(_MSC_VER) && (_MSC_VER < 1900)
	if (_isnan(static_cast<double>(v)) != 0)
		return lo;
#else
	if (std::isnan(v))
		return lo;
#endif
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

inline Vec3 lerp(const Vec3 & a, const Vec3 & b, float t)
{
	return Vec3(lerpf(a.x, b.x, t), lerpf(a.y, b.y, t), lerpf(a.z, b.z, t));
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
	const float lenSq = lengthSq(v);
	if (!isFiniteF(lenSq) || lenSq <= 0.0f)
		return 0.0f;
	return std::sqrt(lenSq);
}

inline Vec3 normalize(const Vec3 & v, const Vec3 & fallback)
{
	if (!isFiniteV(v))
		return fallback;
	const float len = length(v);
	if (!isFiniteF(len) || len <= kEps)
		return fallback;
	const float inv = 1.0f / len;
	const Vec3 out(v.x * inv, v.y * inv, v.z * inv);
	return isFiniteV(out) ? out : fallback;
}

inline Quat quatNormalize(const Quat & q)
{
	const float nSq = q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w;
	if (!isFiniteF(nSq) || nSq <= 0.0f)
		return Quat(0.0f, 0.0f, 0.0f, 1.0f);
	const float n = std::sqrt(nSq);
	if (!isFiniteF(n) || n <= kEps)
		return Quat(0.0f, 0.0f, 0.0f, 1.0f);
	const float inv = 1.0f / n;
	const Quat out(q.x * inv, q.y * inv, q.z * inv, q.w * inv);
	if (!isFiniteF(out.x) || !isFiniteF(out.y) || !isFiniteF(out.z) || !isFiniteF(out.w))
		return Quat(0.0f, 0.0f, 0.0f, 1.0f);
	return out;
}

inline Quat quatFromAxisAngle(const Vec3 & axisUnit, float angleRad)
{
	const float half = angleRad * 0.5f;
	const float s = std::sin(half);
	return quatNormalize(Quat(axisUnit.x * s, axisUnit.y * s, axisUnit.z * s, std::cos(half)));
}

inline Quat quatMul(const Quat & a, const Quat & b)
{
	return Quat(
		a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
		a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
		a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
		a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z);
}

inline Quat quatFromTo(const Vec3 & fromUnit, const Vec3 & toUnit)
{
	const float d = clampf(dot(fromUnit, toUnit), -1.0f, 1.0f);
	if (d > 0.9999999f)
		return Quat(0.0f, 0.0f, 0.0f, 1.0f);
	if (d < -0.9999999f)
	{
		Vec3 ortho = cross(Vec3(1.0f, 0.0f, 0.0f), fromUnit);
		if (lengthSq(ortho) < 1.0e-4f)
			ortho = cross(Vec3(0.0f, 0.0f, 1.0f), fromUnit);
		return quatFromAxisAngle(normalize(ortho, Vec3(0.0f, 1.0f, 0.0f)), kPi);
	}
	const Vec3 c = cross(fromUnit, toUnit);
	return quatNormalize(Quat(c.x, c.y, c.z, 1.0f + d));
}

inline Quat quatSlerp(const Quat & a, const Quat & bIn, float t)
{
	Quat b = bIn;
	float cosHalf = a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w;
	if (cosHalf < 0.0f)
	{
		b.x = -b.x; b.y = -b.y; b.z = -b.z; b.w = -b.w;
		cosHalf = -cosHalf;
	}
	if (cosHalf > 0.9995f)
	{
		return quatNormalize(Quat(
			lerpf(a.x, b.x, t),
			lerpf(a.y, b.y, t),
			lerpf(a.z, b.z, t),
			lerpf(a.w, b.w, t)));
	}
	const float halfTheta = std::acos(clampf(cosHalf, -1.0f, 1.0f));
	const float sinHalf = std::sqrt((std::max)(0.0f, 1.0f - cosHalf * cosHalf));
	const float wa = std::sin((1.0f - t) * halfTheta) / sinHalf;
	const float wb = std::sin(t * halfTheta) / sinHalf;
	return quatNormalize(Quat(
		a.x * wa + b.x * wb,
		a.y * wa + b.y * wb,
		a.z * wa + b.z * wb,
		a.w * wa + b.w * wb));
}

inline Vec3 quatRotate(const Quat & q, const Vec3 & v)
{
	const Vec3 u(q.x, q.y, q.z);
	const Vec3 t = mul(cross(u, v), 2.0f);
	return add(add(v, mul(t, q.w)), cross(u, t));
}

inline Vec3 clampDirectionToCone(const Vec3 & dirUnit, const Vec3 & parentDirUnit, float maxAngleRad)
{
	if (!isFiniteF(maxAngleRad) || maxAngleRad >= kPi - 1.0e-4f)
		return dirUnit;
	const float c = clampf(dot(dirUnit, parentDirUnit), -1.0f, 1.0f);
	const float angle = std::acos(c);
	if (angle <= maxAngleRad)
		return dirUnit;
	const Vec3 axis = normalize(cross(parentDirUnit, dirUnit), Vec3(0.0f, 1.0f, 0.0f));
	return normalize(quatRotate(quatFromAxisAngle(axis, maxAngleRad), parentDirUnit), parentDirUnit);
}

inline float smoothValue(float current, float target, float dt, float smoothTime)
{
	if (smoothTime <= 0.0001f)
		return target;
	const float alpha = 1.0f - std::exp(-dt / smoothTime);
	return current + (target - current) * clampf(alpha, 0.0f, 1.0f);
}

inline Vec3 smoothVec(const Vec3 & current, const Vec3 & target, float dt, float smoothTime)
{
	if (smoothTime <= 0.0001f)
		return target;
	const float alpha = clampf(1.0f - std::exp(-dt / smoothTime), 0.0f, 1.0f);
	return lerp(current, target, alpha);
}

} // anonymous namespace

// ----------------------------------------------------------------------
// Mat3x4
// ----------------------------------------------------------------------

Mat3x4::Mat3x4()
{
	std::memset(m, 0, sizeof(m));
	m[0][0] = 1.0f;
	m[1][1] = 1.0f;
	m[2][2] = 1.0f;
}

Mat3x4 Mat3x4::identity()
{
	return Mat3x4();
}

Vec3 Mat3x4::getPosition() const
{
	return Vec3(m[0][3], m[1][3], m[2][3]);
}

void Mat3x4::setPosition(const Vec3 & p)
{
	m[0][3] = p.x;
	m[1][3] = p.y;
	m[2][3] = p.z;
}

Vec3 Mat3x4::getAxisX() const { return Vec3(m[0][0], m[1][0], m[2][0]); }
Vec3 Mat3x4::getAxisY() const { return Vec3(m[0][1], m[1][1], m[2][1]); }
Vec3 Mat3x4::getAxisZ() const { return Vec3(m[0][2], m[1][2], m[2][2]); }

Quat Mat3x4::getRotation() const
{
	if (!isFiniteF(m[0][0]) || !isFiniteF(m[0][1]) || !isFiniteF(m[0][2]) ||
	    !isFiniteF(m[1][0]) || !isFiniteF(m[1][1]) || !isFiniteF(m[1][2]) ||
	    !isFiniteF(m[2][0]) || !isFiniteF(m[2][1]) || !isFiniteF(m[2][2]))
	{
		return Quat(0.0f, 0.0f, 0.0f, 1.0f);
	}

	const float trace = m[0][0] + m[1][1] + m[2][2];
	Quat q;
	if (trace > 0.0f)
	{
		const float disc = trace + 1.0f;
		const float s = (disc > 0.0f) ? (std::sqrt(disc) * 2.0f) : 0.0f;
		if (!isFiniteF(s) || s <= kEps)
			return Quat(0.0f, 0.0f, 0.0f, 1.0f);
		const float invS = 1.0f / s;
		q.w = 0.25f * s;
		q.x = (m[2][1] - m[1][2]) * invS;
		q.y = (m[0][2] - m[2][0]) * invS;
		q.z = (m[1][0] - m[0][1]) * invS;
	}
	else if (m[0][0] > m[1][1] && m[0][0] > m[2][2])
	{
		const float disc = 1.0f + m[0][0] - m[1][1] - m[2][2];
		const float s = (disc > 0.0f) ? (std::sqrt(disc) * 2.0f) : 0.0f;
		if (!isFiniteF(s) || s <= kEps)
			return Quat(0.0f, 0.0f, 0.0f, 1.0f);
		const float invS = 1.0f / s;
		q.w = (m[2][1] - m[1][2]) * invS;
		q.x = 0.25f * s;
		q.y = (m[0][1] + m[1][0]) * invS;
		q.z = (m[0][2] + m[2][0]) * invS;
	}
	else if (m[1][1] > m[2][2])
	{
		const float disc = 1.0f + m[1][1] - m[0][0] - m[2][2];
		const float s = (disc > 0.0f) ? (std::sqrt(disc) * 2.0f) : 0.0f;
		if (!isFiniteF(s) || s <= kEps)
			return Quat(0.0f, 0.0f, 0.0f, 1.0f);
		const float invS = 1.0f / s;
		q.w = (m[0][2] - m[2][0]) * invS;
		q.x = (m[0][1] + m[1][0]) * invS;
		q.y = 0.25f * s;
		q.z = (m[1][2] + m[2][1]) * invS;
	}
	else
	{
		const float disc = 1.0f + m[2][2] - m[0][0] - m[1][1];
		const float s = (disc > 0.0f) ? (std::sqrt(disc) * 2.0f) : 0.0f;
		if (!isFiniteF(s) || s <= kEps)
			return Quat(0.0f, 0.0f, 0.0f, 1.0f);
		const float invS = 1.0f / s;
		q.w = (m[1][0] - m[0][1]) * invS;
		q.x = (m[0][2] + m[2][0]) * invS;
		q.y = (m[1][2] + m[2][1]) * invS;
		q.z = 0.25f * s;
	}
	return quatNormalize(q);
}

void Mat3x4::setRotation(const Quat & qIn)
{
	const Quat q = quatNormalize(qIn);
	const float xx = q.x * q.x, yy = q.y * q.y, zz = q.z * q.z;
	const float xy = q.x * q.y, xz = q.x * q.z, yz = q.y * q.z;
	const float wx = q.w * q.x, wy = q.w * q.y, wz = q.w * q.z;

	m[0][0] = 1.0f - 2.0f * (yy + zz);
	m[0][1] = 2.0f * (xy - wz);
	m[0][2] = 2.0f * (xz + wy);

	m[1][0] = 2.0f * (xy + wz);
	m[1][1] = 1.0f - 2.0f * (xx + zz);
	m[1][2] = 2.0f * (yz - wx);

	m[2][0] = 2.0f * (xz - wy);
	m[2][1] = 2.0f * (yz + wx);
	m[2][2] = 1.0f - 2.0f * (xx + yy);
}

Vec3 Mat3x4::transformPoint(const Vec3 & p) const
{
	return Vec3(
		m[0][0] * p.x + m[0][1] * p.y + m[0][2] * p.z + m[0][3],
		m[1][0] * p.x + m[1][1] * p.y + m[1][2] * p.z + m[1][3],
		m[2][0] * p.x + m[2][1] * p.y + m[2][2] * p.z + m[2][3]);
}

Vec3 Mat3x4::transformVector(const Vec3 & v) const
{
	return Vec3(
		m[0][0] * v.x + m[0][1] * v.y + m[0][2] * v.z,
		m[1][0] * v.x + m[1][1] * v.y + m[1][2] * v.z,
		m[2][0] * v.x + m[2][1] * v.y + m[2][2] * v.z);
}

// ----------------------------------------------------------------------
// Default parameter structs
// ----------------------------------------------------------------------

TwoBoneIkInput::TwoBoneIkInput()
	: weight(1.0f), softExtension(0.985f)
{}

FootIkInput::FootIkInput()
	: footSoleHeight(0.08f)
	, maxPelvisDrop(0.45f)
	, maxAnkleTiltRad(0.55f)
	, probeHeightAbove(0.65f)
	, probeLength(1.40f)
	, blendWeight(1.0f)
	, smoothTimeSeconds(0.06f)
	, dtSeconds(1.0f / 60.0f)
{}

FootIkState::FootIkState()
	: smoothedPelvisOffset(0.0f)
	, smoothedLeftFootOffset(0.0f)
	, smoothedRightFootOffset(0.0f)
	, smoothedLeftNormal(0.0f, 1.0f, 0.0f)
	, smoothedRightNormal(0.0f, 1.0f, 0.0f)
{}

ProceduralPoseInput::ProceduralPoseInput()
	: timeSeconds(0.0f)
	, exertion(0.0f)
	, forwardSpeed(0.0f)
	, lateralSpeed(0.0f)
	, yawAngularVelocity(0.0f)
	, maxLeanRadians(0.22f)
{}

SpringChainNode::SpringChainNode()
	: stiffness(60.0f)
	, damping(10.0f)
	, maxDisplacement(0.25f)
	, pinned(false)
{}

ClothSimParams::ClothSimParams()
	: gravity(0.0f, -9.81f, 0.0f)
	, windAccel(0.0f, 0.0f, 0.0f)
	, windTurbulence(0.6f)
	, damping(0.03f)
	, substeps(3)
	, constraintIterations(2)
	, maxSubstepDt(1.0f / 60.0f)
	, teleportThreshold(3.0f)
{}

RagdollBodyDesc::RagdollBodyDesc()
	: boneIndex(-1)
	, parentBoneIndex(-1)
	, capsuleRadius(0.08f)
	, capsuleHalfHeight(0.15f)
	, massKg(5.0f)
{}

// ----------------------------------------------------------------------
// 1. Two-Bone Analytic IK
// ----------------------------------------------------------------------

bool solveTwoBoneIk(const TwoBoneIkInput & input, TwoBoneIkResult & outResult)
{
	if (!isFiniteV(input.rootPos) ||
	    !isFiniteV(input.midPos) ||
	    !isFiniteV(input.endPos) ||
	    !isFiniteV(input.targetPos) ||
	    !isFiniteV(input.poleVectorPos) ||
	    !isFiniteF(input.weight) ||
	    !isFiniteF(input.softExtension))
	{
		return false;
	}

	const float l1 = length(sub(input.midPos, input.rootPos));
	const float l2 = length(sub(input.endPos, input.midPos));
	if (!isFiniteF(l1) || !isFiniteF(l2) || l1 <= kEps || l2 <= kEps)
		return false;

	const float w = clampf(input.weight, 0.0f, 1.0f);
	const Vec3 blendedTarget = lerp(input.endPos, input.targetPos, w);

	Vec3 toTarget = sub(blendedTarget, input.rootPos);
	float dist = length(toTarget);
	const float minReach = std::fabs(l1 - l2) + 1.0e-3f;
	const float maxReach = (l1 + l2) - 1.0e-3f;

	// Soft-extension curve to eliminate abrupt knee/elbow popping
	bool clamped = false;
	const float rawDist = dist;
	const float softRatio = clampf(input.softExtension, 0.80f, 0.999f);
	const float softStart = maxReach * softRatio;
	if (rawDist > softStart && maxReach > softStart + kEps)
	{
		const float excess = rawDist - softStart;
		const float span   = maxReach - softStart;
		dist = softStart + span * (1.0f - std::exp(-excess / span));
		clamped = true;
		if (dist > maxReach)
			dist = maxReach;
	}
	else if (rawDist > maxReach)
	{
		dist = maxReach;
		clamped = true;
	}
	if (dist < minReach)
	{
		dist = minReach;
		clamped = true;
	}

	const Vec3 dir = normalize(toTarget, Vec3(0.0f, -1.0f, 0.0f));

	// Law of cosines for angle at root joint
	const float cosAngle = clampf((l1 * l1 + dist * dist - l2 * l2) / (2.0f * l1 * dist), -1.0f, 1.0f);
	const float sinAngle = std::sqrt((std::max)(0.0f, 1.0f - cosAngle * cosAngle));

	// Build orthonormal bend direction in the (target, pole) plane
	Vec3 toPole = sub(input.poleVectorPos, input.rootPos);
	Vec3 bendDir = sub(toPole, mul(dir, dot(toPole, dir)));
	if (lengthSq(bendDir) <= kEps)
	{
		const Vec3 oldUpper = sub(input.midPos, input.rootPos);
		bendDir = sub(oldUpper, mul(dir, dot(oldUpper, dir)));
	}
	bendDir = normalize(bendDir, Vec3(0.0f, 0.0f, 1.0f));

	const Vec3 solvedMid = add(input.rootPos, add(mul(dir, l1 * cosAngle), mul(bendDir, l1 * sinAngle)));
	const Vec3 solvedEnd = add(input.rootPos, mul(dir, dist));

	const Vec3 oldUpperUnit = normalize(sub(input.midPos, input.rootPos), dir);
	const Vec3 newUpperUnit = normalize(sub(solvedMid, input.rootPos), dir);
	const Vec3 oldLowerUnit = normalize(sub(input.endPos, input.midPos), dir);
	const Vec3 newLowerUnit = normalize(sub(solvedEnd, solvedMid), dir);

	outResult.newMidPos    = solvedMid;
	outResult.newEndPos    = solvedEnd;
	outResult.rootDeltaRot = quatFromTo(oldUpperUnit, newUpperUnit);
	outResult.midDeltaRot  = quatFromTo(quatRotate(outResult.rootDeltaRot, oldLowerUnit), newLowerUnit);
	outResult.reachRatio   = dist / (l1 + l2);
	outResult.clamped      = clamped;
	return true;
}

// ----------------------------------------------------------------------
// 2. FABRIK & CCD Chain Solvers
// ----------------------------------------------------------------------

static const int kMaxChainIkIterations = 64;

bool solveFabrikChain(
	std::vector<Vec3> &                       jointPositions,
	const std::vector<float> &                boneLengths,
	const Vec3 &                              targetPos,
	const std::vector<ChainJointConstraint> * optionalConstraints,
	const ChainIkParams &                     params)
{
	const size_t n = jointPositions.size();
	if (n < 2 || boneLengths.size() != n - 1)
		return false;
	if (!isFiniteV(targetPos) || !isFiniteF(params.tolerance) || params.tolerance < 0.0f)
		return false;
	for (size_t i = 0; i < n; ++i)
	{
		if (!isFiniteV(jointPositions[i]))
			return false;
	}
	for (size_t i = 0; i + 1 < n; ++i)
	{
		if (!isFiniteF(boneLengths[i]) || boneLengths[i] < 0.0f)
			return false;
	}

	const float tolSq = params.tolerance * params.tolerance;
	if (!isFiniteF(tolSq))
		return false;

	const float w = clampf(params.weight, 0.0f, 1.0f);
	std::vector<Vec3> original;
	if (w < 0.9999f)
		original = jointPositions;

	const Vec3 rootAnchor = jointPositions[0];
	const int maxIter = (params.maxIterations > 0)
		? ((params.maxIterations < kMaxChainIkIterations) ? params.maxIterations : kMaxChainIkIterations)
		: 1;

	bool converged = false;
	for (int iter = 0; iter < maxIter; ++iter)
	{
		if (lengthSq(sub(jointPositions[n - 1], targetPos)) <= tolSq)
		{
			converged = true;
			break;
		}

		// Backward pass (pull effector toward target)
		jointPositions[n - 1] = targetPos;
		for (int i = static_cast<int>(n) - 2; i >= 0; --i)
		{
			const Vec3 dir = normalize(sub(jointPositions[i], jointPositions[i + 1]), Vec3(0.0f, -1.0f, 0.0f));
			jointPositions[i] = add(jointPositions[i + 1], mul(dir, boneLengths[i]));
		}

		// Forward pass (pin root + apply swing cone constraints)
		jointPositions[0] = rootAnchor;
		for (size_t i = 0; i + 1 < n; ++i)
		{
			Vec3 dir = normalize(sub(jointPositions[i + 1], jointPositions[i]), Vec3(0.0f, 1.0f, 0.0f));
			if (optionalConstraints && i < optionalConstraints->size() && i > 0)
			{
				const Vec3 parentDir = normalize(
					sub(jointPositions[i], jointPositions[i - 1]),
					Vec3(0.0f, 1.0f, 0.0f));
				dir = clampDirectionToCone(dir, parentDir, (*optionalConstraints)[i].maxSwingRadians);
			}
			jointPositions[i + 1] = add(jointPositions[i], mul(dir, boneLengths[i]));
		}
	}

	if (w < 0.9999f)
	{
		for (size_t i = 1; i < n; ++i)
			jointPositions[i] = lerp(original[i], jointPositions[i], w);
	}
	return converged || (lengthSq(sub(jointPositions[n - 1], targetPos)) <= tolSq);
}

bool solveCcdChain(
	std::vector<Vec3> &                       jointPositions,
	const Vec3 &                              targetPos,
	const std::vector<ChainJointConstraint> * optionalConstraints,
	const ChainIkParams &                     params)
{
	const size_t n = jointPositions.size();
	if (n < 2)
		return false;
	if (!isFiniteV(targetPos) || !isFiniteF(params.tolerance) || params.tolerance < 0.0f)
		return false;
	for (size_t i = 0; i < n; ++i)
	{
		if (!isFiniteV(jointPositions[i]))
			return false;
	}

	const float tolSq = params.tolerance * params.tolerance;
	if (!isFiniteF(tolSq))
		return false;

	const float w = clampf(params.weight, 0.0f, 1.0f);
	std::vector<Vec3> original;
	if (w < 0.9999f)
		original = jointPositions;

	const int maxIter = (params.maxIterations > 0)
		? ((params.maxIterations < kMaxChainIkIterations) ? params.maxIterations : kMaxChainIkIterations)
		: 1;

	bool converged = false;
	for (int iter = 0; iter < maxIter; ++iter)
	{
		if (lengthSq(sub(jointPositions[n - 1], targetPos)) <= tolSq)
		{
			converged = true;
			break;
		}

		for (int i = static_cast<int>(n) - 2; i >= 0; --i)
		{
			const Vec3 joint = jointPositions[i];
			const Vec3 toEff = sub(jointPositions[n - 1], joint);
			const Vec3 toTgt = sub(targetPos, joint);
			const float toEffSq = lengthSq(toEff);
			const float toTgtSq = lengthSq(toTgt);
			if (!isFiniteF(toEffSq) || !isFiniteF(toTgtSq) || toEffSq <= kEps || toTgtSq <= kEps)
				continue;

			const float mobility = (optionalConstraints && static_cast<size_t>(i) < optionalConstraints->size())
				? clampf((*optionalConstraints)[i].weight, 0.0f, 1.0f)
				: 1.0f;
			if (mobility <= kEps)
				continue;

			Quat stepRot = quatFromTo(normalize(toEff, Vec3(0.0f, 1.0f, 0.0f)),
			                          normalize(toTgt, Vec3(0.0f, 1.0f, 0.0f)));
			if (mobility < 0.999f)
				stepRot = quatSlerp(Quat(0.0f, 0.0f, 0.0f, 1.0f), stepRot, mobility);

			for (size_t k = static_cast<size_t>(i) + 1; k < n; ++k)
			{
				const Vec3 rel = sub(jointPositions[k], joint);
				jointPositions[k] = add(joint, quatRotate(stepRot, rel));
			}

			if (optionalConstraints && static_cast<size_t>(i) < optionalConstraints->size() && i > 0)
			{
				const Vec3 parentDir = normalize(
					sub(jointPositions[i], jointPositions[i - 1]),
					Vec3(0.0f, 1.0f, 0.0f));
				const Vec3 childVec = sub(jointPositions[i + 1], joint);
				const float childLen = length(childVec);
				if (isFiniteF(childLen) && childLen > kEps)
				{
					const Vec3 origDir = normalize(childVec, parentDir);
					const Vec3 clampedDir = clampDirectionToCone(
						origDir,
						parentDir,
						(*optionalConstraints)[i].maxSwingRadians);
					if (lengthSq(sub(clampedDir, origDir)) > 1.0e-10f)
					{
						const Quat clampRot = quatFromTo(origDir, clampedDir);
						for (size_t k = static_cast<size_t>(i) + 1; k < n; ++k)
						{
							const Vec3 rel = sub(jointPositions[k], joint);
							jointPositions[k] = add(joint, quatRotate(clampRot, rel));
						}
					}
				}
			}
		}
	}

	if (w < 0.9999f)
	{
		for (size_t i = 1; i < n; ++i)
			jointPositions[i] = lerp(original[i], jointPositions[i], w);
	}
	return converged || (lengthSq(sub(jointPositions[n - 1], targetPos)) <= tolSq);
}

// ----------------------------------------------------------------------
// 3. Foot IK
// ----------------------------------------------------------------------

static Quat clampTiltFromUp(const Vec3 & normal, float maxTiltRad)
{
	const Vec3 up(0.0f, 1.0f, 0.0f);
	const Vec3 n = normalize(normal, up);
	const float c = clampf(dot(up, n), -1.0f, 1.0f);
	const float angle = std::acos(c);
	if (angle <= kEps)
		return Quat(0.0f, 0.0f, 0.0f, 1.0f);
	const float clamped = (std::min)(angle, maxTiltRad);
	const Vec3 axis = normalize(cross(up, n), Vec3(1.0f, 0.0f, 0.0f));
	return quatFromAxisAngle(axis, clamped);
}

void solveFootIk(
	const FootIkInput & input,
	GroundRayCastFn     rayCastFn,
	void *              userData,
	FootIkState &       ioState,
	FootIkOutput &      outOutput)
{
	const float dt = clampf(input.dtSeconds, 0.0f, 0.1f);
	const float w  = clampf(input.blendWeight, 0.0f, 1.0f);

	FootGroundHit leftHit;
	FootGroundHit rightHit;
	if (rayCastFn && w > 0.001f)
	{
		leftHit  = rayCastFn(Vec3(input.leftFootPos.x,  input.leftFootPos.y  + input.probeHeightAbove, input.leftFootPos.z),  input.probeLength, userData);
		rightHit = rayCastFn(Vec3(input.rightFootPos.x, input.rightFootPos.y + input.probeHeightAbove, input.rightFootPos.z), input.probeLength, userData);
	}

	if (leftHit.hit && !isFiniteF(leftHit.groundY))
		leftHit.hit = false;
	if (rightHit.hit && !isFiniteF(rightHit.groundY))
		rightHit.hit = false;

	const Vec3 leftTargetNormal  = (leftHit.hit && isFiniteV(leftHit.normal))  ? leftHit.normal  : Vec3(0.0f, 1.0f, 0.0f);
	const Vec3 rightTargetNormal = (rightHit.hit && isFiniteV(rightHit.normal)) ? rightHit.normal : Vec3(0.0f, 1.0f, 0.0f);

	const float desiredLeftOff = leftHit.hit
		? (leftHit.groundY + input.footSoleHeight - input.leftFootPos.y)
		: 0.0f;
	const float desiredRightOff = rightHit.hit
		? (rightHit.groundY + input.footSoleHeight - input.rightFootPos.y)
		: 0.0f;

	float desiredPelvisOff = 0.0f;
	if (leftHit.hit && rightHit.hit)
		desiredPelvisOff = (std::min)(desiredLeftOff, desiredRightOff);
	else if (leftHit.hit)
		desiredPelvisOff = desiredLeftOff;
	else if (rightHit.hit)
		desiredPelvisOff = desiredRightOff;

	desiredPelvisOff = clampf(desiredPelvisOff, -input.maxPelvisDrop, 0.0f) * w;

	ioState.smoothedPelvisOffset    = smoothValue(ioState.smoothedPelvisOffset, desiredPelvisOff, dt, input.smoothTimeSeconds);
	ioState.smoothedLeftFootOffset  = smoothValue(ioState.smoothedLeftFootOffset, desiredLeftOff * w, dt, input.smoothTimeSeconds);
	ioState.smoothedRightFootOffset = smoothValue(ioState.smoothedRightFootOffset, desiredRightOff * w, dt, input.smoothTimeSeconds);
	ioState.smoothedLeftNormal      = normalize(smoothVec(ioState.smoothedLeftNormal, leftTargetNormal, dt, input.smoothTimeSeconds), Vec3(0.0f, 1.0f, 0.0f));
	ioState.smoothedRightNormal     = normalize(smoothVec(ioState.smoothedRightNormal, rightTargetNormal, dt, input.smoothTimeSeconds), Vec3(0.0f, 1.0f, 0.0f));

	outOutput.pelvisOffsetY      = ioState.smoothedPelvisOffset;
	outOutput.leftAnkleTarget    = Vec3(input.leftFootPos.x,  input.leftFootPos.y  + ioState.smoothedLeftFootOffset,  input.leftFootPos.z);
	outOutput.rightAnkleTarget   = Vec3(input.rightFootPos.x, input.rightFootPos.y + ioState.smoothedRightFootOffset, input.rightFootPos.z);
	outOutput.leftAnkleAlignRot  = clampTiltFromUp(ioState.smoothedLeftNormal,  input.maxAnkleTiltRad * w);
	outOutput.rightAnkleAlignRot = clampTiltFromUp(ioState.smoothedRightNormal, input.maxAnkleTiltRad * w);
	outOutput.leftGrounded       = leftHit.hit;
	outOutput.rightGrounded      = rightHit.hit;
}

// ----------------------------------------------------------------------
// 4. Procedural Breathing, Lean & Secondary Spring-Damper Chains
// ----------------------------------------------------------------------

ProceduralPoseOutput evaluateProceduralPose(const ProceduralPoseInput & input)
{
	ProceduralPoseOutput out;

	const float ex = clampf(input.exertion, 0.0f, 1.0f);
	const float breathFreqHz  = lerpf(0.24f, 0.62f, ex);
	const float breathAmpRad  = lerpf(0.018f, 0.055f, ex);
	const float phase         = input.timeSeconds * breathFreqHz * 2.0f * kPi;
	const float breathWave    = std::sin(phase);

	// Pitch forward with acceleration/speed, roll into turns (banking)
	const float fwdLean  = clampf(input.forwardSpeed * 0.022f, -input.maxLeanRadians, input.maxLeanRadians);
	const float bankRoll = clampf(-input.yawAngularVelocity * 0.08f - input.lateralSpeed * 0.02f,
	                              -input.maxLeanRadians, input.maxLeanRadians);

	out.pelvisTiltDelta      = quatFromAxisAngle(Vec3(0.0f, 0.0f, 1.0f), bankRoll * 0.35f);
	out.spineLeanDelta       = quatMul(quatFromAxisAngle(Vec3(1.0f, 0.0f, 0.0f), fwdLean),
	                                   quatFromAxisAngle(Vec3(0.0f, 0.0f, 1.0f), bankRoll * 0.65f));
	out.chestBreathDelta     = quatFromAxisAngle(Vec3(1.0f, 0.0f, 0.0f), breathWave * breathAmpRad);
	out.clavicleBreathDelta  = quatFromAxisAngle(Vec3(0.0f, 0.0f, 1.0f), breathWave * breathAmpRad * 0.6f);
	out.chestExpansionOffset = (breathWave * 0.5f + 0.5f) * lerpf(0.006f, 0.020f, ex);
	return out;
}

SpringDamperChain::SpringDamperChain()
	: m_initialized(false)
{}

void SpringDamperChain::reset(const Mat3x4 & anchorTransform)
{
	m_lastAnchorPos = anchorTransform.getPosition();
	m_initialized = true;
	for (size_t i = 0; i < nodes.size(); ++i)
	{
		nodes[i].currentPos = anchorTransform.transformPoint(nodes[i].restLocalOffset);
		nodes[i].velocity   = Vec3(0.0f, 0.0f, 0.0f);
	}
}

void SpringDamperChain::update(
	const Mat3x4 & anchorTransform,
	const Vec3 &   gravity,
	const Vec3 &   windAccel,
	float          dtSeconds,
	float          teleportThreshold)
{
	const Vec3 anchorPos = anchorTransform.getPosition();
	if (!isFiniteV(anchorPos))
		return;

	const bool teleportValid = isFiniteF(teleportThreshold) && teleportThreshold > 0.0f;
	if (!m_initialized || (teleportValid && length(sub(anchorPos, m_lastAnchorPos)) > teleportThreshold))
	{
		reset(anchorTransform);
		return;
	}
	m_lastAnchorPos = anchorPos;

	if (!isFiniteF(dtSeconds))
		return;
	const float dt = clampf(dtSeconds, 0.0f, 0.05f);
	if (dt <= kEps)
		return;

	const Vec3 safeGravity = isFiniteV(gravity) ? gravity : Vec3(0.0f, 0.0f, 0.0f);
	const Vec3 safeWind    = isFiniteV(windAccel) ? windAccel : Vec3(0.0f, 0.0f, 0.0f);

	// Semi-implicit Euler stability: 2*(c*dt) + (k*dt^2) < 4
	const float maxStiffness = (std::min)(1000.0f, 1.5f / (dt * dt));
	const float maxDamping   = (std::min)(200.0f, 0.9f / dt);

	for (size_t i = 0; i < nodes.size(); ++i)
	{
		SpringChainNode & node = nodes[i];
		const Vec3 targetWorld = anchorTransform.transformPoint(node.restLocalOffset);
		if (!isFiniteV(targetWorld))
			continue;
		if (node.pinned)
		{
			node.currentPos = targetWorld;
			node.velocity   = Vec3(0.0f, 0.0f, 0.0f);
			continue;
		}

		if (!isFiniteV(node.currentPos) || !isFiniteV(node.velocity))
		{
			node.currentPos = targetWorld;
			node.velocity   = Vec3(0.0f, 0.0f, 0.0f);
			continue;
		}

		const float stiffness = clampf(node.stiffness, 0.0f, maxStiffness);
		const float damping   = clampf(node.damping, 0.0f, maxDamping);

		// Semi-implicit Euler spring-damper integration
		const Vec3 springForce = mul(sub(targetWorld, node.currentPos), stiffness);
		const Vec3 dampForce   = mul(node.velocity, -damping);
		const Vec3 totalAccel  = add(add(springForce, dampForce), add(safeGravity, safeWind));

		const Vec3 nextVel = add(node.velocity, mul(totalAccel, dt));
		const Vec3 nextPos = add(node.currentPos, mul(nextVel, dt));
		if (!isFiniteV(nextVel) || !isFiniteV(nextPos))
		{
			node.currentPos = targetWorld;
			node.velocity   = Vec3(0.0f, 0.0f, 0.0f);
			continue;
		}
		node.velocity   = nextVel;
		node.currentPos = nextPos;

		// Hard displacement limit keeps chains attached at extreme velocities
		if (isFiniteF(node.maxDisplacement) && node.maxDisplacement > 0.0f)
		{
			const Vec3 disp = sub(node.currentPos, targetWorld);
			const float dLen = length(disp);
			if (isFiniteF(dLen) && dLen > node.maxDisplacement && dLen > kEps)
			{
				const Vec3 dir = mul(disp, 1.0f / dLen);
				node.currentPos = add(targetWorld, mul(dir, node.maxDisplacement));
				const float radialVel = dot(node.velocity, dir);
				if (radialVel > 0.0f)
					node.velocity = sub(node.velocity, mul(dir, radialVel));
				node.velocity = mul(node.velocity, 0.5f);
			}
		}
	}
}

// ----------------------------------------------------------------------
// 5. CPU XPBD Cloth Solver
// ----------------------------------------------------------------------

XpbdClothSolver::XpbdClothSolver()
	: m_hasPinRef(false)
{}

void XpbdClothSolver::clear()
{
	particles.clear();
	constraints.clear();
	m_lambdaScratch.clear();
	m_hasPinRef = false;
}

void XpbdClothSolver::buildGrid(
	int          cols,
	int          rows,
	float        width,
	float        height,
	const Vec3 & origin,
	int          pinBoneIndex,
	float        stretchCompliance,
	float        bendCompliance)
{
	clear();
	if (cols < 2 || rows < 2)
		return;

	particles.reserve(static_cast<size_t>(cols * rows));
	const float dx = width / static_cast<float>(cols - 1);
	const float dy = height / static_cast<float>(rows - 1);

	for (int r = 0; r < rows; ++r)
	{
		for (int c = 0; c < cols; ++c)
		{
			ClothParticle p;
			const float x = origin.x + (static_cast<float>(c) - static_cast<float>(cols - 1) * 0.5f) * dx;
			const float y = origin.y - static_cast<float>(r) * dy;
			const float z = origin.z;
			p.pos            = Vec3(x, y, z);
			p.prevPos        = p.pos;
			p.pinLocalOffset = p.pos;
			if (r == 0)
			{
				p.invMass      = 0.0f;
				p.pinBoneIndex = pinBoneIndex;
			}
			else
			{
				p.invMass      = 1.0f;
				p.pinBoneIndex = -1;
			}
			particles.push_back(p);
		}
	}

	auto idx = [cols](int c, int r) -> uint32_t {
		return static_cast<uint32_t>(r * cols + c);
	};

	for (int r = 0; r < rows; ++r)
	{
		for (int c = 0; c < cols; ++c)
		{
			const uint32_t i0 = idx(c, r);
			if (c + 1 < cols)
				constraints.push_back(ClothDistanceConstraint(i0, idx(c + 1, r), dx, stretchCompliance));
			if (r + 1 < rows)
				constraints.push_back(ClothDistanceConstraint(i0, idx(c, r + 1), dy, stretchCompliance));
			if (c + 1 < cols && r + 1 < rows)
			{
				const float diag = std::sqrt(dx * dx + dy * dy);
				constraints.push_back(ClothDistanceConstraint(i0, idx(c + 1, r + 1), diag, stretchCompliance));
				constraints.push_back(ClothDistanceConstraint(idx(c + 1, r), idx(c, r + 1), diag, stretchCompliance));
			}
			// Bending skip constraints (2 hops)
			if (c + 2 < cols)
				constraints.push_back(ClothDistanceConstraint(i0, idx(c + 2, r), dx * 2.0f, bendCompliance));
			if (r + 2 < rows)
				constraints.push_back(ClothDistanceConstraint(i0, idx(c, r + 2), dy * 2.0f, bendCompliance));
		}
	}
}

void XpbdClothSolver::snapToPins(const std::vector<Mat3x4> & boneWorldTransforms)
{
	Vec3 refPos(0.0f, 0.0f, 0.0f);
	bool foundRef = false;
	for (size_t i = 0; i < particles.size(); ++i)
	{
		ClothParticle & p = particles[i];
		if (p.pinBoneIndex >= 0 && static_cast<size_t>(p.pinBoneIndex) < boneWorldTransforms.size())
		{
			const Mat3x4 & b = boneWorldTransforms[p.pinBoneIndex];
			p.pos = b.transformPoint(p.pinLocalOffset);
			p.prevPos = p.pos;
			p.velocity = Vec3(0.0f, 0.0f, 0.0f);
			if (!foundRef)
			{
				refPos = b.getPosition();
				foundRef = true;
			}
		}
	}
	if (foundRef)
	{
		m_lastPinRefPos = refPos;
		m_hasPinRef = true;
	}
}

void XpbdClothSolver::step(
	const std::vector<Mat3x4> &              boneWorldTransforms,
	const std::vector<ClothSphereCollider> & colliders,
	const ClothSimParams &                   params,
	float                                    timeSeconds,
	float                                    dtSeconds)
{
	if (particles.empty() || !isFiniteF(dtSeconds) || dtSeconds <= kEps)
		return;

	const Vec3 safeGravity   = isFiniteV(params.gravity) ? params.gravity : Vec3(0.0f, 0.0f, 0.0f);
	const Vec3 safeWindAccel = isFiniteV(params.windAccel) ? params.windAccel : Vec3(0.0f, 0.0f, 0.0f);
	const float safeWindTurb = isFiniteF(params.windTurbulence) ? params.windTurbulence : 0.0f;
	const float safeTime     = isFiniteF(timeSeconds) ? timeSeconds : 0.0f;
	const float maxSubDt     = (isFiniteF(params.maxSubstepDt) && params.maxSubstepDt > kEps)
		? params.maxSubstepDt
		: (1.0f / 60.0f);

	// Detect teleport from first pinned bone transform
	for (size_t i = 0; i < particles.size(); ++i)
	{
		const int bIdx = particles[i].pinBoneIndex;
		if (bIdx >= 0 && static_cast<size_t>(bIdx) < boneWorldTransforms.size())
		{
			const Vec3 curRef = boneWorldTransforms[bIdx].getPosition();
			if (isFiniteV(curRef))
			{
				if (m_hasPinRef && isFiniteF(params.teleportThreshold) && params.teleportThreshold > 0.0f &&
				    isFiniteV(m_lastPinRefPos) &&
				    length(sub(curRef, m_lastPinRefPos)) > params.teleportThreshold)
				{
					const Vec3 shift = sub(curRef, m_lastPinRefPos);
					for (size_t k = 0; k < particles.size(); ++k)
					{
						particles[k].pos      = add(particles[k].pos, shift);
						particles[k].prevPos  = particles[k].pos;
						particles[k].velocity = Vec3(0.0f, 0.0f, 0.0f);
					}
				}
				m_lastPinRefPos = curRef;
				m_hasPinRef = true;
			}
			break;
		}
	}

	const int substeps = (params.substeps > 0) ? params.substeps : 1;
	const float subDt = (std::min)(dtSeconds / static_cast<float>(substeps), maxSubDt);
	if (!isFiniteF(subDt) || subDt <= kEps)
		return;

	const float invDtSq = 1.0f / (subDt * subDt);
	if (!isFiniteF(invDtSq))
		return;
	const float dampMul = clampf(1.0f - params.damping, 0.0f, 1.0f);

	m_lambdaScratch.assign(constraints.size(), 0.0f);

	for (int s = 0; s < substeps; ++s)
	{
		if (s > 0)
			std::fill(m_lambdaScratch.begin(), m_lambdaScratch.end(), 0.0f);

		// 1. Predict particle positions & apply pin constraints
		for (size_t i = 0; i < particles.size(); ++i)
		{
			ClothParticle & p = particles[i];
			if (p.invMass <= 0.0f)
			{
				if (p.pinBoneIndex >= 0 && static_cast<size_t>(p.pinBoneIndex) < boneWorldTransforms.size())
				{
					const Vec3 pinPos = boneWorldTransforms[p.pinBoneIndex].transformPoint(p.pinLocalOffset);
					if (isFiniteV(pinPos))
						p.pos = pinPos;
				}
				p.prevPos = p.pos;
				p.velocity = Vec3(0.0f, 0.0f, 0.0f);
				continue;
			}

			const float gust = std::sin(safeTime * 3.1f + static_cast<float>(i) * 0.43f) * safeWindTurb;
			const Vec3 extAccel = add(safeGravity, add(safeWindAccel, Vec3(gust, gust * 0.25f, gust * 0.6f)));
			p.prevPos  = p.pos;
			p.velocity = mul(add(p.velocity, mul(extAccel, subDt)), dampMul);
			p.pos      = add(p.pos, mul(p.velocity, subDt));
		}

		// 2. XPBD distance / bending constraint solve
		const int iters = (params.constraintIterations > 0) ? params.constraintIterations : 1;
		for (int it = 0; it < iters; ++it)
		{
			for (size_t ci = 0; ci < constraints.size(); ++ci)
			{
				const ClothDistanceConstraint & c = constraints[ci];
				if (c.a >= particles.size() || c.b >= particles.size())
					continue;
				ClothParticle & pa = particles[c.a];
				ClothParticle & pb = particles[c.b];
				const float wSum = pa.invMass + pb.invMass;
				if (!isFiniteF(wSum) || wSum <= kEps)
					continue;

				const Vec3 diff = sub(pb.pos, pa.pos);
				const float dist = length(diff);
				if (!isFiniteF(dist) || dist <= kEps)
					continue;

				const float restLen = isFiniteF(c.restLength) ? c.restLength : 0.0f;
				const float compliance = (isFiniteF(c.compliance) && c.compliance > 0.0f) ? c.compliance : 0.0f;
				const float C = dist - restLen;
				const float alphaTilde = compliance * invDtSq;
				const float denom = wSum + alphaTilde;
				if (!isFiniteF(denom) || denom <= kEps)
					continue;
				const float dLambda = -(C + alphaTilde * m_lambdaScratch[ci]) / denom;
				if (!isFiniteF(dLambda))
					continue;
				m_lambdaScratch[ci] += dLambda;

				const Vec3 n = mul(diff, 1.0f / dist);
				if (pa.invMass > 0.0f)
					pa.pos = add(pa.pos, mul(n, -pa.invMass * dLambda));
				if (pb.invMass > 0.0f)
					pb.pos = add(pb.pos, mul(n, pb.invMass * dLambda));
			}

			// 3. Sphere collider push-out
			for (size_t i = 0; i < particles.size(); ++i)
			{
				ClothParticle & p = particles[i];
				if (p.invMass <= 0.0f)
					continue;
				for (size_t k = 0; k < colliders.size(); ++k)
				{
					const float r = colliders[k].radius;
					if (!isFiniteF(r) || r <= 0.0f || !isFiniteV(colliders[k].center))
						continue;
					const Vec3 d = sub(p.pos, colliders[k].center);
					const float distSq = lengthSq(d);
					if (isFiniteF(distSq) && distSq < r * r && distSq > kEps)
					{
						const float dist = std::sqrt(distSq);
						if (isFiniteF(dist) && dist > kEps)
							p.pos = add(colliders[k].center, mul(d, r / dist));
					}
				}
			}
		}

		// 4. Update velocities from corrected positions
		const float invDt = 1.0f / subDt;
		for (size_t i = 0; i < particles.size(); ++i)
		{
			ClothParticle & p = particles[i];
			if (p.invMass > 0.0f)
			{
				const Vec3 nextVel = mul(sub(p.pos, p.prevPos), invDt);
				p.velocity = isFiniteV(nextVel) ? nextVel : Vec3(0.0f, 0.0f, 0.0f);
			}
		}
	}
}

// ----------------------------------------------------------------------
// 6. Dynamic TAG_BLTS Morph Target Blending Helper
// ----------------------------------------------------------------------

MorphBlendStats applyTagBltsMorphs(
	const Vec3 *                         basePositions,
	const Vec3 *                         baseNormals,
	uint32_t                             vertexCount,
	const std::vector<BlendTargetDesc> & targets,
	const std::vector<float> &           weights,
	bool                                 clampWeightsZeroOne,
	Vec3 *                               outPositions,
	Vec3 *                               outNormals)
{
	MorphBlendStats stats;
	stats.targetsApplied            = 0;
	stats.positionDeltasAccumulated = 0;
	stats.normalDeltasAccumulated   = 0;
	stats.minDirtyVertex            = vertexCount;
	stats.maxDirtyVertex            = 0;

	if (!basePositions || !outPositions || vertexCount == 0)
		return stats;

	std::memcpy(outPositions, basePositions, sizeof(Vec3) * vertexCount);
	const bool doNormals = (baseNormals != NULL && outNormals != NULL);
	if (doNormals)
		std::memcpy(outNormals, baseNormals, sizeof(Vec3) * vertexCount);

	const size_t count = (std::min)(targets.size(), weights.size());
	for (size_t t = 0; t < count; ++t)
	{
		float w = weights[t];
		if (clampWeightsZeroOne)
			w = clampf(w, 0.0f, 1.0f);
		if (std::fabs(w) <= 1.0e-5f)
			continue;

		++stats.targetsApplied;
		const BlendTargetDesc & bt = targets[t];

		for (size_t i = 0; i < bt.positionDeltas.size(); ++i)
		{
			const uint32_t idx = bt.positionDeltas[i].vertexIndex;
			if (idx >= vertexCount)
				continue;
			outPositions[idx] = add(outPositions[idx], mul(bt.positionDeltas[i].delta, w));
			++stats.positionDeltasAccumulated;
			if (idx < stats.minDirtyVertex) stats.minDirtyVertex = idx;
			if (idx > stats.maxDirtyVertex) stats.maxDirtyVertex = idx;
		}

		if (doNormals)
		{
			for (size_t i = 0; i < bt.normalDeltas.size(); ++i)
			{
				const uint32_t idx = bt.normalDeltas[i].vertexIndex;
				if (idx >= vertexCount)
					continue;
				outNormals[idx] = add(outNormals[idx], mul(bt.normalDeltas[i].delta, w));
				++stats.normalDeltasAccumulated;
				if (idx < stats.minDirtyVertex) stats.minDirtyVertex = idx;
				if (idx > stats.maxDirtyVertex) stats.maxDirtyVertex = idx;
			}
		}
	}

	if (doNormals && stats.normalDeltasAccumulated > 0)
	{
		for (uint32_t i = stats.minDirtyVertex; i <= stats.maxDirtyVertex && i < vertexCount; ++i)
			outNormals[i] = normalize(outNormals[i], baseNormals[i]);
	}

	return stats;
}

} // namespace anim
} // namespace nextgen
} // namespace swg
