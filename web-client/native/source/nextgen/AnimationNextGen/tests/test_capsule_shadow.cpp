// ======================================================================
//
// test_capsule_shadow.cpp
//
// Standalone C++11 verification harness for Character Capsule Shadow
// Solver (Wave 5.2 Item #2):
//   - Disabled-by-default kill switch (exact 1.0f unoccluded identity)
//   - Exact analytical spherical-cap formulas verified against closed-form
//     special cases AND Fibonacci-sphere numerical quadrature
//   - Capsule occlusion (mid-segment ray crossing, zero-length bone = sphere,
//     monotonicity, tangent-plane rejection, 16-slot capacity & permutation
//     invariance, config strength / minVisibility / maxDistance)
//   - Ground-plane soft contact shadow projection & evaluation
//   - Full NaN / Inf / zero-length / negative-radius sanitization
//   - Zero heap allocations verified via global operator new counter
//
// Strict C++11 & VS2013-friendly test code (parenthesized min/max).
//
// ======================================================================

#include "../CapsuleShadowSolver.h"

#include <cmath>
#include <cstddef>
#include <cstdio>
#include <cstdlib>
#include <limits>
#include <new>

using namespace swg::nextgen::anim;

// ----------------------------------------------------------------------
// Global operator new / delete allocation tracker
// ----------------------------------------------------------------------

static size_t g_allocCount = 0;
static size_t g_allocBytes = 0;
static bool   g_trackAllocs = false;

void * operator new(std::size_t size)
{
	if (g_trackAllocs)
	{
		++g_allocCount;
		g_allocBytes += size;
	}
	void * ptr = std::malloc(size ? size : 1);
	if (!ptr)
		throw std::bad_alloc();
	return ptr;
}

void * operator new[](std::size_t size)
{
	if (g_trackAllocs)
	{
		++g_allocCount;
		g_allocBytes += size;
	}
	void * ptr = std::malloc(size ? size : 1);
	if (!ptr)
		throw std::bad_alloc();
	return ptr;
}

void operator delete(void * ptr) noexcept
{
	std::free(ptr);
}

void operator delete[](void * ptr) noexcept
{
	std::free(ptr);
}

#if defined(__cpp_sized_deallocation) && __cpp_sized_deallocation >= 201309L
void operator delete(void * ptr, std::size_t) noexcept
{
	std::free(ptr);
}

void operator delete[](void * ptr, std::size_t) noexcept
{
	std::free(ptr);
}
#endif

