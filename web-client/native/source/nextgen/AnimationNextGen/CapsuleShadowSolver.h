// ======================================================================
//
// CapsuleShadowSolver.h
//
// CPU-only character capsule shadow solver for SWG Next-Gen (Wave 5.2 #2):
//   - Fixed-capacity bone capsule array (<= 16 capsules per character:
//     pelvis, torso, head, upper/lower arms & legs, plus 5 species slots)
//   - Analytical spherical-cap directional cone occlusion
//   - Ground-plane soft contact shadow projection helper
//   - Disabled-by-default kill switch (enabled = false -> exact 1.0f identity)
//   - Full NaN / Inf / zero-length bone sanitization
//   - Zero steady-state (and zero total) heap allocations
//
// Strict VS2013 Update 5 (v120) / C++11 compliant. Zero GPU usage,
// zero external SDKs. Reuses swg::nextgen::anim::Vec3 from
// SkeletonNextGenSolver.h without modifying it.
//
// ======================================================================

#ifndef INCLUDED_CapsuleShadowSolver_H
#define INCLUDED_CapsuleShadowSolver_H

#include "SkeletonNextGenSolver.h"

#include <stddef.h>
#include <stdint.h>

namespace swg
{
namespace nextgen
{
namespace anim
{

// ----------------------------------------------------------------------
// Constants & anatomical slot indices
// ----------------------------------------------------------------------

static const size_t kMaxBoneCapsules = 16;

enum CapsuleBoneSlot
{
	kCapsuleSlotPelvis = 0,
	kCapsuleSlotTorso,
	kCapsuleSlotHead,
	kCapsuleSlotLeftUpperArm,
	kCapsuleSlotLeftLowerArm,
	kCapsuleSlotRightUpperArm,
	kCapsuleSlotRightLowerArm,
	kCapsuleSlotLeftUpperLeg,
	kCapsuleSlotLeftLowerLeg,
	kCapsuleSlotRightUpperLeg,
	kCapsuleSlotRightLowerLeg,
	kCapsuleSlotCountStandard = 11
};

// ----------------------------------------------------------------------
// Bone capsule & fixed-capacity character capsule set
// ----------------------------------------------------------------------

struct BoneCapsule
{
	Vec3     a;        // World-space start endpoint
	Vec3     b;        // World-space end endpoint
	float    radius;   // Capsule radius in meters (sanitized >= 0)
	uint8_t  slot;     // CapsuleBoneSlot or custom species slot [0..255]
	uint8_t  active;   // 0 = ignored, non-zero = active
	uint16_t reserved; // Explicit padding

	BoneCapsule();
	BoneCapsule(const Vec3 & ia, const Vec3 & ib, float iradius, uint8_t islot = 0, uint8_t iactive = 1);
};

struct CharacterCapsuleSet
{
	BoneCapsule capsules[kMaxBoneCapsules];
	size_t      count;
	bool        enabled; // Kill switch: defaults to false (exact 1.0f unoccluded)

	CharacterCapsuleSet();

	void   clear();
	bool   setCapsule(size_t index, const Vec3 & a, const Vec3 & b, float radius, uint8_t slot = 0, bool active = true);
	bool   addCapsule(const Vec3 & a, const Vec3 & b, float radius, uint8_t slot = 0);
	size_t sanitize(); // Sanitizes capsules in place; returns count of valid active capsules
};

// ----------------------------------------------------------------------
// Configuration & ground-plane contact shadow ellipse
// ----------------------------------------------------------------------

struct CapsuleShadowConfig
{
	bool  enabled;       // Kill switch: defaults to false (exact 1.0f unoccluded)
	float coneAngleRad;  // Directional light cone half-angle in radians (default: 0.25f)
	float strength;      // Occlusion blend strength [0..1] (default: 1.0f)
	float minVisibility; // Floor visibility clamp [0..1] (default: 0.0f)
	float maxDistance;   // Fade cutoff distance from capsule set in meters (default: 6.0f; <= 0 disables)
	float selfBias;      // Surface normal offset bias in meters (default: 0.005f)

