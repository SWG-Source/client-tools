// ======================================================================
//
// AnimNextGenWire.h
//
// Standalone Wave 3 wire-up header connecting clientSkeletalAnimation
// (Skeleton.cpp, SoftwareBlendSkeletalShaderPrimitive.cpp,
// SkeletalAppearance2.cpp) and clientGame (CreatureController.cpp) to
// swg::nextgen::anim::SkeletonNextGenSolver.
//
// Strict VS2013 (v120) / C++11 compatible. Zero external dependencies.
// Do NOT alter existing live engine files until Wave 1 merges; see
// anim_wave3.diff and AnimWireGuide.md for exact line-verified hooks.
//
// ======================================================================

#ifndef INCLUDED_AnimNextGenWire_H
#define INCLUDED_AnimNextGenWire_H

#include "../AnimationNextGen/SkeletonNextGenSolver.h"
#include <vector>
#include <stdint.h>

namespace swg
{
namespace nextgen
{
namespace wave3
{

struct AnimWireConfig
{
	bool  enableFootIk;
	bool  enableProceduralPose;
	bool  enableXpbdCloth;
	bool  enableDynamicTagBltsMorphs;
	bool  enableCosmeticDeathRagdoll;
	float footIkBlendWeight;
	float clothMaxWindAccel;
	float ragdollDefaultImpulse;

	AnimWireConfig()
		: enableFootIk(true)
		, enableProceduralPose(true)
		, enableXpbdCloth(false)
		, enableDynamicTagBltsMorphs(true)
		, enableCosmeticDeathRagdoll(false)
		, footIkBlendWeight(1.0f)
		, clothMaxWindAccel(4.5f)
		, ragdollDefaultImpulse(18.0f)
	{
	}
};

// Lightweight per-character runtime state owned by Wave 3 bridge map
// keyed on Object NetworkId value (avoids bloating SkeletalAppearance2 ABI).
struct CharacterAnimNextGenState
{
	uint64_t                    entityId;
	anim::FootIkState           footIkState;
	anim::XpbdClothSolver       clothSolver;
	anim::ClothSimParams        clothParams;
	anim::RagdollInstanceHandle ragdollHandle;
	bool                        ragdollActive;
	float                       accumulatedTimeSec;
	std::vector<float>          dynamicMorphWeights;

	CharacterAnimNextGenState()
		: entityId(0u)
		, ragdollHandle(anim::INVALID_RAGDOLL_HANDLE)
		, ragdollActive(false)
		, accumulatedTimeSec(0.0f)
	{
	}
};

// Helper for dynamic TAG_BLTS sparse morph blending inside
// SoftwareBlendSkeletalShaderPrimitive::skinData() (lines 1380-1460)
// without mutating shared template vertex arrays.
inline anim::MorphBlendStats evaluateDynamicMorphs(
	const anim::Vec3 *                         basePositions,
	const anim::Vec3 *                         baseNormals,
	uint32_t                                   vertexCount,
	const std::vector<anim::BlendTargetDesc> & targets,
	const std::vector<float> &                 weights,
	std::vector<anim::Vec3> &                  scratchPositions,
	std::vector<anim::Vec3> &                  scratchNormals)
{
	scratchPositions.resize(vertexCount);
	scratchNormals.resize(vertexCount);
	return anim::applyTagBltsMorphs(
		basePositions,
		baseNormals,
		vertexCount,
		targets,
		weights,
		true,
		vertexCount > 0 ? &scratchPositions[0] : 0,
		vertexCount > 0 ? &scratchNormals[0] : 0);
}

// Helper for triggering cosmetic-only death ragdoll when CreatureController
// observes Postures::Dead (CreatureController.cpp:546,763).
// INVARIANT: NEVER mutates authoritative SWG Object collision capsule or
// server-replicated transform.
inline anim::RagdollInstanceHandle beginCosmeticDeathRagdoll(
	anim::IRagdollPhysicsAdapter &           adapter,
	const std::vector<anim::RagdollBodyDesc> &   bodies,
	const std::vector<anim::RagdollJointLimit> & limits,
	int32_t                                  hitBoneIndex,
	const anim::Vec3 &                       hitImpulseWorld,
	const anim::Vec3 &                       hitPointWorld)
{
	anim::RagdollInstanceHandle const handle = adapter.createRagdoll(bodies, limits);
	if (handle != anim::INVALID_RAGDOLL_HANDLE)
		adapter.applyImpulse(handle, hitBoneIndex, hitImpulseWorld, hitPointWorld);
	return handle;
}

// Global coordinator holding config + pluggable ragdoll backend (defaults to NullRagdollAdapter).
class AnimNextGenWireBridge
{
public:
	static AnimNextGenWireBridge & instance()
	{
		static AnimNextGenWireBridge s_instance;
		return s_instance;
	}

	AnimWireConfig & getConfig() { return m_config; }
	const AnimWireConfig & getConfig() const { return m_config; }

	void setRagdollAdapter(anim::IRagdollPhysicsAdapter * adapter)
	{
		m_ragdollAdapter = adapter ? adapter : &m_nullAdapter;
	}

	anim::IRagdollPhysicsAdapter & getRagdollAdapter()
	{
		return *m_ragdollAdapter;
	}

	const anim::IRagdollPhysicsAdapter & getRagdollAdapter() const
	{
		return *m_ragdollAdapter;
	}

private:
	AnimNextGenWireBridge()
		: m_ragdollAdapter(&m_nullAdapter)
	{
	}

	AnimNextGenWireBridge(const AnimNextGenWireBridge &);
	AnimNextGenWireBridge & operator=(const AnimNextGenWireBridge &);

	AnimWireConfig               m_config;
	anim::NullRagdollAdapter     m_nullAdapter;
	anim::IRagdollPhysicsAdapter * m_ragdollAdapter;
};

} // namespace wave3
} // namespace nextgen
} // namespace swg

#endif // INCLUDED_AnimNextGenWire_H
