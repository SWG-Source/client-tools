// ======================================================================
//
// SkeletonNextGenSolver.h
//
// Modular character animation solver foundation for SWG Next-Gen:
//   - 2-bone analytic IK (soft-extension clamp + pole vector)
//   - Multi-iteration FABRIK and CCD chain solvers (with angle limits)
//   - Foot IK (pelvis drop + ankle terrain-normal alignment)
//   - Procedural breathing, locomotion lean, and spring-damper chains
//   - CPU XPBD cloth solver (capes, robes, tails, banners)
//   - Dynamic TAG_BLTS sparse morph target blending helper
//   - Cosmetic death ragdoll adapter interface (Jolt/Bullet pluggable;
//     keeps authoritative SWG Object collision capsule untouched!)
//
// Strict VS2013 (v120) / C++11 compatible. Pure math with optional
// SWG sharedMath Transform/Vector inline conversion adapters.
//
// ======================================================================

#ifndef INCLUDED_SkeletonNextGenSolver_H
#define INCLUDED_SkeletonNextGenSolver_H

#include <stdint.h>
#include <stddef.h>
#include <vector>
#include <string>

#ifdef SWG_NEXTGEN_WITH_SHARED_MATH
#  include "sharedMath/Vector.h"
#  include "sharedMath/Transform.h"
#endif

namespace swg
{
namespace nextgen
{
namespace anim
{

// ----------------------------------------------------------------------
// Pure math types matching SWG conventions (LH Y-up, row-major 3x4)
// ----------------------------------------------------------------------

struct Vec3
{
	float x;
	float y;
	float z;

	Vec3() : x(0.0f), y(0.0f), z(0.0f) {}
	Vec3(float ix, float iy, float iz) : x(ix), y(iy), z(iz) {}
};

struct Quat
{
	float x;
	float y;
	float z;
	float w;

	Quat() : x(0.0f), y(0.0f), z(0.0f), w(1.0f) {}
	Quat(float ix, float iy, float iz, float iw) : x(ix), y(iy), z(iz), w(iw) {}
};

// Matches SWG Transform::matrix_t (float[3][4]):
//   columns 0,1,2 = basis vectors i(right), j(up), k(forward)
//   column  3     = translation p
struct Mat3x4
{
	float m[3][4];

	Mat3x4();
	static Mat3x4 identity();

	Vec3 getPosition() const;
	void setPosition(const Vec3 & p);
	Vec3 getAxisX() const;
	Vec3 getAxisY() const;
	Vec3 getAxisZ() const;
	Quat getRotation() const;
	void setRotation(const Quat & q);
	Vec3 transformPoint(const Vec3 & p) const;
	Vec3 transformVector(const Vec3 & v) const;
};

#ifdef SWG_NEXTGEN_WITH_SHARED_MATH
inline Vec3 toNextGenVec(const ::Vector & v)
{
	return Vec3(v.x, v.y, v.z);
}

inline ::Vector toSwgVec(const Vec3 & v)
{
	return ::Vector(v.x, v.y, v.z);
}

inline Mat3x4 toNextGenTransform(const ::Transform & t)
{
	Mat3x4 out;
	const ::Transform::matrix_t & src = t.getMatrix();
	for (int r = 0; r < 3; ++r)
		for (int c = 0; c < 4; ++c)
			out.m[r][c] = src[r][c];
	return out;
}

inline ::Transform toSwgTransform(const Mat3x4 & t)
{
	::Transform out;
	out.setLocalFrameIJK_p(
		::Vector(t.m[0][0], t.m[1][0], t.m[2][0]),
		::Vector(t.m[0][1], t.m[1][1], t.m[2][1]),
		::Vector(t.m[0][2], t.m[1][2], t.m[2][2]));
	out.setPosition_p(::Vector(t.m[0][3], t.m[1][3], t.m[2][3]));
	return out;
}
#endif

// ----------------------------------------------------------------------
// 1. Two-Bone Analytic IK
// ----------------------------------------------------------------------

struct TwoBoneIkInput
{
	Vec3  rootPos;
	Vec3  midPos;
	Vec3  endPos;
	Vec3  targetPos;
	Vec3  poleVectorPos;   // World position guiding knee/elbow bend plane
	float weight;          // [0..1] blend from original pose
	float softExtension;   // Fraction of max reach where soft clamp begins (e.g. 0.985f)