	CapsuleShadowConfig();
};

struct GroundContactShadow
{
	Vec3  center;      // Projected ellipse center on ground plane
	Vec3  majorAxis;   // Unit tangent vector along major axis (in ground plane)
	Vec3  minorAxis;   // Unit tangent vector along minor axis (in ground plane)
	float majorRadius; // Half-extent along major axis (m)
	float minorRadius; // Half-extent along minor axis (m)
	float opacity;     // Soft contact shadow opacity [0..1] (0 when disabled/invalid)
	bool  valid;       // True when ellipse projection is usable

	GroundContactShadow();
};

// ----------------------------------------------------------------------
// Analytical spherical-cap directional cone occlusion
// ----------------------------------------------------------------------

// Exact spherical-cap intersection area ratio for a single sphere occluder
// centered at direction offset `toCenter` with radius `radius`, tested
// against a directional cone (lightDir, coneAngleRad).
// Returns occlusion in [0..1] (0 = disjoint, 1 = light cone fully occluded).
float computeSphereCapOcclusion(
	const Vec3 & toCenter,
	float        radius,
	const Vec3 & normal,
	const Vec3 & lightDir,
	float        coneAngleRad);

// Computes directional visibility in [0..1] (1.0f = unoccluded, 0.0f = fully occluded)
// at shading `point` with surface `normal`, unit-normalized `lightDir` (pointing
// toward the light), and directional cone half-angle `coneAngleRad` across
// `capsules[0..min(count, kMaxBoneCapsules)-1]`.
// Handles NaN/Inf, zero-length bones (treated as spheres), and zero/negative radii.
float computeCapsuleOcclusion(
	const Vec3 &        point,
	const Vec3 &        normal,
	const Vec3 &        lightDir,
	float               coneAngleRad,
	const BoneCapsule * capsules,
	size_t              count);

// Kill-switch and config aware wrapper for a CharacterCapsuleSet.
// When !config.enabled || !capsules.enabled, returns exact 1.0f.
float computeCharacterCapsuleOcclusion(
	const Vec3 &                point,
	const Vec3 &                normal,
	const Vec3 &                lightDir,
	const CharacterCapsuleSet & capsules,
	const CapsuleShadowConfig & config);

// ----------------------------------------------------------------------
// Ground-plane soft contact shadow projection helpers
// ----------------------------------------------------------------------

// Projects a single bone capsule along -lightDir onto plane (groundPoint, groundNormal).
GroundContactShadow computeCapsuleGroundShadow(
	const BoneCapsule & capsule,
	const Vec3 &        groundPoint,
	const Vec3 &        groundNormal,
	const Vec3 &        lightDir,
	float               maxHeight = 2.5f);

// Projects an enabled CharacterCapsuleSet onto plane (groundPoint, groundNormal)
// and returns the aggregate bounding soft contact shadow ellipse.
// When !capsules.enabled, returns invalid GroundContactShadow with opacity = 0.0f.
GroundContactShadow computeCharacterGroundShadow(
	const CharacterCapsuleSet & capsules,
	const Vec3 &                groundPoint,
	const Vec3 &                groundNormal,
	const Vec3 &                lightDir,
	float                       maxHeight = 2.5f);

// Evaluates soft ground-plane contact shadow visibility in [0..1] at `point`
// (1.0f = unoccluded, 0.0f = full contact shadow) by projecting capsules onto
// the local ground plane defined by (point, groundNormal).
float evaluateGroundContactShadow(
	const Vec3 &        point,
	const Vec3 &        groundNormal,
	const Vec3 &        lightDir,
	const BoneCapsule * capsules,
	size_t              count,
	float               softness = 0.25f,
	float               maxHeight = 2.5f);

// Kill-switch aware ground contact shadow evaluator for a CharacterCapsuleSet.
// When !config.enabled || !capsules.enabled, returns exact 1.0f.
float evaluateCharacterGroundContactShadow(
	const Vec3 &                point,
	const Vec3 &                groundNormal,
	const Vec3 &                lightDir,
	const CharacterCapsuleSet & capsules,
	const CapsuleShadowConfig & config,
	float                       softness = 0.25f,
	float                       maxHeight = 2.5f);

} // namespace anim
} // namespace nextgen
} // namespace swg

#endif // INCLUDED_CapsuleShadowSolver_H
