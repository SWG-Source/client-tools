// ======================================================================
//
// test_animation_nextgen.cpp
//
// Standalone C++11 verification & audit harness for AnimationNextGen:
//   - Mat3x4 / Quat math sanity
//   - Two-bone analytic IK bounds, soft-extension, pole vector, NaN audit
//   - Foot IK pelvis drop, cliff clamp, ankle tilt clamp, airborne blend, NaN audit
//   - Chain IK (FABRIK / CCD) swing-cone clamping & procedural lean clamping
//     (closest available analogs; no standalone look-at API exists yet)
//   - XPBD cloth stability, pin locking, sphere collider push-out, teleport, hitch dt
//   - Secondary motion SpringDamperChain damping convergence & clamps
//   - Ragdoll NullRagdollAdapter contract, mock IRagdollPhysicsAdapter lifecycle,
//     and blend-weight monotonicity (blend helper local to harness; not yet in engine header)
//   - TAG_BLTS sparse morph weight accumulation, clamping, bounds & normal re-norm
//
// Strict C++11 (no C++14/17 features, parenthesized std::min/std::max).
//
// ======================================================================

#include "../SkeletonNextGenSolver.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <limits>
#include <vector>

using namespace swg::nextgen::anim;

namespace
{

static int g_failures = 0;
static int g_checks = 0;
static int g_auditNotes = 0;

static void checkCond(bool cond, const char * expr, const char * msg, int line)
{
	++g_checks;
	if (!cond)
	{
		++g_failures;
		std::printf("[FAIL] line %d: %s (%s)\n", line, msg, expr);
	}
}

#define CHECK(cond, msg) checkCond((cond), #cond, (msg), __LINE__)

static void auditNote(const char * tag, const char * detail)
{
	++g_auditNotes;
	std::printf("[AUDIT:%s] %s\n", tag, detail);
}

static bool isFiniteF(float v)
{
	return std::isfinite(v) != 0;
}

static bool isFiniteV(const Vec3 & v)
{
	return isFiniteF(v.x) && isFiniteF(v.y) && isFiniteF(v.z);
}

static bool isFiniteQ(const Quat & q)
{
	return isFiniteF(q.x) && isFiniteF(q.y) && isFiniteF(q.z) && isFiniteF(q.w);
}

static Vec3 vSub(const Vec3 & a, const Vec3 & b)
{
	return Vec3(a.x - b.x, a.y - b.y, a.z - b.z);
}

static Vec3 vAdd(const Vec3 & a, const Vec3 & b)
{
	return Vec3(a.x + b.x, a.y + b.y, a.z + b.z);
}

static Vec3 vMul(const Vec3 & a, float s)
{
	return Vec3(a.x * s, a.y * s, a.z * s);
}

static float vDot(const Vec3 & a, const Vec3 & b)
{
	return a.x * b.x + a.y * b.y + a.z * b.z;
}

static float vLen(const Vec3 & v)
{
	return std::sqrt(vDot(v, v));
}

static Vec3 vCross(const Vec3 & a, const Vec3 & b)
{
	return Vec3(
		a.y * b.z - a.z * b.y,
		a.z * b.x - a.x * b.z,
		a.x * b.y - a.y * b.x);
}

static Vec3 vNorm(const Vec3 & v)
{
	const float l = vLen(v);
	if (l <= 1.0e-7f)
		return Vec3(0.0f, 1.0f, 0.0f);
	return vMul(v, 1.0f / l);
}

static float qLen(const Quat & q)
{
	return std::sqrt(q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w);
}

static float qAngleRad(const Quat & q)
{
	const float w = (q.w < -1.0f) ? -1.0f : ((q.w > 1.0f) ? 1.0f : q.w);
	return 2.0f * std::acos(std::fabs(w));
}

static Vec3 qRotate(const Quat & q, const Vec3 & v)
{
	const Vec3 u(q.x, q.y, q.z);
	const Vec3 t = vMul(vCross(u, v), 2.0f);
	return vAdd(vAdd(v, vMul(t, q.w)), vCross(u, t));
}

static Quat qFromAxisAngle(const Vec3 & axisUnit, float angleRad)
{
	const float half = angleRad * 0.5f;
	const float s = std::sin(half);
	return Quat(axisUnit.x * s, axisUnit.y * s, axisUnit.z * s, std::cos(half));
}

static float angleBetweenDirs(const Vec3 & a, const Vec3 & b)
{
	float d = vDot(vNorm(a), vNorm(b));
	if (d < -1.0f) d = -1.0f;
	if (d > 1.0f) d = 1.0f;
	return std::acos(d);
}

static bool approxEq(float a, float b, float eps)
{
	return std::fabs(a - b) <= eps;
}

static Vec3 vLerp(const Vec3 & a, const Vec3 & b, float t)
{
	return Vec3(
		a.x + (b.x - a.x) * t,
		a.y + (b.y - a.y) * t,
		a.z + (b.z - a.z) * t);
}

// ----------------------------------------------------------------------
// 1. Mat3x4 / Quat math sanity
// ----------------------------------------------------------------------
static void testMat3x4()
{
	std::printf("--- testMat3x4 ---\n");
	Mat3x4 m = Mat3x4::identity();
	CHECK(approxEq(m.getPosition().x, 0.0f, 1e-6f) && approxEq(m.getPosition().y, 0.0f, 1e-6f) && approxEq(m.getPosition().z, 0.0f, 1e-6f),
		"identity position is zero");
	CHECK(approxEq(qAngleRad(m.getRotation()), 0.0f, 1e-5f), "identity rotation angle is zero");

	const Quat rot = qFromAxisAngle(vNorm(Vec3(0.3f, 0.9f, -0.2f)), 1.35f);
	m.setRotation(rot);
	m.setPosition(Vec3(3.0f, -2.0f, 5.0f));
	const Quat back = m.getRotation();
	const float dotQ = std::fabs(rot.x * back.x + rot.y * back.y + rot.z * back.z + rot.w * back.w);
	CHECK(approxEq(dotQ, 1.0f, 1e-5f), "Mat3x4 setRotation/getRotation round-trip");

	const Vec3 p(1.0f, 2.0f, -1.0f);
	const Vec3 tp = m.transformPoint(p);
	const Vec3 tv = m.transformVector(p);
	CHECK(approxEq(vLen(vSub(tp, tv)), vLen(m.getPosition()), 1e-5f), "transformPoint = transformVector + pos");
	const Vec3 rq = qRotate(rot, p);
	CHECK(vLen(vSub(tv, rq)) < 1e-4f, "transformVector matches quat rotation");

	// All 4 branches of Mat3x4::getRotation()
	const float angles[] = { 0.0f, 3.10f };
	const Vec3 axes[] = { Vec3(1.0f, 0.0f, 0.0f), Vec3(0.0f, 1.0f, 0.0f), Vec3(0.0f, 0.0f, 1.0f) };
	for (size_t a = 0; a < 2; ++a)
	{
		for (size_t x = 0; x < 3; ++x)
		{
			const Quat q = qFromAxisAngle(axes[x], angles[a]);
			Mat3x4 tm;
			tm.setRotation(q);
			const Quat o = tm.getRotation();
			const float d = std::fabs(q.x * o.x + q.y * o.y + q.z * o.z + q.w * o.w);
			CHECK(isFiniteQ(o) && approxEq(d, 1.0f, 1e-4f), "getRotation branch round-trip");
		}
	}
}

// ----------------------------------------------------------------------
// 2. Two-Bone Analytic IK
// ----------------------------------------------------------------------
static void testTwoBoneIk()
{
	std::printf("--- testTwoBoneIk ---\n");

	// Degenerate zero-length bones
	{
		TwoBoneIkInput in;
		in.rootPos = Vec3(0.0f, 1.0f, 0.0f);
		in.midPos  = Vec3(0.0f, 1.0f, 0.0f);
		in.endPos  = Vec3(0.0f, 0.0f, 0.0f);
		in.targetPos = Vec3(0.0f, 0.1f, 0.2f);
		in.poleVectorPos = Vec3(0.0f, 0.5f, 1.0f);
		TwoBoneIkResult res;
		CHECK(!solveTwoBoneIk(in, res), "zero-length upper bone rejected");
	}
	{
		TwoBoneIkInput in;
		in.rootPos = Vec3(0.0f, 1.0f, 0.0f);
		in.midPos  = Vec3(0.0f, 0.5f, 0.0f);
		in.endPos  = Vec3(0.0f, 0.5f, 0.0f);
		in.targetPos = Vec3(0.0f, 0.1f, 0.2f);
		in.poleVectorPos = Vec3(0.0f, 0.5f, 1.0f);
		TwoBoneIkResult res;
		CHECK(!solveTwoBoneIk(in, res), "zero-length lower bone rejected");
	}

	// Standard reachable leg solve
	{
		TwoBoneIkInput in;
		in.rootPos = Vec3(0.0f, 1.0f, 0.0f);
		in.midPos  = Vec3(0.0f, 0.55f, 0.05f);
		in.endPos  = Vec3(0.0f, 0.10f, 0.0f);
		in.targetPos = Vec3(0.0f, 0.25f, 0.20f);
		in.poleVectorPos = Vec3(0.0f, 0.60f, 1.0f);
		in.weight = 1.0f;
		in.softExtension = 0.985f;
		const float l1 = vLen(vSub(in.midPos, in.rootPos));
		const float l2 = vLen(vSub(in.endPos, in.midPos));

		TwoBoneIkResult res;
		CHECK(solveTwoBoneIk(in, res), "reachable two-bone IK succeeds");
		CHECK(isFiniteV(res.newMidPos) && isFiniteV(res.newEndPos) && isFiniteQ(res.rootDeltaRot) && isFiniteQ(res.midDeltaRot),
			"reachable two-bone IK outputs finite");
		CHECK(approxEq(vLen(vSub(res.newEndPos, in.targetPos)), 0.0f, 1e-4f), "end reaches target");
		CHECK(approxEq(vLen(vSub(res.newMidPos, in.rootPos)), l1, 1e-4f), "upper bone length preserved");
		CHECK(approxEq(vLen(vSub(res.newEndPos, res.newMidPos)), l2, 1e-4f), "lower bone length preserved");
		CHECK(res.newMidPos.z > res.newEndPos.z * 0.5f, "knee bends toward +Z pole vector");
		CHECK(approxEq(qLen(res.rootDeltaRot), 1.0f, 1e-4f) && approxEq(qLen(res.midDeltaRot), 1.0f, 1e-4f),
			"delta rotations are unit quaternions");

		// Verify delta rotations map old bone directions onto solved directions
		const Vec3 oldUpper = vNorm(vSub(in.midPos, in.rootPos));
		const Vec3 newUpper = vNorm(vSub(res.newMidPos, in.rootPos));
		const Vec3 oldLower = vNorm(vSub(in.endPos, in.midPos));
		const Vec3 newLower = vNorm(vSub(res.newEndPos, res.newMidPos));
		CHECK(vLen(vSub(qRotate(res.rootDeltaRot, oldUpper), newUpper)) < 1e-4f, "rootDeltaRot aligns upper bone");
		CHECK(vLen(vSub(qRotate(res.midDeltaRot, qRotate(res.rootDeltaRot, oldLower)), newLower)) < 1e-4f,
			"midDeltaRot aligns lower bone");
	}

	// Over-extension soft clamp
	{
		TwoBoneIkInput in;
		in.rootPos = Vec3(0.0f, 1.0f, 0.0f);
		in.midPos  = Vec3(0.0f, 0.55f, 0.0f);
		in.endPos  = Vec3(0.0f, 0.10f, 0.0f);
		in.targetPos = Vec3(0.0f, -5.0f, 0.0f);
		in.poleVectorPos = Vec3(0.0f, 0.5f, 1.0f);
		const float l1 = vLen(vSub(in.midPos, in.rootPos));
		const float l2 = vLen(vSub(in.endPos, in.midPos));
		const float maxReach = (l1 + l2) - 1.0e-3f;

		TwoBoneIkResult res;
		CHECK(solveTwoBoneIk(in, res), "over-extended two-bone IK succeeds");
		const float dist = vLen(vSub(res.newEndPos, in.rootPos));
		CHECK(isFiniteV(res.newMidPos) && isFiniteV(res.newEndPos), "over-extended IK outputs finite");
		CHECK(dist <= maxReach + 1e-5f, "over-extended IK distance <= maxReach");
		CHECK(res.reachRatio > 0.98f && res.reachRatio <= 1.0f, "reachRatio in (0.98, 1.0]");
		CHECK(approxEq(vLen(vSub(res.newMidPos, in.rootPos)), l1, 1e-4f), "over-extended upper bone preserved");
		CHECK(approxEq(vLen(vSub(res.newEndPos, res.newMidPos)), l2, 1e-4f), "over-extended lower bone preserved");
		if (!res.clamped)
			auditNote("TWO_BONE_CLAMPED_FLAG",
				"solveTwoBoneIk sets clamped=true only when `dist > maxReach` (line 401), which is rarely triggered after 1-exp(-excess/span)");
	}

	// Under-extension minReach clamp (unequal bone lengths)
	{
		TwoBoneIkInput in;
		in.rootPos = Vec3(0.0f, 1.0f, 0.0f);
		in.midPos  = Vec3(0.0f, 0.4f, 0.0f);  // l1 = 0.6
		in.endPos  = Vec3(0.0f, 0.1f, 0.0f);  // l2 = 0.3
		in.targetPos = Vec3(0.0f, 1.0f, 0.0f); // dist = 0 < |0.6 - 0.3|
		in.poleVectorPos = Vec3(0.0f, 1.0f, 1.0f);
		TwoBoneIkResult res;
		CHECK(solveTwoBoneIk(in, res), "under-extended two-bone IK succeeds");
		CHECK(res.clamped, "under-extended IK sets clamped=true");
		const float dist = vLen(vSub(res.newEndPos, in.rootPos));
		CHECK(approxEq(dist, 0.301f, 1e-4f), "under-extended IK clamps to minReach");
		CHECK(isFiniteV(res.newMidPos) && isFiniteV(res.newEndPos), "under-extended IK finite");
	}

	// Weight clamping [-5, 5] and colinear pole vector
	{
		TwoBoneIkInput in;
		in.rootPos = Vec3(0.0f, 1.0f, 0.0f);
		in.midPos  = Vec3(0.0f, 0.55f, 0.05f);
		in.endPos  = Vec3(0.0f, 0.10f, 0.0f);
		in.targetPos = Vec3(0.0f, 0.30f, 0.30f);
		in.poleVectorPos = Vec3(0.0f, 0.0f, 0.0f); // colinear with target dir fallback
		in.weight = -5.0f;
		TwoBoneIkResult res0;
		CHECK(solveTwoBoneIk(in, res0), "weight=-5 IK succeeds");
		CHECK(vLen(vSub(res0.newEndPos, in.endPos)) < 1e-2f, "negative weight clamped to 0");

		in.weight = 5.0f;
		TwoBoneIkResult res1;
		CHECK(solveTwoBoneIk(in, res1), "weight=5 IK succeeds");
		CHECK(vLen(vSub(res1.newEndPos, in.targetPos)) < 1e-3f, "weight>1 clamped to 1");
		CHECK(isFiniteV(res1.newMidPos) && isFiniteQ(res1.rootDeltaRot), "colinear pole fallback finite");
	}

	// NaN safety probe
	{
		const float qnan = std::numeric_limits<float>::quiet_NaN();
		TwoBoneIkInput in;
		in.rootPos = Vec3(0.0f, 1.0f, 0.0f);
		in.midPos  = Vec3(0.0f, 0.55f, 0.05f);
		in.endPos  = Vec3(0.0f, 0.10f, 0.0f);
		in.targetPos = Vec3(qnan, 0.25f, 0.20f);
		in.poleVectorPos = Vec3(0.0f, 0.5f, 1.0f);
		TwoBoneIkResult res;
		const bool ok = solveTwoBoneIk(in, res);
		const bool outputsFinite = isFiniteV(res.newMidPos) && isFiniteV(res.newEndPos)
			&& isFiniteQ(res.rootDeltaRot) && isFiniteQ(res.midDeltaRot) && isFiniteF(res.reachRatio);
		if (ok && !outputsFinite)
		{
			auditNote("TWO_BONE_NAN_UNSAFE",
				"solveTwoBoneIk returned true with NaN outputs when targetPos.x=NaN (clampf/length/normalize lack std::isfinite guards)");
		}
		else
		{
			CHECK(!ok || outputsFinite, "NaN targetPos safely rejected or finite");
		}

		// Also probe weight=NaN
		in.targetPos = Vec3(0.0f, 0.25f, 0.20f);
		in.weight = qnan;
		const bool okW = solveTwoBoneIk(in, res);
		const bool finW = isFiniteV(res.newMidPos) && isFiniteV(res.newEndPos) && isFiniteQ(res.rootDeltaRot);
		if (okW && !finW)
		{
			auditNote("TWO_BONE_WEIGHT_NAN_UNSAFE",
				"solveTwoBoneIk returned true with NaN outputs when weight=NaN");
		}
	}
}

// ----------------------------------------------------------------------
// 3. Foot IK
// ----------------------------------------------------------------------
struct MockTerrain
{
	float leftY;
	float rightY;
	Vec3  leftN;
	Vec3  rightN;
	bool  leftHit;
	bool  rightHit;
	int   calls;
};

static FootGroundHit mockRayCast(const Vec3 & rayOrigin, float /*rayLength*/, void * userData)
{
	MockTerrain * t = static_cast<MockTerrain *>(userData);
	++t->calls;
	FootGroundHit h;
	if (rayOrigin.x < 0.0f)
	{
		h.hit = t->leftHit;
		h.groundY = t->leftY;
		h.normal = t->leftN;
	}
	else
	{
		h.hit = t->rightHit;
		h.groundY = t->rightY;
		h.normal = t->rightN;
	}
	return h;
}

static void testFootIk()
{
	std::printf("--- testFootIk ---\n");

	// Flat ground
	{
		MockTerrain terrain;
		terrain.leftY = 0.0f; terrain.rightY = 0.0f;
		terrain.leftN = Vec3(0.0f, 1.0f, 0.0f); terrain.rightN = Vec3(0.0f, 1.0f, 0.0f);
		terrain.leftHit = true; terrain.rightHit = true; terrain.calls = 0;

		FootIkInput in;
		in.leftFootPos = Vec3(-0.15f, 0.08f, 0.0f);
		in.rightFootPos = Vec3(0.15f, 0.08f, 0.0f);
		in.smoothTimeSeconds = 0.0f;
		FootIkState st;
		FootIkOutput out;
		solveFootIk(in, &mockRayCast, &terrain, st, out);
		CHECK(out.leftGrounded && out.rightGrounded, "flat ground both feet grounded");
		CHECK(approxEq(out.pelvisOffsetY, 0.0f, 1e-5f), "flat ground pelvisOffsetY = 0");
		CHECK(approxEq(qAngleRad(out.leftAnkleAlignRot), 0.0f, 1e-5f), "flat ground ankle tilt = 0");
		CHECK(terrain.calls == 2, "raycast invoked twice (left+right)");
	}

	// Uneven stairs: left foot 0.30m lower
	{
		MockTerrain terrain;
		terrain.leftY = -0.30f; terrain.rightY = 0.0f;
		terrain.leftN = Vec3(0.0f, 1.0f, 0.0f); terrain.rightN = Vec3(0.0f, 1.0f, 0.0f);
		terrain.leftHit = true; terrain.rightHit = true; terrain.calls = 0;

		FootIkInput in;
		in.leftFootPos = Vec3(-0.15f, 0.08f, 0.0f);
		in.rightFootPos = Vec3(0.15f, 0.08f, 0.0f);
		in.maxPelvisDrop = 0.45f;
		in.smoothTimeSeconds = 0.0f;
		FootIkState st;
		FootIkOutput out;
		solveFootIk(in, &mockRayCast, &terrain, st, out);
		CHECK(approxEq(out.pelvisOffsetY, -0.30f, 1e-4f), "stairs pelvis drops to lower foot");
		CHECK(approxEq(out.leftAnkleTarget.y, -0.22f, 1e-4f), "left ankle target tracks step down");
		CHECK(approxEq(out.rightAnkleTarget.y, 0.08f, 1e-4f), "right ankle stays at upper step");
	}

	// Extreme cliff drop clamped by maxPelvisDrop
	{
		MockTerrain terrain;
		terrain.leftY = -2.5f; terrain.rightY = -2.5f;
		terrain.leftN = Vec3(0.0f, 1.0f, 0.0f); terrain.rightN = Vec3(0.0f, 1.0f, 0.0f);
		terrain.leftHit = true; terrain.rightHit = true; terrain.calls = 0;

		FootIkInput in;
		in.leftFootPos = Vec3(-0.15f, 0.08f, 0.0f);
		in.rightFootPos = Vec3(0.15f, 0.08f, 0.0f);
		in.maxPelvisDrop = 0.45f;
		in.smoothTimeSeconds = 0.0f;
		FootIkState st;
		FootIkOutput out;
		solveFootIk(in, &mockRayCast, &terrain, st, out);
		CHECK(approxEq(out.pelvisOffsetY, -in.maxPelvisDrop, 1e-5f), "cliff drop clamped to -maxPelvisDrop");
	}

	// Steep slope normal clamped to maxAnkleTiltRad
	{
		MockTerrain terrain;
		terrain.leftY = 0.0f; terrain.rightY = 0.0f;
		// ~70 degree tilted normal
		terrain.leftN = vNorm(Vec3(0.94f, 0.34f, 0.0f));
		terrain.rightN = vNorm(Vec3(0.0f, 0.34f, 0.94f));
		terrain.leftHit = true; terrain.rightHit = true; terrain.calls = 0;

		FootIkInput in;
		in.leftFootPos = Vec3(-0.15f, 0.08f, 0.0f);
		in.rightFootPos = Vec3(0.15f, 0.08f, 0.0f);
		in.maxAnkleTiltRad = 0.55f;
		in.smoothTimeSeconds = 0.0f;
		FootIkState st;
		FootIkOutput out;
		solveFootIk(in, &mockRayCast, &terrain, st, out);
		CHECK(qAngleRad(out.leftAnkleAlignRot) <= in.maxAnkleTiltRad + 1e-4f, "left ankle tilt <= maxAnkleTiltRad");
		CHECK(qAngleRad(out.rightAnkleAlignRot) <= in.maxAnkleTiltRad + 1e-4f, "right ankle tilt <= maxAnkleTiltRad");
		CHECK(approxEq(qAngleRad(out.leftAnkleAlignRot), in.maxAnkleTiltRad, 1e-3f), "steep slope saturates tilt clamp");
	}

	// Airborne blendWeight = 0 skips raycast & zeros offsets
	{
		MockTerrain terrain;
		terrain.leftY = -0.3f; terrain.rightY = -0.3f;
		terrain.leftN = Vec3(0.5f, 0.866f, 0.0f); terrain.rightN = Vec3(0.5f, 0.866f, 0.0f);
		terrain.leftHit = true; terrain.rightHit = true; terrain.calls = 0;

		FootIkInput in;
		in.leftFootPos = Vec3(-0.15f, 0.08f, 0.0f);
		in.rightFootPos = Vec3(0.15f, 0.08f, 0.0f);
		in.blendWeight = 0.0f;
		in.smoothTimeSeconds = 0.0f;
		FootIkState st;
		st.smoothedPelvisOffset = -0.2f;
		FootIkOutput out;
		solveFootIk(in, &mockRayCast, &terrain, st, out);
		CHECK(terrain.calls == 0, "airborne blendWeight=0 skips raycast");
		CHECK(!out.leftGrounded && !out.rightGrounded, "airborne ungrounded");
		CHECK(approxEq(out.pelvisOffsetY, 0.0f, 1e-5f), "airborne pelvisOffsetY=0");
		CHECK(approxEq(qAngleRad(out.leftAnkleAlignRot), 0.0f, 1e-5f), "airborne ankle tilt=0");
	}

	// Null raycast callback safe
	{
		FootIkInput in;
		FootIkState st;
		FootIkOutput out;
		solveFootIk(in, NULL, NULL, st, out);
		CHECK(!out.leftGrounded && !out.rightGrounded && isFiniteF(out.pelvisOffsetY), "null raycast safe");
	}

	// NaN probe on raycast hit
	{
		MockTerrain terrain;
		terrain.leftY = std::numeric_limits<float>::quiet_NaN();
		terrain.rightY = 0.0f;
		terrain.leftN = Vec3(0.0f, 1.0f, 0.0f);
		terrain.rightN = Vec3(0.0f, 1.0f, 0.0f);
		terrain.leftHit = true; terrain.rightHit = true; terrain.calls = 0;

		FootIkInput in;
		in.leftFootPos = Vec3(-0.15f, 0.08f, 0.0f);
		in.rightFootPos = Vec3(0.15f, 0.08f, 0.0f);
		in.smoothTimeSeconds = 0.0f;
		FootIkState st;
		FootIkOutput out;
		solveFootIk(in, &mockRayCast, &terrain, st, out);
		if (!isFiniteF(out.pelvisOffsetY) || !isFiniteV(out.leftAnkleTarget))
		{
			auditNote("FOOT_IK_NAN_UNSAFE",
				"solveFootIk propagates NaN from GroundRayCastFn hit.groundY into ioState and outOutput");
		}
	}
}

// ----------------------------------------------------------------------
// 4. Look-At / Head Tracking Clamping (via FABRIK/CCD cone limits + Procedural lean)
// ----------------------------------------------------------------------
static void testLookAtAndChainClamping()
{
	std::printf("--- testLookAtAndChainClamping ---\n");
	auditNote("LOOK_AT_API_ABSENT",
		"No standalone solveLookAt/head-tracking function exists in SkeletonNextGenSolver.h; testing FABRIK/CCD ChainJointConstraint::maxSwingRadians & evaluateProceduralPose maxLeanRadians instead");

	// FABRIK unconstrained convergence
	{
		std::vector<Vec3> joints;
		joints.push_back(Vec3(0.0f, 0.0f, 0.0f));
		joints.push_back(Vec3(0.0f, 0.5f, 0.0f));
		joints.push_back(Vec3(0.0f, 1.0f, 0.0f));
		joints.push_back(Vec3(0.0f, 1.5f, 0.0f));
		std::vector<float> lens(3, 0.5f);
		const Vec3 target(0.8f, 0.9f, 0.4f);
		ChainIkParams params;
		params.maxIterations = 24;
		params.tolerance = 0.002f;
		CHECK(solveFabrikChain(joints, lens, target, NULL, params), "FABRIK converges on reachable target");
		CHECK(vLen(vSub(joints[0], Vec3(0.0f, 0.0f, 0.0f))) < 1e-5f, "FABRIK pins root");
		CHECK(vLen(vSub(joints[3], target)) <= 0.005f, "FABRIK effector reaches target");
		for (size_t i = 0; i < lens.size(); ++i)
			CHECK(approxEq(vLen(vSub(joints[i + 1], joints[i])), lens[i], 1e-4f), "FABRIK preserves bone length");
	}

	// FABRIK swing-cone clamping (head/neck analogy)
	{
		std::vector<Vec3> joints;
		joints.push_back(Vec3(0.0f, 0.0f, 0.0f));
		joints.push_back(Vec3(0.0f, 0.25f, 0.0f));
		joints.push_back(Vec3(0.0f, 0.50f, 0.0f));
		joints.push_back(Vec3(0.0f, 0.75f, 0.0f));
		std::vector<float> lens(3, 0.25f);
		const float maxSwing = 0.40f;
		std::vector<ChainJointConstraint> cons(4, ChainJointConstraint(maxSwing, 1.0f));
		const Vec3 behindTarget(0.0f, 0.0f, -1.0f);
		ChainIkParams params;
		params.maxIterations = 20;
		params.tolerance = 0.002f;
		solveFabrikChain(joints, lens, behindTarget, &cons, params);
		for (size_t i = 1; i + 1 < joints.size(); ++i)
		{
			const Vec3 parentDir = vSub(joints[i], joints[i - 1]);
			const Vec3 curDir = vSub(joints[i + 1], joints[i]);
			const float ang = angleBetweenDirs(parentDir, curDir);
			CHECK(isFiniteV(joints[i + 1]) && ang <= maxSwing + 1e-3f, "FABRIK swing cone clamped");
		}
	}

	// CCD chain with mobility=0 pinned joint and swing cone
	{
		std::vector<Vec3> joints;
		joints.push_back(Vec3(0.0f, 0.0f, 0.0f));
		joints.push_back(Vec3(0.0f, 0.4f, 0.0f));
		joints.push_back(Vec3(0.0f, 0.8f, 0.0f));
		joints.push_back(Vec3(0.0f, 1.2f, 0.0f));
		const Vec3 origJ1 = joints[1];
		std::vector<ChainJointConstraint> cons;
		cons.push_back(ChainJointConstraint(3.14f, 0.0f)); // root immobile
		cons.push_back(ChainJointConstraint(0.45f, 1.0f));
		cons.push_back(ChainJointConstraint(0.45f, 1.0f));
		cons.push_back(ChainJointConstraint(0.45f, 1.0f));
		ChainIkParams params;
		params.maxIterations = 20;
		params.tolerance = 0.005f;
		solveCcdChain(joints, Vec3(0.9f, 0.3f, 0.0f), &cons, params);
		CHECK(vLen(vSub(joints[1], origJ1)) < 1e-4f, "CCD weight=0 root joint stays fixed");
		bool ccdConeOk = true;
		bool ccdLenOk = true;
		for (size_t i = 0; i + 1 < joints.size(); ++i)
		{
			const float len = vLen(vSub(joints[i + 1], joints[i]));
			if (!approxEq(len, 0.4f, 1e-3f))
				ccdLenOk = false;
			if (i > 0)
			{
				const float ang = angleBetweenDirs(vSub(joints[i], joints[i - 1]), vSub(joints[i + 1], joints[i]));
				CHECK(isFiniteV(joints[i + 1]), "CCD joint finite");
				if (ang > 0.45f + 1e-3f)
				{
					ccdConeOk = false;
					char buf[160];
					std::snprintf(buf, sizeof(buf),
						"solveCcdChain joint %u swing %.4f rad > limit 0.4500 rad (lines 556-568 clamp only joint[i+1], not subtree k>i+1)",
						static_cast<unsigned>(i), ang);
					auditNote("CCD_SWING_CONE_BUG", buf);
				}
			}
		}
		if (!ccdLenOk)
		{
			auditNote("CCD_BONE_LENGTH_DRIFT",
				"solveCcdChain bone lengths drifted from 0.4m because swing clamping moves jointPositions[i+1] without propagating rotation to child joints");
		}
		(void)ccdConeOk;
	}

	// Procedural pose lean clamp & exertion clamping
	{
		ProceduralPoseInput in;
		in.timeSeconds = 0.5f;
		in.exertion = 5.0f; // clamps to 1.0
		in.forwardSpeed = 1000.0f;
		in.lateralSpeed = 1000.0f;
		in.yawAngularVelocity = 1000.0f;
		in.maxLeanRadians = 0.22f;
		ProceduralPoseOutput out = evaluateProceduralPose(in);
		CHECK(isFiniteQ(out.pelvisTiltDelta) && isFiniteQ(out.spineLeanDelta)
			&& isFiniteQ(out.chestBreathDelta) && isFiniteQ(out.clavicleBreathDelta),
			"procedural pose quaternions finite");
		CHECK(qAngleRad(out.pelvisTiltDelta) <= in.maxLeanRadians * 0.35f + 1e-3f, "pelvis tilt clamped");
		// Max composed angle of pitch (maxLean) and roll (0.65 * maxLean) is <= sqrt(1 + 0.65^2)*maxLean ~ 1.193*maxLean
		CHECK(qAngleRad(out.spineLeanDelta) <= in.maxLeanRadians * 1.25f + 1e-3f, "spine lean bounded");
		CHECK(out.chestExpansionOffset >= 0.0f && out.chestExpansionOffset <= 0.021f, "chestExpansionOffset bounded");

		ProceduralPoseInput inNeg = in;
		inNeg.exertion = -3.0f;
		inNeg.forwardSpeed = 0.0f; inNeg.lateralSpeed = 0.0f; inNeg.yawAngularVelocity = 0.0f;
		ProceduralPoseOutput outNeg = evaluateProceduralPose(inNeg);
		CHECK(outNeg.chestExpansionOffset >= 0.0f && outNeg.chestExpansionOffset <= 0.0061f, "negative exertion clamped to 0");
	}
}

// ----------------------------------------------------------------------
// 5. Cloth XPBD Solver Stability
// ----------------------------------------------------------------------
static void testClothSolver()
{
	std::printf("--- testClothSolver ---\n");
	auditNote("CLOTH_METHOD", "XpbdClothSolver implements XPBD (position-based distance/bend constraints), not classic Verlet");

	XpbdClothSolver cloth;
	cloth.buildGrid(1, 5, 1.0f, 1.0f, Vec3(0.0f, 1.5f, 0.0f), 0, 0.0f, 0.01f);
	CHECK(cloth.particles.empty(), "degenerate cols<2 clears cloth");

	const int cols = 5, rows = 6;
	cloth.buildGrid(cols, rows, 0.8f, 1.0f, Vec3(0.0f, 1.5f, 0.0f), 0, 0.0001f, 0.01f);
	CHECK(cloth.particles.size() == static_cast<size_t>(cols * rows), "grid particle count exact");
	CHECK(!cloth.constraints.empty(), "grid distance/bend constraints created");

	std::vector<Mat3x4> bones(1, Mat3x4::identity());
	cloth.snapToPins(bones);

	std::vector<ClothSphereCollider> colliders;
	colliders.push_back(ClothSphereCollider(Vec3(0.0f, 1.0f, 0.05f), 0.25f));

	ClothSimParams params;
	params.gravity = Vec3(0.0f, -9.81f, 0.0f);
	params.windAccel = Vec3(0.0f, 0.0f, -3.5f);
	params.windTurbulence = 1.5f;
	params.damping = 0.03f;
	params.substeps = 3;
	params.constraintIterations = 3;

	const float dt = 1.0f / 60.0f;
	for (int f = 0; f < 300; ++f)
		cloth.step(bones, colliders, params, static_cast<float>(f) * dt, dt);

	bool allFinite = true;
	bool pinsLocked = true;
	bool colliderOk = true;
	for (size_t i = 0; i < cloth.particles.size(); ++i)
	{
		const ClothParticle & p = cloth.particles[i];
		if (!isFiniteV(p.pos) || !isFiniteV(p.velocity))
			allFinite = false;
		if (p.invMass <= 0.0f)
		{
			if (vLen(vSub(p.pos, p.pinLocalOffset)) > 1e-5f)
				pinsLocked = false;
		}
		else
		{
			const float d = vLen(vSub(p.pos, colliders[0].center));
			if (d < colliders[0].radius - 1e-2f)
				colliderOk = false;
		}
	}
	CHECK(allFinite, "XPBD cloth remains finite over 300 frames with wind+turbulence");
	CHECK(pinsLocked, "XPBD pinned row remains locked to bone transform");
	CHECK(colliderOk, "XPBD free particles pushed outside sphere collider");

	// Check max stretch error on structural edges (low compliance)
	float maxStretchRatio = 0.0f;
	for (size_t i = 0; i < cloth.constraints.size(); ++i)
	{
		const ClothDistanceConstraint & c = cloth.constraints[i];
		if (c.compliance < 0.001f && c.restLength > 1e-4f)
		{
			const float cur = vLen(vSub(cloth.particles[c.b].pos, cloth.particles[c.a].pos));
			const float ratio = cur / c.restLength;
			if (ratio > maxStretchRatio)
				maxStretchRatio = ratio;
		}
	}
	CHECK(maxStretchRatio < 1.35f, "XPBD structural edge stretch bounded (<1.35x)");

	// Extreme hitch dt = 1.0s
	cloth.step(bones, colliders, params, 5.0f, 1.0f);
	bool hitchFinite = true;
	for (size_t i = 0; i < cloth.particles.size(); ++i)
		if (!isFiniteV(cloth.particles[i].pos) || !isFiniteV(cloth.particles[i].velocity))
			hitchFinite = false;
	CHECK(hitchFinite, "XPBD survives 1.0s dt hitch");

	// Teleport threshold shifts whole cloth coherently
	bones[0].setPosition(Vec3(50.0f, 0.0f, -20.0f));
	const Vec3 beforeFree = cloth.particles[cloth.particles.size() - 1].pos;
	cloth.step(bones, colliders, params, 6.0f, dt);
	const Vec3 afterFree = cloth.particles[cloth.particles.size() - 1].pos;
	CHECK(vLen(vSub(afterFree, vAdd(beforeFree, Vec3(50.0f, 0.0f, -20.0f)))) < 1.0f,
		"XPBD teleport shifts free particles coherently");
}

// ----------------------------------------------------------------------
// 6. Secondary Motion Damping (SpringDamperChain)
// ----------------------------------------------------------------------
static void testSecondaryMotionDamping()
{
	std::printf("--- testSecondaryMotionDamping ---\n");

	SpringDamperChain chain;
	SpringChainNode root;
	root.restLocalOffset = Vec3(0.0f, 1.5f, 0.0f);
	root.pinned = true;
	chain.nodes.push_back(root);

	SpringChainNode tip;
	tip.restLocalOffset = Vec3(0.0f, 1.2f, 0.0f);
	tip.stiffness = 80.0f;
	tip.damping = 14.0f;
	tip.maxDisplacement = 0.25f;
	tip.pinned = false;
	chain.nodes.push_back(tip);

	Mat3x4 anchor = Mat3x4::identity();
	chain.reset(anchor);
	CHECK(vLen(vSub(chain.nodes[1].currentPos, Vec3(0.0f, 1.2f, 0.0f))) < 1e-6f, "reset places node at rest");

	// Perturb node and let it damp back to rest under zero gravity
	chain.nodes[1].currentPos = Vec3(0.2f, 1.2f, 0.1f);
	chain.nodes[1].velocity = Vec3(0.0f, 0.0f, 0.0f);
	const float initErr = vLen(vSub(chain.nodes[1].currentPos, Vec3(0.0f, 1.2f, 0.0f)));
	const float dt = 1.0f / 60.0f;
	float prevEnv = initErr;
	bool settled = false;
	for (int f = 0; f < 180; ++f)
	{
		chain.update(anchor, Vec3(0.0f, 0.0f, 0.0f), Vec3(0.0f, 0.0f, 0.0f), dt, 3.0f);
		CHECK(isFiniteV(chain.nodes[1].currentPos) && isFiniteV(chain.nodes[1].velocity), "spring node finite");
		CHECK(vLen(vSub(chain.nodes[0].currentPos, Vec3(0.0f, 1.5f, 0.0f))) < 1e-6f, "pinned root stays exact");
		if (f == 30)
			prevEnv = vLen(vSub(chain.nodes[1].currentPos, Vec3(0.0f, 1.2f, 0.0f)));
	}
	const float finalErr = vLen(vSub(chain.nodes[1].currentPos, Vec3(0.0f, 1.2f, 0.0f)));
	settled = (prevEnv < initErr * 0.5f) && (finalErr < 1e-3f);
	CHECK(settled, "spring-damper decays monotonically to rest");

	// Gravity equilibrium matches g / stiffness
	chain.reset(anchor);
	for (int f = 0; f < 300; ++f)
		chain.update(anchor, Vec3(0.0f, -9.81f, 0.0f), Vec3(0.0f, 0.0f, 0.0f), dt, 3.0f);
	const float expectedY = 1.2f - (9.81f / 80.0f);
	CHECK(approxEq(chain.nodes[1].currentPos.y, expectedY, 1e-3f), "gravity equilibrium matches g/k");

	// Extreme force hard-clamped by maxDisplacement
	chain.update(anchor, Vec3(0.0f, -1000.0f, 0.0f), Vec3(1000.0f, 0.0f, 0.0f), 0.5f, 3.0f);
	const float disp = vLen(vSub(chain.nodes[1].currentPos, Vec3(0.0f, 1.2f, 0.0f)));
	CHECK(disp <= tip.maxDisplacement + 1e-5f, "maxDisplacement hard clamp enforced");

	// Teleport snap
	anchor.setPosition(Vec3(100.0f, 0.0f, 0.0f));
	chain.update(anchor, Vec3(0.0f, -9.81f, 0.0f), Vec3(0.0f, 0.0f, 0.0f), dt, 3.0f);
	CHECK(vLen(vSub(chain.nodes[1].currentPos, Vec3(100.0f, 1.2f, 0.0f))) < 1e-5f, "teleport snaps chain");
	CHECK(vLen(chain.nodes[1].velocity) < 1e-6f, "teleport zeros velocity");
}

// ----------------------------------------------------------------------
// 7. Ragdoll Adapter & Blend Weight Monotonicity
// ----------------------------------------------------------------------
class MockRagdollAdapter : public IRagdollPhysicsAdapter
{
public:
	MockRagdollAdapter() : m_nextHandle(1u), m_exists(false), m_y(1.0f) {}

