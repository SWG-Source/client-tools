#pragma once

class Appearance;
class Object;
namespace DPVS { class Object; }

#if defined(SWG_VISIBILITY_COMPARE)
namespace VisibilityProbe { enum class ParentReason; enum class RoomDetail; struct Matrix; struct Frame; }
#endif

namespace SceneVisibility
{
	enum class CoverageKind { NonStatic, Protected, Unstable, Direct, Detail };
	constexpr CoverageKind coverageOwner(bool direct, bool linked, bool stable)
	{
		return direct && !linked ? CoverageKind::Direct :
			(!direct && linked && stable ? CoverageKind::Detail : CoverageKind::Unstable);
	}
	constexpr bool skipCoverage(CoverageKind kind)
	{
		return kind == CoverageKind::Direct || kind == CoverageKind::Detail;
	}
	CoverageKind classifyCoverage(Appearance const &appearance, DPVS::Object const &child,
		DPVS::Object const *parent);

	// Children belong to their appearances. Never retain or release these handles.
	void setChildEnabled(DPVS::Object *child, bool enabled);
	bool childEnabled(DPVS::Object const &child);

#if defined(SWG_VISIBILITY_COMPARE)
	bool linkedTo(DPVS::Object const &child, DPVS::Object const *root);
	void comparisonPose(Object const &owner, VisibilityProbe::Matrix &pose);
	bool acceptsParent(DPVS::Object const &child, Appearance const &root, VisibilityProbe::ParentReason &reason);
	VisibilityProbe::RoomDetail inspectRoomParent(DPVS::Object const &child, DPVS::Object const *expected,
		Appearance const &appearance, Appearance const &root, Object const &owner);
	bool canExcludeRoomMesh(DPVS::Object const &child, DPVS::Object const *root,
		Appearance const &mesh, Appearance const &detail, Object const &owner);
	void excludeRoomMesh(DPVS::Object &child);
	bool restoreRoomMesh(DPVS::Object &child);
	void inspectMissingParent(VisibilityProbe::Frame *frame, DPVS::Object const *child, DPVS::Object const *expected,
		Appearance const *appearance, Appearance const *root, Object const *owner, bool levelZero, bool stable);
#endif
}