namespace
{

static const float kPi = 3.14159265358979323846f;

static int g_checks = 0;
static int g_failures = 0;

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

static bool isFiniteF(float v)
{
	return std::isfinite(v) != 0;
}

static bool approxEq(float a, float b, float eps)
{
	return isFiniteF(a) && isFiniteF(b) && (std::fabs(a - b) <= eps);
}

static float vDot(const Vec3 & a, const Vec3 & b)
{
	return a.x * b.x + a.y * b.y + a.z * b.z;
}

static float vLen(const Vec3 & v)
{
	return std::sqrt(vDot(v, v));
}

static Vec3 vNorm(const Vec3 & v)
{
	const float l = vLen(v);
	return (l > 1.0e-7f) ? Vec3(v.x / l, v.y / l, v.z / l) : Vec3(0.0f, 1.0f, 0.0f);
}

// Build a plausible 11-slot humanoid standing on y = 0.
static CharacterCapsuleSet buildHumanoidRig(bool enabled)
{
	CharacterCapsuleSet set;
	set.enabled = enabled;

	// Standard 11 anatomical slots
	set.setCapsule(kCapsuleSlotPelvis,        Vec3(0.0f, 0.90f, 0.0f),   Vec3(0.0f, 1.02f, 0.0f),   0.14f, kCapsuleSlotPelvis);
	set.setCapsule(kCapsuleSlotTorso,         Vec3(0.0f, 1.05f, 0.0f),   Vec3(0.0f, 1.48f, 0.0f),   0.16f, kCapsuleSlotTorso);
	set.setCapsule(kCapsuleSlotHead,          Vec3(0.0f, 1.56f, 0.0f),   Vec3(0.0f, 1.72f, 0.0f),   0.11f, kCapsuleSlotHead);
	set.setCapsule(kCapsuleSlotLeftUpperArm,  Vec3(-0.22f, 1.44f, 0.0f), Vec3(-0.27f, 1.15f, 0.0f), 0.06f, kCapsuleSlotLeftUpperArm);
	set.setCapsule(kCapsuleSlotLeftLowerArm,  Vec3(-0.27f, 1.15f, 0.0f), Vec3(-0.29f, 0.86f, 0.0f), 0.05f, kCapsuleSlotLeftLowerArm);
	set.setCapsule(kCapsuleSlotRightUpperArm, Vec3(0.22f, 1.44f, 0.0f),  Vec3(0.27f, 1.15f, 0.0f),  0.06f, kCapsuleSlotRightUpperArm);
	set.setCapsule(kCapsuleSlotRightLowerArm, Vec3(0.27f, 1.15f, 0.0f),  Vec3(0.29f, 0.86f, 0.0f),  0.05f, kCapsuleSlotRightLowerArm);
	set.setCapsule(kCapsuleSlotLeftUpperLeg,  Vec3(-0.10f, 0.88f, 0.0f), Vec3(-0.11f, 0.48f, 0.0f), 0.085f, kCapsuleSlotLeftUpperLeg);
	set.setCapsule(kCapsuleSlotLeftLowerLeg,  Vec3(-0.11f, 0.48f, 0.0f), Vec3(-0.11f, 0.08f, 0.0f), 0.07f, kCapsuleSlotLeftLowerLeg);
	set.setCapsule(kCapsuleSlotRightUpperLeg, Vec3(0.10f, 0.88f, 0.0f),  Vec3(0.11f, 0.48f, 0.0f),  0.085f, kCapsuleSlotRightUpperLeg);
	set.setCapsule(kCapsuleSlotRightLowerLeg, Vec3(0.11f, 0.48f, 0.0f),  Vec3(0.11f, 0.08f, 0.0f),  0.07f, kCapsuleSlotRightLowerLeg);
	return set;
}

// Deterministic Fibonacci sphere quadrature for verifying spherical-cap area ratio.
static float numericSphereCapOcclusion(
	const Vec3 & sphereDir,
	float        alpha,
	const Vec3 & lightDir,
	float        beta,
	int          samples)
{
	const float cosAlpha = std::cos(alpha);
	const float cosBeta  = std::cos(beta);
	const float goldenAngle = kPi * (3.0f - std::sqrt(5.0f));

	int inCone = 0;
	int inBoth = 0;
	for (int i = 0; i < samples; ++i)
	{
		const float y = 1.0f - (2.0f * (static_cast<float>(i) + 0.5f) / static_cast<float>(samples));
		const float rr = std::sqrt((1.0f - y * y > 0.0f) ? (1.0f - y * y) : 0.0f);
		const float phi = goldenAngle * static_cast<float>(i);
		const Vec3 dir(std::cos(phi) * rr, y, std::sin(phi) * rr);

		if (vDot(dir, lightDir) >= cosBeta)
		{
			++inCone;
			if (vDot(dir, sphereDir) >= cosAlpha)
				++inBoth;
		}
	}
	if (inCone == 0)
		return 0.0f;
	return static_cast<float>(inBoth) / static_cast<float>(inCone);
}

// ----------------------------------------------------------------------
// Test suites
// ----------------------------------------------------------------------

static void testKillSwitchAndDefaults()
{
	const CharacterCapsuleSet defaultSet;
	CHECK(!defaultSet.enabled, "CharacterCapsuleSet defaults to disabled");
	CHECK(defaultSet.count == 0, "CharacterCapsuleSet defaults to count 0");

	const CapsuleShadowConfig defaultCfg;
	CHECK(!defaultCfg.enabled, "CapsuleShadowConfig defaults to disabled");

	const GroundContactShadow defaultShadow;
	CHECK(!defaultShadow.valid, "GroundContactShadow defaults to invalid");
	CHECK(defaultShadow.opacity == 0.0f, "GroundContactShadow defaults to 0 opacity");

	const Vec3 p(0.0f, 0.0f, 0.0f);
	const Vec3 n(0.0f, 1.0f, 0.0f);
	const Vec3 l(0.0f, 1.0f, 0.0f);

	// Populated rig with set.enabled = false and cfg.enabled = true -> exact 1.0f
	CharacterCapsuleSet disabledRig = buildHumanoidRig(false);
	CapsuleShadowConfig enabledCfg;
	enabledCfg.enabled = true;
	CHECK(computeCharacterCapsuleOcclusion(p, n, l, disabledRig, enabledCfg) == 1.0f,
		"Disabled capsule set returns exact 1.0f occlusion visibility");
	CHECK(evaluateCharacterGroundContactShadow(p, n, l, disabledRig, enabledCfg) == 1.0f,
		"Disabled capsule set returns exact 1.0f ground shadow visibility");

	const GroundContactShadow disabledGcs = computeCharacterGroundShadow(disabledRig, p, n, l);
	CHECK(!disabledGcs.valid && disabledGcs.opacity == 0.0f,
		"Disabled capsule set returns invalid ground contact shadow");

	// Enabled rig with cfg.enabled = false -> exact 1.0f
	CharacterCapsuleSet enabledRig = buildHumanoidRig(true);
	CHECK(computeCharacterCapsuleOcclusion(p, n, l, enabledRig, defaultCfg) == 1.0f,
		"Disabled config returns exact 1.0f occlusion visibility");
	CHECK(evaluateCharacterGroundContactShadow(p, n, l, enabledRig, defaultCfg) == 1.0f,
		"Disabled config returns exact 1.0f ground shadow visibility");

	// Enabled rig with strength = 0 -> exact 1.0f
	CapsuleShadowConfig zeroStrength = enabledCfg;
	zeroStrength.strength = 0.0f;
	CHECK(computeCharacterCapsuleOcclusion(p, n, l, enabledRig, zeroStrength) == 1.0f,
		"Zero strength returns exact 1.0f");
	CHECK(evaluateCharacterGroundContactShadow(p, n, l, enabledRig, zeroStrength) == 1.0f,
		"Zero strength ground shadow returns exact 1.0f");

	// Null / zero count
	CHECK(computeCapsuleOcclusion(p, n, l, 0.25f, NULL, 0) == 1.0f, "Null capsule pointer returns 1.0f");
	CHECK(computeCapsuleOcclusion(p, n, l, 0.25f, NULL, 5) == 1.0f, "Null capsule pointer with nonzero count returns 1.0f");
	CHECK(computeCapsuleOcclusion(p, n, l, 0.25f, enabledRig.capsules, 0) == 1.0f, "Zero count returns 1.0f");
	CHECK(evaluateGroundContactShadow(p, n, l, NULL, 3) == 1.0f, "Ground shadow null pointer returns 1.0f");
	CHECK(evaluateGroundContactShadow(p, n, l, enabledRig.capsules, 0) == 1.0f, "Ground shadow zero count returns 1.0f");
}

static void testSphericalCapExactness()
{
	const Vec3 n(0.0f, 1.0f, 0.0f);
	const Vec3 l(0.0f, 1.0f, 0.0f);

	// 1. Disjoint sphere & cone
	const float occDisjoint = computeSphereCapOcclusion(Vec3(10.0f, 1.0f, 0.0f), 0.5f, n, l, 0.2f);
	CHECK(occDisjoint == 0.0f, "Disjoint sphere and cone give exact 0 occlusion");

	// 2. Sphere strictly encloses light cone
	const float occFull = computeSphereCapOcclusion(Vec3(0.0f, 1.0f, 0.0f), 0.8f, n, l, 0.3f);
	CHECK(approxEq(occFull, 1.0f, 1.0e-5f), "Enclosing sphere fully occludes cone");

	// 3. Cone strictly encloses sphere: occ = (1 - cos(alpha)) / (1 - cos(beta))
	const float d = 4.0f;
	const float r = 0.5f;
	const float alpha = std::asin(r / d);
	const float beta  = 0.8f;
	const float expectedContained = (1.0f - std::cos(alpha)) / (1.0f - std::cos(beta));
	const float occContained = computeSphereCapOcclusion(Vec3(0.0f, d, 0.0f), r, n, l, beta);
	CHECK(approxEq(occContained, expectedContained, 1.0e-5f), "Contained sphere matches exact cap area ratio");

	// 4. Perpendicular hemisphere boundary: alpha = pi/2, beta = pi/2, gamma = pi/2 -> 0.5
	const float occHemi = computeSphereCapOcclusion(Vec3(1.0f, 0.0f, 0.0f), 1.0f, n, l, 0.5f * kPi);
	CHECK(approxEq(occHemi, 0.5f, 1.0e-5f), "Perpendicular hemisphere yields exact 0.5 occlusion");

	// 5. Partial overlap checked against high-res Fibonacci sphere quadrature
	struct Case { float dist; float rad; float tilt; float cone; };
	const Case cases[] = {
		{ 2.0f, 0.6f, 0.35f, 0.45f },
		{ 2.0f, 0.9f, 0.60f, 0.55f },
		{ 1.5f, 0.5f, 0.25f, 0.90f },
		{ 2.0f, 0.8f, 0.70f, 2.00f }, // Wide cone > pi/2 (tests complement branch!)
		{ 2.0f, 0.8f, 1.80f, 2.20f }, // Wide cone > pi/2 with partial back overlap
		{ 2.0f, 0.4f, 0.15f, 0.12f }
	};

	const int numCases = static_cast<int>(sizeof(cases) / sizeof(cases[0]));
	for (int i = 0; i < numCases; ++i)
	{
		const Case & c = cases[i];
		const Vec3 dir(std::sin(c.tilt), std::cos(c.tilt), 0.0f);
		const Vec3 toC(dir.x * c.dist, dir.y * c.dist, dir.z * c.dist);
		const Vec3 safeN = vNorm(Vec3(0.0f, 1.0f, 0.0f));
		const float alphaC = std::asin(c.rad / c.dist);

		// Choose a normal keeping the sphere above the tangent plane so plane test doesn't reject it.
		Vec3 testN = safeN;
		if (vDot(toC, testN) <= -c.rad)
			testN = dir;

		const float analytic = computeSphereCapOcclusion(toC, c.rad, testN, l, c.cone);
		const float numeric  = numericSphereCapOcclusion(dir, alphaC, l, c.cone, 100000);
		CHECK(approxEq(analytic, numeric, 0.01f), "Spherical-cap analytic matches Fibonacci quadrature");
	}
}

static void testCapsuleOcclusionProperties()
{
	const Vec3 p(0.0f, 0.0f, 0.0f);
	const Vec3 n(0.0f, 1.0f, 0.0f);
	const Vec3 l(0.0f, 1.0f, 0.0f);

	// Zero-length bone degrades cleanly to exact sphere result
	const Vec3 center(0.25f, 1.5f, 0.0f);
	const float radius = 0.4f;
	const float cone = 0.35f;
	const BoneCapsule degCap(center, center, radius, 0, 1);
	const float sphereVis = 1.0f - computeSphereCapOcclusion(center, radius, n, l, cone);
	const float capVis = computeCapsuleOcclusion(p, n, l, cone, &degCap, 1);
	CHECK(approxEq(capVis, sphereVis, 1.0e-5f), "Zero-length capsule matches sphere occlusion identically");

	// Mid-segment ray crossing: both endpoints outside light cone, midpoint directly along lightDir
	const BoneCapsule crossing(Vec3(-2.0f, 2.0f, 0.0f), Vec3(2.0f, 2.0f, 0.0f), 0.35f, 0, 1);
	const float crossVis = computeCapsuleOcclusion(p, n, l, 0.15f, &crossing, 1);
	CHECK(crossVis < 0.05f, "Horizontal capsule crossing light ray midpoint occludes strongly");

	// Monotonicity with radius
	const BoneCapsule smallR(Vec3(0.3f, 2.0f, 0.0f), Vec3(0.3f, 2.5f, 0.0f), 0.15f);
	const BoneCapsule medR(Vec3(0.3f, 2.0f, 0.0f),   Vec3(0.3f, 2.5f, 0.0f), 0.35f);
	const BoneCapsule bigR(Vec3(0.3f, 2.0f, 0.0f),   Vec3(0.3f, 2.5f, 0.0f), 0.65f);
	const float vSmall = computeCapsuleOcclusion(p, n, l, 0.35f, &smallR, 1);
	const float vMed   = computeCapsuleOcclusion(p, n, l, 0.35f, &medR, 1);
	const float vBig   = computeCapsuleOcclusion(p, n, l, 0.35f, &bigR, 1);
	CHECK(vSmall >= vMed && vMed >= vBig, "Visibility is monotonically non-increasing with radius");

	// Monotonicity with distance along light ray
	const BoneCapsule nearC(Vec3(0.1f, 0.8f, 0.0f), Vec3(0.1f, 1.2f, 0.0f), 0.25f);
	const BoneCapsule midC(Vec3(0.1f, 2.0f, 0.0f),  Vec3(0.1f, 2.4f, 0.0f), 0.25f);
	const BoneCapsule farC(Vec3(0.1f, 5.0f, 0.0f),  Vec3(0.1f, 5.4f, 0.0f), 0.25f);
	const float vNear = computeCapsuleOcclusion(p, n, l, 0.35f, &nearC, 1);
	const float vMid  = computeCapsuleOcclusion(p, n, l, 0.35f, &midC, 1);
	const float vFar  = computeCapsuleOcclusion(p, n, l, 0.35f, &farC, 1);
	CHECK(vNear <= vMid && vMid <= vFar, "Visibility increases with occluder distance");

	// Monotonicity with angular offset from light ray
	const BoneCapsule onAxis(Vec3(0.0f, 2.0f, 0.0f), Vec3(0.0f, 2.3f, 0.0f), 0.25f);
	const BoneCapsule offAxis(Vec3(0.5f, 2.0f, 0.0f), Vec3(0.5f, 2.3f, 0.0f), 0.25f);
	const BoneCapsule farOff(Vec3(3.0f, 2.0f, 0.0f), Vec3(3.0f, 2.3f, 0.0f), 0.25f);
	const float vOn  = computeCapsuleOcclusion(p, n, l, 0.35f, &onAxis, 1);
	const float vOff = computeCapsuleOcclusion(p, n, l, 0.35f, &offAxis, 1);
	const float vOut = computeCapsuleOcclusion(p, n, l, 0.35f, &farOff, 1);
	CHECK(vOn <= vOff && vOff <= vOut && vOut == 1.0f, "Visibility increases with lateral offset from light");

	// Point inside capsule -> 0.0f visibility
	const BoneCapsule enclosing(Vec3(0.0f, -0.5f, 0.0f), Vec3(0.0f, 0.5f, 0.0f), 0.25f);
	CHECK(computeCapsuleOcclusion(p, n, l, 0.3f, &enclosing, 1) == 0.0f, "Point inside capsule is fully occluded");

	// Capsule strictly below shading tangent plane -> exact 1.0f
	const BoneCapsule belowFloor(Vec3(0.0f, -1.0f, 0.0f), Vec3(0.0f, -0.5f, 0.0f), 0.2f);
	CHECK(computeCapsuleOcclusion(p, n, l, 0.5f, &belowFloor, 1) == 1.0f, "Capsule below surface plane is rejected");

	// Full humanoid rig + species extra slots up to kMaxBoneCapsules (16)
	CharacterCapsuleSet rig = buildHumanoidRig(true);
	CHECK(rig.count == kCapsuleSlotCountStandard, "Humanoid rig populates 11 standard slots");
	CHECK(rig.addCapsule(Vec3(0.0f, 0.85f, -0.15f), Vec3(0.0f, 0.65f, -0.55f), 0.05f, 11), "Slot 12 accepted");
	CHECK(rig.addCapsule(Vec3(0.0f, 0.65f, -0.55f), Vec3(0.0f, 0.50f, -0.90f), 0.04f, 12), "Slot 13 accepted");
	CHECK(rig.addCapsule(Vec3(-0.06f, 1.72f, 0.0f), Vec3(-0.10f, 1.92f, 0.0f), 0.03f, 13), "Slot 14 accepted");
	CHECK(rig.addCapsule(Vec3(0.06f, 1.72f, 0.0f),  Vec3(0.10f, 1.92f, 0.0f),  0.03f, 14), "Slot 15 accepted");
	CHECK(rig.addCapsule(Vec3(0.0f, 1.35f, -0.20f), Vec3(0.0f, 1.00f, -0.24f), 0.12f, 15), "Slot 16 accepted");
	CHECK(!rig.addCapsule(Vec3(0.0f, 1.0f, 0.0f), Vec3(0.0f, 2.0f, 0.0f), 0.1f, 16), "17th capsule rejected");
	CHECK(!rig.setCapsule(16, Vec3(0.0f, 1.0f, 0.0f), Vec3(0.0f, 2.0f, 0.0f), 0.1f, 16), "setCapsule >= max rejected");
	CHECK(rig.count == kMaxBoneCapsules, "Rig count capped at kMaxBoneCapsules");

	// Order independence (reversed array gives identical visibility)
	BoneCapsule reversed[kMaxBoneCapsules];
	for (size_t i = 0; i < rig.count; ++i)
		reversed[i] = rig.capsules[rig.count - 1 - i];
	const Vec3 testL = vNorm(Vec3(0.35f, 0.90f, 0.25f));
	const float fwdVis = computeCapsuleOcclusion(Vec3(-0.1f, 0.0f, -0.05f), n, testL, 0.3f, rig.capsules, rig.count);
	const float revVis = computeCapsuleOcclusion(Vec3(-0.1f, 0.0f, -0.05f), n, testL, 0.3f, reversed, rig.count);
	CHECK(approxEq(fwdVis, revVis, 1.0e-5f), "Capsule occlusion is order-independent");
	CHECK(fwdVis >= 0.0f && fwdVis <= 1.0f, "Rig visibility within [0, 1]");

	// Config minVisibility & maxDistance fade
	CapsuleShadowConfig cfg;
	cfg.enabled = true;
	cfg.coneAngleRad = 0.35f;
	cfg.minVisibility = 0.30f;
	cfg.maxDistance = 4.0f;
	const float clampedVis = computeCharacterCapsuleOcclusion(p, n, l, rig, cfg);
	CHECK(clampedVis >= 0.30f && clampedVis <= 1.0f, "minVisibility floor respected");

	const float farVis = computeCharacterCapsuleOcclusion(Vec3(10.0f, 0.0f, 0.0f), n, l, rig, cfg);
	CHECK(farVis == 1.0f, "Beyond maxDistance returns exact 1.0f");
}

static void testGroundContactShadow()
{
	const Vec3 groundP(0.0f, 0.0f, 0.0f);
	const Vec3 groundN(0.0f, 1.0f, 0.0f);
	const Vec3 lightUp(0.0f, 1.0f, 0.0f);

	// Vertical capsule resting on ground under overhead light -> circle centered at origin
	const BoneCapsule contactCap(Vec3(0.0f, 0.2f, 0.0f), Vec3(0.0f, 1.2f, 0.0f), 0.2f);
	const GroundContactShadow ovh = computeCapsuleGroundShadow(contactCap, groundP, groundN, lightUp, 2.5f);
	CHECK(ovh.valid, "Overhead ground shadow is valid");
	CHECK(approxEq(ovh.center.x, 0.0f, 1.0e-4f) && approxEq(ovh.center.z, 0.0f, 1.0e-4f), "Overhead shadow centered");
	CHECK(approxEq(ovh.majorRadius, 0.2f, 1.0e-4f) && approxEq(ovh.minorRadius, 0.2f, 1.0e-4f), "Overhead vertical shadow circular");
	CHECK(approxEq(ovh.opacity, 1.0f, 1.0e-4f), "Contact capsule has full opacity under overhead light");

	// Tilted light (45 deg from +X toward +Y) shifts shadow toward -X and elongates major axis
	const Vec3 light45 = vNorm(Vec3(1.0f, 1.0f, 0.0f));
	const GroundContactShadow tilted = computeCapsuleGroundShadow(contactCap, groundP, groundN, light45, 2.5f);
	CHECK(tilted.valid, "Tilted ground shadow is valid");
	CHECK(tilted.center.x < -0.5f, "Shadow shifts opposite horizontal light component");
	CHECK(tilted.majorRadius > tilted.minorRadius, "Tilted shadow elongates along light direction");
	CHECK(tilted.opacity > 0.0f && tilted.opacity < 1.0f, "Tilted shadow opacity modulated by N.L");

	// Height fade monotonicity
	const BoneCapsule lowCap(Vec3(0.0f, 0.3f, 0.0f), Vec3(0.0f, 0.7f, 0.0f), 0.2f);
	const BoneCapsule midCap(Vec3(0.0f, 1.2f, 0.0f), Vec3(0.0f, 1.6f, 0.0f), 0.2f);
	const BoneCapsule highCap(Vec3(0.0f, 4.0f, 0.0f), Vec3(0.0f, 4.5f, 0.0f), 0.2f);
	const GroundContactShadow sLow  = computeCapsuleGroundShadow(lowCap, groundP, groundN, lightUp, 2.5f);
	const GroundContactShadow sMid  = computeCapsuleGroundShadow(midCap, groundP, groundN, lightUp, 2.5f);
	const GroundContactShadow sHigh = computeCapsuleGroundShadow(highCap, groundP, groundN, lightUp, 2.5f);
	CHECK(sLow.opacity > sMid.opacity, "Shadow opacity decreases with height");
	CHECK(!sHigh.valid && sHigh.opacity == 0.0f, "Capsule above maxHeight produces invalid/zero shadow");

	// Light parallel or below ground -> invalid
	const GroundContactShadow sHorizon = computeCapsuleGroundShadow(contactCap, groundP, groundN, Vec3(1.0f, 0.0f, 0.0f));
	const GroundContactShadow sBelow   = computeCapsuleGroundShadow(contactCap, groundP, groundN, Vec3(0.0f, -1.0f, 0.0f));
	CHECK(!sHorizon.valid && !sBelow.valid, "Grazing/below-horizon light produces invalid shadow");

	// Full humanoid aggregate shadow ellipse
	const CharacterCapsuleSet rig = buildHumanoidRig(true);
	const GroundContactShadow charShadow = computeCharacterGroundShadow(rig, groundP, groundN, light45, 2.5f);
	CHECK(charShadow.valid, "Humanoid ground contact shadow is valid");
	CHECK(charShadow.majorRadius >= 0.4f && charShadow.minorRadius >= 0.15f, "Humanoid shadow spans body width");
	CHECK(charShadow.opacity > 0.5f && charShadow.opacity <= 1.0f, "Humanoid shadow opacity strong near feet");

	// evaluateGroundContactShadow radial falloff
	const float underFoot = evaluateGroundContactShadow(Vec3(-0.11f, 0.0f, 0.0f), groundN, lightUp, rig.capsules, rig.count);
	const float farAway   = evaluateGroundContactShadow(Vec3(5.0f, 0.0f, 0.0f), groundN, lightUp, rig.capsules, rig.count);
	CHECK(underFoot < 0.25f, "Strong ground contact shadow directly under foot");
	CHECK(farAway == 1.0f, "Unoccluded far away from character");

	CapsuleShadowConfig cfg;
	cfg.enabled = true;
	cfg.minVisibility = 0.2f;
	const float clampedGround = evaluateCharacterGroundContactShadow(Vec3(-0.11f, 0.0f, 0.0f), groundN, lightUp, rig, cfg);
	CHECK(clampedGround >= 0.2f && clampedGround <= 1.0f, "Ground contact shadow respects minVisibility");
}

static void testSanitization()
{
	const float nan = std::numeric_limits<float>::quiet_NaN();
	const float inf = std::numeric_limits<float>::infinity();
	const Vec3 p(0.0f, 0.0f, 0.0f);
	const Vec3 n(0.0f, 1.0f, 0.0f);
	const Vec3 l(0.0f, 1.0f, 0.0f);

	const BoneCapsule good(Vec3(0.0f, 1.0f, 0.0f), Vec3(0.0f, 1.5f, 0.0f), 0.2f, 0, 1);

	// Bad inputs to computeCapsuleOcclusion must return finite 1.0f
	CHECK(computeCapsuleOcclusion(Vec3(nan, 0.0f, 0.0f), n, l, 0.3f, &good, 1) == 1.0f, "NaN point safe");
	CHECK(computeCapsuleOcclusion(Vec3(inf, 0.0f, 0.0f), n, l, 0.3f, &good, 1) == 1.0f, "Inf point safe");
	CHECK(computeCapsuleOcclusion(p, Vec3(0.0f, 0.0f, 0.0f), l, 0.3f, &good, 1) == 1.0f, "Zero normal safe");
	CHECK(computeCapsuleOcclusion(p, n, Vec3(0.0f, 0.0f, 0.0f), 0.3f, &good, 1) == 1.0f, "Zero lightDir safe");
	CHECK(computeCapsuleOcclusion(p, n, l, nan, &good, 1) == 1.0f, "NaN cone angle safe");
	CHECK(computeCapsuleOcclusion(p, n, l, inf, &good, 1) == 1.0f, "Inf cone angle safe");
	CHECK(isFiniteF(computeCapsuleOcclusion(p, n, l, -1.0f, &good, 1)), "Negative cone angle clamped safely");
	CHECK(isFiniteF(computeCapsuleOcclusion(p, n, l, 100.0f, &good, 1)), "Huge cone angle clamped safely");

	// Corrupt capsules mixed with valid capsule must not poison result
	BoneCapsule mixed[6];
	mixed[0] = BoneCapsule(Vec3(nan, 1.0f, 0.0f), Vec3(0.0f, 2.0f, 0.0f), 0.2f, 0, 1);
	mixed[1] = BoneCapsule(Vec3(0.0f, 1.0f, 0.0f), Vec3(inf, 2.0f, 0.0f), 0.2f, 1, 1);
	mixed[2] = BoneCapsule(Vec3(0.0f, 1.0f, 0.0f), Vec3(0.0f, 2.0f, 0.0f), nan, 2, 1);
	mixed[3] = BoneCapsule(Vec3(0.0f, 1.0f, 0.0f), Vec3(0.0f, 2.0f, 0.0f), -0.5f, 3, 1);
	mixed[4] = BoneCapsule(Vec3(0.0f, 1.0f, 0.0f), Vec3(0.0f, 2.0f, 0.0f), 0.5f, 4, 0); // inactive
	mixed[5] = good;

	const float mixedVis = computeCapsuleOcclusion(p, n, l, 0.35f, mixed, 6);
	const float goodVis  = computeCapsuleOcclusion(p, n, l, 0.35f, &good, 1);
	CHECK(approxEq(mixedVis, goodVis, 1.0e-6f), "Corrupt/inactive capsules ignored cleanly");

	// Ground shadow sanitization
	CHECK(evaluateGroundContactShadow(Vec3(nan, 0.0f, 0.0f), n, l, mixed, 6) == 1.0f, "Ground shadow NaN point safe");
	CHECK(evaluateGroundContactShadow(p, Vec3(0.0f, 0.0f, 0.0f), l, mixed, 6) == 1.0f, "Ground shadow zero normal safe");
	CHECK(evaluateGroundContactShadow(p, n, l, mixed, 6, nan, 2.5f) == 1.0f, "Ground shadow NaN softness safe");
	CHECK(evaluateGroundContactShadow(p, n, l, mixed, 6, 0.25f, -1.0f) == 1.0f, "Ground shadow negative maxHeight safe");
	CHECK(approxEq(
		evaluateGroundContactShadow(p, n, l, mixed, 6, 0.25f, 2.5f),
		evaluateGroundContactShadow(p, n, l, &good, 1, 0.25f, 2.5f),
		1.0e-6f), "Ground shadow ignores corrupt capsules");

	// CharacterCapsuleSet::sanitize()
	CharacterCapsuleSet dirty;
	for (size_t i = 0; i < 6; ++i)
		dirty.capsules[i] = mixed[i];
	dirty.count = 999; // Simulate corrupted count
	const size_t validAfter = dirty.sanitize();
	CHECK(dirty.count == kMaxBoneCapsules, "sanitize() clamps count to kMaxBoneCapsules");
	CHECK(validAfter == 1, "sanitize() retains only 1 valid active capsule");
	CHECK(dirty.capsules[0].active == 0 && dirty.capsules[0].radius == 0.0f, "NaN capsule zeroed by sanitize()");
	CHECK(dirty.capsules[5].active == 1 && dirty.capsules[5].radius == 0.2f, "Valid capsule preserved by sanitize()");

	// Config NaN safety
	CapsuleShadowConfig badCfg;
	badCfg.enabled = true;
	badCfg.strength = nan;
	dirty.enabled = true;
	CHECK(computeCharacterCapsuleOcclusion(p, n, l, dirty, badCfg) == 1.0f, "NaN config strength returns 1.0f");
	CHECK(evaluateCharacterGroundContactShadow(p, n, l, dirty, badCfg) == 1.0f, "NaN config strength ground shadow returns 1.0f");
}

static void testZeroHeapAllocations()
{
	// Warm-up outside counter (no stdout inside tracked section!)
	volatile float sink = 0.0f;

	g_allocCount = 0;
	g_allocBytes = 0;
	g_trackAllocs = true;

	CharacterCapsuleSet rig = buildHumanoidRig(true);
	rig.addCapsule(Vec3(0.0f, 0.85f, -0.15f), Vec3(0.0f, 0.65f, -0.55f), 0.05f, 11);
	rig.sanitize();

	CapsuleShadowConfig cfg;
	cfg.enabled = true;
	cfg.coneAngleRad = 0.30f;
	cfg.strength = 0.9f;
	cfg.minVisibility = 0.1f;
	cfg.maxDistance = 5.0f;

	const Vec3 n(0.0f, 1.0f, 0.0f);
	const Vec3 l = vNorm(Vec3(0.4f, 0.85f, 0.3f));

	float accum = 0.0f;
	for (int i = 0; i < 1000; ++i)
	{
		const float offset = static_cast<float>(i % 20) * 0.1f - 1.0f;
		const Vec3 pt(offset, 0.0f, offset * 0.5f);

		accum += computeSphereCapOcclusion(Vec3(offset, 1.0f, 0.0f), 0.2f, n, l, 0.3f);
		accum += computeCapsuleOcclusion(pt, n, l, 0.3f, rig.capsules, rig.count);
		accum += computeCharacterCapsuleOcclusion(pt, n, l, rig, cfg);

		const GroundContactShadow g1 = computeCapsuleGroundShadow(rig.capsules[0], pt, n, l, 2.5f);
		const GroundContactShadow g2 = computeCharacterGroundShadow(rig, pt, n, l, 2.5f);
		accum += g1.opacity + g2.opacity;

		accum += evaluateGroundContactShadow(pt, n, l, rig.capsules, rig.count, 0.25f, 2.5f);
		accum += evaluateCharacterGroundContactShadow(pt, n, l, rig, cfg, 0.25f, 2.5f);
	}

	rig.clear();

	g_trackAllocs = false;
	const size_t allocs = g_allocCount;
	const size_t bytes  = g_allocBytes;
	sink = accum;
	(void)sink;

	CHECK(allocs == 0, "Zero heap allocations across 1000 full solver iterations");
	CHECK(bytes == 0, "Zero heap bytes allocated across 1000 full solver iterations");
	std::printf("[INFO] Allocation audit: %lu allocations, %lu bytes\n",
		static_cast<unsigned long>(allocs),
		static_cast<unsigned long>(bytes));
}

} // anonymous namespace

int main()
{
	testKillSwitchAndDefaults();
	testSphericalCapExactness();
	testCapsuleOcclusionProperties();
	testGroundContactShadow();
	testSanitization();
	testZeroHeapAllocations();

	std::printf("CapsuleShadowSolver tests: %d checks, %d failures\n", g_checks, g_failures);
	return (g_failures == 0) ? 0 : 1;
}