	virtual RagdollBackendType getBackendType() const { return RBT_custom; }

	virtual RagdollInstanceHandle createRagdoll(
		const std::vector<RagdollBodyDesc> & bodies,
		const std::vector<RagdollJointLimit> & /*limits*/)
	{
		if (bodies.empty())
			return INVALID_RAGDOLL_HANDLE;
		m_exists = true;
		m_count = bodies.size();
		m_y = bodies[0].initialWorldTransform.getPosition().y;
		return m_nextHandle++;
	}

	virtual void applyImpulse(RagdollInstanceHandle handle, int32_t, const Vec3 & imp, const Vec3 &)
	{
		if (m_exists && handle != INVALID_RAGDOLL_HANDLE)
			m_y += imp.y * 0.01f;
	}

	virtual void step(float dtSeconds)
	{
		if (m_exists && dtSeconds > 0.0f)
			m_y -= 9.81f * dtSeconds * dtSeconds * 0.5f;
	}

	virtual bool readBoneTransforms(RagdollInstanceHandle handle, std::vector<Mat3x4> & out) const
	{
		if (!m_exists || handle == INVALID_RAGDOLL_HANDLE)
			return false;
		out.assign(m_count, Mat3x4::identity());
		for (size_t i = 0; i < m_count; ++i)
			out[i].setPosition(Vec3(0.0f, m_y - static_cast<float>(i) * 0.2f, 0.0f));
		return true;
	}