	TwoBoneIkInput();
};

struct TwoBoneIkResult
{
	Vec3  newMidPos;
	Vec3  newEndPos;
	Quat  rootDeltaRot;
	Quat  midDeltaRot;
	float reachRatio;      // actual distance / (L1 + L2)
	bool  clamped;
};

bool solveTwoBoneIk(const TwoBoneIkInput & input, TwoBoneIkResult & outResult);

// ----------------------------------------------------------------------
// 2. Multi-Iteration FABRIK & CCD Chain Solvers
// ----------------------------------------------------------------------

struct ChainJointConstraint
{
	float maxSwingRadians; // Cone half-angle relative to parent bone dir (PI = free)
	float weight;          // [0..1] per-joint mobility weight

	ChainJointConstraint() : maxSwingRadians(3.14159265f), weight(1.0f) {}
	ChainJointConstraint(float swingRad, float w) : maxSwingRadians(swingRad), weight(w) {}
};

struct ChainIkParams
{
	int   maxIterations;   // Default: 12
	float tolerance;       // Early-exit distance in meters (default: 0.002f)
	float weight;          // Overall blend [0..1]

	ChainIkParams() : maxIterations(12), tolerance(0.002f), weight(1.0f) {}
};

// Joint positions are [0 = root, ..., N-1 = effector] in world or model space.
bool solveFabrikChain(
	std::vector<Vec3> &                       jointPositions,
	const std::vector<float> &                boneLengths,
	const Vec3 &                              targetPos,
	const std::vector<ChainJointConstraint> * optionalConstraints,
	const ChainIkParams &                     params);

bool solveCcdChain(
	std::vector<Vec3> &                       jointPositions,
	const Vec3 &                              targetPos,
	const std::vector<ChainJointConstraint> * optionalConstraints,
	const ChainIkParams &                     params);

// ----------------------------------------------------------------------
// 3. Foot IK (pelvis drop + ankle surface-normal alignment)
// ----------------------------------------------------------------------

struct FootGroundHit
{
	bool  hit;
	float groundY;
	Vec3  normal;

	FootGroundHit() : hit(false), groundY(0.0f), normal(0.0f, 1.0f, 0.0f) {}
};

typedef FootGroundHit (*GroundRayCastFn)(
	const Vec3 & rayOrigin,
	float        rayLength,
	void *       userData);

struct FootIkInput
{
	Vec3  pelvisPos;
	Vec3  leftFootPos;
	Vec3  rightFootPos;
	Vec3  leftKneeHint;
	Vec3  rightKneeHint;
	Vec3  leftMidPos;
	Vec3  rightMidPos;
	Vec3  leftHipPos;
	Vec3  rightHipPos;
	float footSoleHeight;     // Vertical offset from ankle joint to ground contact
	float maxPelvisDrop;      // Maximum downward offset (m, default: 0.45f)
	float maxAnkleTiltRad;    // Maximum pitch/roll alignment angle (default: 0.55f)
	float probeHeightAbove;   // Ray start offset above foot (default: 0.65f)
	float probeLength;        // Total downward ray length (default: 1.40f)
	float blendWeight;        // [0..1] (0 while airborne/swimming)
	float smoothTimeSeconds;  // Damping time constant
	float dtSeconds;

	FootIkInput();
};

struct FootIkState
{
	float smoothedPelvisOffset;
	float smoothedLeftFootOffset;
	float smoothedRightFootOffset;
	Vec3  smoothedLeftNormal;
	Vec3  smoothedRightNormal;

	FootIkState();
};

struct FootIkOutput
{
	float pelvisOffsetY;
	Vec3  leftAnkleTarget;
	Vec3  rightAnkleTarget;
	Quat  leftAnkleAlignRot;
	Quat  rightAnkleAlignRot;
	bool  leftGrounded;
	bool  rightGrounded;
};

void solveFootIk(
	const FootIkInput & input,
	GroundRayCastFn     rayCastFn,
	void *              userData,
	FootIkState &       ioState,
	FootIkOutput &      outOutput);

// ----------------------------------------------------------------------
// 4. Procedural Breathing, Locomotion Lean & Secondary Spring-Damper Chains
// ----------------------------------------------------------------------

struct ProceduralPoseInput
{
	float timeSeconds;
	float exertion;           // [0..1] idle=0, sprinting/low-HP=1
	float forwardSpeed;       // m/s
	float lateralSpeed;       // m/s
	float yawAngularVelocity; // rad/s
	float maxLeanRadians;     // Default: 0.22f