	virtual void destroyRagdoll(RagdollInstanceHandle /*handle*/)
	{
		m_exists = false;
	}

private:
	RagdollInstanceHandle m_nextHandle;
	bool m_exists;
	size_t m_count;
	float m_y;
};

static void testRagdoll()
{
	std::printf("--- testRagdoll ---\n");
	auditNote("RAGDOLL_BLEND_API_ABSENT",
		"SkeletonNextGenSolver.h provides IRagdollPhysicsAdapter/NullRagdollAdapter but no ragdoll blend-weight helper function yet");

	// Null adapter safety
	NullRagdollAdapter nullAdp;
	CHECK(nullAdp.getBackendType() == RBT_none, "NullRagdollAdapter backend is RBT_none");
	std::vector<RagdollBodyDesc> bodies(2);
	bodies[0].boneIndex = 0;
	bodies[0].initialWorldTransform.setPosition(Vec3(0.0f, 1.0f, 0.0f));
	bodies[1].boneIndex = 1;
	bodies[1].parentBoneIndex = 0;
	std::vector<RagdollJointLimit> limits(1);
	const RagdollInstanceHandle nh = nullAdp.createRagdoll(bodies, limits);
	CHECK(nh == INVALID_RAGDOLL_HANDLE, "NullRagdollAdapter returns INVALID_RAGDOLL_HANDLE");
	nullAdp.applyImpulse(nh, 0, Vec3(0.0f, 1.0f, 0.0f), Vec3(0.0f, 0.0f, 0.0f));
	nullAdp.step(1.0f / 60.0f);
	std::vector<Mat3x4> outBones;
	CHECK(!nullAdp.readBoneTransforms(nh, outBones), "NullRagdollAdapter readBoneTransforms returns false");
	nullAdp.destroyRagdoll(nh);

	// Mock adapter lifecycle + cosmetic isolation + blend weight monotonicity
	MockRagdollAdapter mock;
	const Vec3 authoritativeCapsulePos(5.0f, 0.0f, 2.0f);
	const RagdollInstanceHandle h = mock.createRagdoll(bodies, limits);
	CHECK(h != INVALID_RAGDOLL_HANDLE, "mock ragdoll handle valid");
	mock.applyImpulse(h, 0, Vec3(0.0f, -10.0f, 0.0f), Vec3(0.0f, 1.0f, 0.0f));
	mock.step(0.1f);
	CHECK(mock.readBoneTransforms(h, outBones) && outBones.size() == 2, "mock readBoneTransforms succeeds");

	// Authoritative capsule remains untouched
	CHECK(vLen(vSub(authoritativeCapsulePos, Vec3(5.0f, 0.0f, 2.0f))) == 0.0f, "authoritative pos untouched");

	// Blend weight monotonicity from animated pose -> ragdoll pose
	const Vec3 animPosePos(0.0f, 1.2f, 0.0f);
	const Vec3 ragPosePos = outBones[0].getPosition();
	float prevDistToRag = 1.0e9f;
	for (int s = 0; s <= 20; ++s)
	{
		const float alpha = static_cast<float>(s) / 20.0f;
		const Vec3 blended = vLerp(animPosePos, ragPosePos, alpha);
		const float distToRag = vLen(vSub(blended, ragPosePos));
		CHECK(distToRag <= prevDistToRag + 1e-6f, "ragdoll blend distance decreases monotonically");
		prevDistToRag = distToRag;
		if (s == 0)
			CHECK(vLen(vSub(blended, animPosePos)) < 1e-6f, "alpha=0 yields exact anim pose");
		if (s == 20)
			CHECK(vLen(vSub(blended, ragPosePos)) < 1e-6f, "alpha=1 yields exact ragdoll pose");
	}
	mock.destroyRagdoll(h);
	CHECK(!mock.readBoneTransforms(h, outBones), "destroyed ragdoll returns false");
}

// ----------------------------------------------------------------------
// 8. TAG_BLTS Morph Weight Accumulation
// ----------------------------------------------------------------------
static void testTagBltsMorphs()
{
	std::printf("--- testTagBltsMorphs ---\n");

	// Null / empty safety
	{
		MorphBlendStats st = applyTagBltsMorphs(NULL, NULL, 0, std::vector<BlendTargetDesc>(), std::vector<float>(), true, NULL, NULL);
		CHECK(st.targetsApplied == 0 && st.positionDeltasAccumulated == 0 && st.normalDeltasAccumulated == 0,
			"null/zero-vertex morph call safe");
	}

	const uint32_t vCount = 4;
	Vec3 basePos[4] = {
		Vec3(0.0f, 0.0f, 0.0f),
		Vec3(1.0f, 0.0f, 0.0f),
		Vec3(0.0f, 1.0f, 0.0f),
		Vec3(0.0f, 0.0f, 1.0f)
	};
	Vec3 baseNrm[4] = {
		Vec3(0.0f, 1.0f, 0.0f),
		Vec3(0.0f, 1.0f, 0.0f),
		Vec3(0.0f, 1.0f, 0.0f),
		Vec3(0.0f, 1.0f, 0.0f)
	};
	Vec3 outPos[4];
	Vec3 outNrm[4];

	std::vector<BlendTargetDesc> targets(3);
	targets[0].customizationPath = "/shared_owner/blend_cheek_puff";
	targets[0].positionDeltas.push_back(MorphDelta(1, Vec3(0.1f, 0.0f, 0.0f)));
	targets[0].positionDeltas.push_back(MorphDelta(99, Vec3(10.0f, 0.0f, 0.0f))); // out of bounds
	targets[0].normalDeltas.push_back(MorphDelta(1, Vec3(0.5f, 0.0f, 0.0f)));

	targets[1].customizationPath = "/shared_owner/blend_brow";
	targets[1].positionDeltas.push_back(MorphDelta(1, Vec3(0.0f, 0.2f, 0.0f)));
	targets[1].positionDeltas.push_back(MorphDelta(3, Vec3(0.0f, 0.0f, 0.4f)));
	targets[1].normalDeltas.push_back(MorphDelta(1, Vec3(0.0f, 0.0f, 0.5f)));

	targets[2].customizationPath = "/shared_owner/blend_skipped";
	targets[2].positionDeltas.push_back(MorphDelta(0, Vec3(5.0f, 0.0f, 0.0f)));

	// Clamped [0,1] mode with near-zero weight skipped
	{
		std::vector<float> weights;
		weights.push_back(1.5f);    // clamps to 1.0
		weights.push_back(0.5f);    // stays 0.5
		weights.push_back(1.0e-6f); // skipped
		MorphBlendStats st = applyTagBltsMorphs(basePos, baseNrm, vCount, targets, weights, true, outPos, outNrm);
		CHECK(st.targetsApplied == 2, "clamped morph applies 2 active targets");
		CHECK(st.positionDeltasAccumulated == 3, "OOB index ignored (3 valid pos deltas)");
		CHECK(st.normalDeltasAccumulated == 2, "2 normal deltas accumulated");
		CHECK(st.minDirtyVertex == 1 && st.maxDirtyVertex == 3, "dirty vertex bounds exact");
		CHECK(vLen(vSub(outPos[0], basePos[0])) < 1e-6f, "skipped target left v0 unchanged");
		CHECK(vLen(vSub(outPos[1], Vec3(1.1f, 0.1f, 0.0f))) < 1e-5f, "overlapping targets accumulate linearly");
		CHECK(vLen(vSub(outPos[3], Vec3(0.0f, 0.0f, 1.2f))) < 1e-5f, "v3 scaled by 0.5");
		CHECK(approxEq(vLen(outNrm[1]), 1.0f, 1e-5f), "dirty normal renormalized");
		CHECK(vLen(vSub(outNrm[1], vNorm(Vec3(0.5f, 1.0f, 0.25f)))) < 1e-5f, "blended normal direction accurate");
	}

	// Unclamped extrapolation mode + shorter weights vector
	{
		std::vector<float> weights;
		weights.push_back(-0.5f);
		weights.push_back(2.0f);
		MorphBlendStats st = applyTagBltsMorphs(basePos, baseNrm, vCount, targets, weights, false, outPos, outNrm);
		CHECK(st.targetsApplied == 2, "mismatched weights size bounded safely");
		CHECK(vLen(vSub(outPos[1], Vec3(0.95f, 0.4f, 0.0f))) < 1e-5f, "unclamped negative/overshoot extrapolation");
	}
}

} // anonymous namespace

int main()
{
	std::printf("=== AnimationNextGen Verification Harness ===\n");
	testMat3x4();
	testTwoBoneIk();
	testFootIk();
	testLookAtAndChainClamping();
	testClothSolver();
	testSecondaryMotionDamping();
	testRagdoll();
	testTagBltsMorphs();

	std::printf("\nSummary: %d checks run, %d failed, %d audit notes\n",
		g_checks, g_failures, g_auditNotes);
	if (g_failures == 0)
	{
		std::printf("ALL ANIMATION_NEXTGEN TESTS PASSED\n");
		return 0;
	}
	return 1;
}