	ProceduralPoseInput();
};

struct ProceduralPoseOutput
{
	Quat  pelvisTiltDelta;
	Quat  spineLeanDelta;
	Quat  chestBreathDelta;
	Quat  clavicleBreathDelta;
	float chestExpansionOffset; // Subtle radial/forward breathing displacement (m)
};

ProceduralPoseOutput evaluateProceduralPose(const ProceduralPoseInput & input);

struct SpringChainNode
{
	Vec3  restLocalOffset;    // Offset relative to parent node in model space
	Vec3  currentPos;
	Vec3  velocity;
	float stiffness;          // Spring frequency squared (e.g. 60.0f)
	float damping;            // Damping ratio coefficient (e.g. 10.0f)
	float maxDisplacement;    // Hard stretch clamp (m)
	bool  pinned;             // True for chain root driven directly by skeleton

	SpringChainNode();
};

class SpringDamperChain
{
public:
	SpringDamperChain();

	void reset(const Mat3x4 & anchorTransform);
	void update(
		const Mat3x4 & anchorTransform,
		const Vec3 &   gravity,
		const Vec3 &   windAccel,
		float          dtSeconds,
		float          teleportThreshold);

	std::vector<SpringChainNode> nodes;

private:
	Vec3 m_lastAnchorPos;
	bool m_initialized;
};

// ----------------------------------------------------------------------
// 5. CPU XPBD Cloth Solver (capes, robes, tails, banners)
// ----------------------------------------------------------------------

struct ClothParticle
{
	Vec3  pos;
	Vec3  prevPos;
	Vec3  velocity;
	float invMass;            // 0 = pinned/kinematic vertex
	int   pinBoneIndex;       // >= 0 if pinned to skeleton bone transform
	Vec3  pinLocalOffset;

	ClothParticle()
		: invMass(1.0f), pinBoneIndex(-1) {}
};

struct ClothDistanceConstraint
{
	uint32_t a;
	uint32_t b;
	float    restLength;
	float    compliance;      // 0 = infinitely stiff, >0 = elastic (m^2/N)

	ClothDistanceConstraint() : a(0), b(0), restLength(0.0f), compliance(0.0f) {}
	ClothDistanceConstraint(uint32_t ia, uint32_t ib, float restLen, float comp)
		: a(ia), b(ib), restLength(restLen), compliance(comp) {}
};

struct ClothSphereCollider
{
	Vec3  center;
	float radius;

	ClothSphereCollider() : radius(0.1f) {}
	ClothSphereCollider(const Vec3 & c, float r) : center(c), radius(r) {}
};

struct ClothSimParams
{
	Vec3  gravity;                // Default: (0, -9.81, 0)
	Vec3  windAccel;              // World wind acceleration
	float windTurbulence;         // Sinusoidal gust amplitude
	float damping;                // [0..1] per-step velocity damping (default: 0.03f)
	int   substeps;               // XPBD substeps per frame (default: 3)
	int   constraintIterations;   // Gauss-Seidel passes per substep (default: 2)
	float maxSubstepDt;           // Safety clamp (default: 1/60 s)
	float teleportThreshold;      // Snap particles if anchor jumps farther (default: 3.0f)

	ClothSimParams();
};

class XpbdClothSolver
{
public:
	XpbdClothSolver();

	void clear();
	void buildGrid(
		int          cols,
		int          rows,
		float        width,
		float        height,
		const Vec3 & origin,
		int          pinBoneIndex,
		float        stretchCompliance,
		float        bendCompliance);

	void snapToPins(const std::vector<Mat3x4> & boneWorldTransforms);

	void step(
		const std::vector<Mat3x4> &              boneWorldTransforms,
		const std::vector<ClothSphereCollider> & colliders,
		const ClothSimParams &                   params,
		float                                    timeSeconds,
		float                                    dtSeconds);

	std::vector<ClothParticle>           particles;
	std::vector<ClothDistanceConstraint> constraints;

private:
	Vec3               m_lastPinRefPos;
	bool               m_hasPinRef;
	std::vector<float> m_lambdaScratch;
};

// ----------------------------------------------------------------------
// 6. Dynamic TAG_BLTS Morph Target Blending Helper
// Matches SWG SkeletalMeshGeneratorTemplate::BlendTarget sparse deltas
// ----------------------------------------------------------------------

struct MorphDelta
{
	uint32_t vertexIndex;
	Vec3     delta;

	MorphDelta() : vertexIndex(0) {}
	MorphDelta(uint32_t idx, const Vec3 & d) : vertexIndex(idx), delta(d) {}
};

struct BlendTargetDesc
{
	std::string             customizationPath; // e.g. "/shared_owner/blend_cheek_puff"
	std::vector<MorphDelta> positionDeltas;
	std::vector<MorphDelta> normalDeltas;
};

struct MorphBlendStats
{
	uint32_t targetsApplied;
	uint32_t positionDeltasAccumulated;
	uint32_t normalDeltasAccumulated;
	uint32_t minDirtyVertex;
	uint32_t maxDirtyVertex;
};

MorphBlendStats applyTagBltsMorphs(
	const Vec3 *                         basePositions,
	const Vec3 *                         baseNormals,
	uint32_t                             vertexCount,
	const std::vector<BlendTargetDesc> & targets,
	const std::vector<float> &           weights,
	bool                                 clampWeightsZeroOne,
	Vec3 *                               outPositions,
	Vec3 *                               outNormals);

// ----------------------------------------------------------------------
// 7. Cosmetic Death Ragdoll Adapter Interface (Jolt / Bullet pluggable)
//
// IMPORTANT INVARIANT: Ragdoll physics is strictly client-side cosmetic!
// It drives visual bone transforms ONLY and MUST NEVER modify the
// authoritative SWG Object collision capsule or server-replicated transform.
// ----------------------------------------------------------------------

enum RagdollBackendType
{
	RBT_none = 0,
	RBT_jolt,
	RBT_bullet,
	RBT_custom
};

struct RagdollBodyDesc
{
	int32_t boneIndex;
	int32_t parentBoneIndex;  // -1 for root/pelvis
	float   capsuleRadius;
	float   capsuleHalfHeight;
	float   massKg;
	Mat3x4  initialWorldTransform;
	Vec3    initialLinearVelocity;

	RagdollBodyDesc();
};

struct RagdollJointLimit
{
	int32_t childBoneIndex;
	float   twistLimitRad;
	float   swing1LimitRad;
	float   swing2LimitRad;

	RagdollJointLimit()
		: childBoneIndex(-1), twistLimitRad(0.5f), swing1LimitRad(0.7f), swing2LimitRad(0.7f) {}
};

typedef uint64_t RagdollInstanceHandle;
static const RagdollInstanceHandle INVALID_RAGDOLL_HANDLE = 0u;

class IRagdollPhysicsAdapter
{
public:
	virtual ~IRagdollPhysicsAdapter() {}

	virtual RagdollBackendType getBackendType() const = 0;

	virtual RagdollInstanceHandle createRagdoll(
		const std::vector<RagdollBodyDesc> &   bodies,
		const std::vector<RagdollJointLimit> & limits) = 0;

	virtual void applyImpulse(
		RagdollInstanceHandle handle,
		int32_t               boneIndex,
		const Vec3 &          worldImpulse,
		const Vec3 &          worldHitPoint) = 0;

	virtual void step(float dtSeconds) = 0;

	virtual bool readBoneTransforms(
		RagdollInstanceHandle  handle,
		std::vector<Mat3x4> &  outWorldTransforms) const = 0;

	virtual void destroyRagdoll(RagdollInstanceHandle handle) = 0;
};

// Safe default adapter when Jolt/Bullet DLL is not attached.
class NullRagdollAdapter : public IRagdollPhysicsAdapter
{
public:
	virtual RagdollBackendType getBackendType() const { return RBT_none; }
	virtual RagdollInstanceHandle createRagdoll(
		const std::vector<RagdollBodyDesc> &,
		const std::vector<RagdollJointLimit> &) { return INVALID_RAGDOLL_HANDLE; }
	virtual void applyImpulse(RagdollInstanceHandle, int32_t, const Vec3 &, const Vec3 &) {}
	virtual void step(float) {}
	virtual bool readBoneTransforms(RagdollInstanceHandle, std::vector<Mat3x4> &) const { return false; }
	virtual void destroyRagdoll(RagdollInstanceHandle) {}
};

} // namespace anim
} // namespace nextgen
} // namespace swg

#endif // INCLUDED_SkeletonNextGenSolver_H
