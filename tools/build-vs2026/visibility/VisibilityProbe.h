#pragma once

// POD boundary between clientGraphics and the optional standalone comparator.
// Identity tokens are never dereferenced. Only the opt-in static and room trials can veto a mesh submission.
namespace VisibilityProbe
{
	bool useAuxiliaryWearables();
	void recordAuxiliaryWearable(bool worn, bool inWorld);
	struct Frame;
	struct Point { float x, y, z; };
	struct Matrix { float m[4][4]; };
	struct CellPose { Matrix stored, expected; bool sameCell; bool attached; bool primary; bool worn; bool receivesUpdates; };
	enum class WritePath { Registration, Cell, Transform };
	void recordWrite(void const *instance, void const *owner, void const *matrix, WritePath path);
	void forgetWrite(void const *instance);
	struct Projection { float left, bottom, right, top, nearZ; int viewportWidth, viewportHeight; };

	Frame *begin(void const *origin, bool interior, Projection projection, unsigned frameNumber = 0);
	void beginWorldScan(Frame *, int total, int scanned);
	void worldOwner(Frame *, void const *owner, Point center, float radius, float farZ);
	// Object::setParentCell attaches indoor residents to the cell owner as
	// non-children. Equipment and other nested attachments are not room props.
	constexpr bool roomPropAttachment(void const *parent, void const *cellOwner, bool child)
	{
		return !child && (!parent || parent == cellOwner);
	}

	bool beginRooms(Frame *);
	void const *roomKey(Frame const *, unsigned index);
	bool hasRoom(Frame const *, void const *cell);
	void roomOwner(Frame *, void const *cell, void const *owner, Point center, float radius, float farZ, bool shell);
	void finishRooms(Frame *, bool truncated);
	constexpr unsigned roomBatchLimit = 3;
	enum class RoomAction { Ignore, Control, Exclude };
	void const *roomCandidate(Frame const *, unsigned index);
	RoomAction roomQueryAction(Frame *, void const *owner, void const *child, Point center, float radius);
	void roomQueryRestored(Frame *, bool restored);
	void const *nextCell(Frame *);
	void portal(Frame *, void const *target, Point const *points, unsigned count, bool closed);
	void reportCell(Frame *, void const *cell);
	void reportObject(Frame *, void const *cell, Matrix const &toCamera, Point center, float radius, bool unbounded = false, bool hasWrite = false,
		char const *appearanceClass = "Unknown", void const *instance = nullptr, bool skeletal = false,
		Matrix const *engine = nullptr, Matrix const *notified = nullptr, CellPose const *pose = nullptr, void const *owner = nullptr,
		bool visibilityParent = false);
	// Submit any occluder immediately after its reportObject, before the next instance.
	bool requestTerrain(Frame *, void const *cell);
	void occluder(Frame *, void const *cell, Matrix const &toCamera,
		void const *vertices, unsigned vertexCount, int const *indices, unsigned indexCount, bool terrain = false);
	bool parentFirstEnabled();
	void recordInitialLink(bool linked);
	bool staticTrialEnabled();
	enum class MeshKind { Direct, CurrentDetail, Fade, NonStatic, Attached, Portal, Moving, Children, Template, OtherDetail,
		Controller, Uninitialized, MissingHistory, RecentWrite, PoseChanged, NonClient,
		AwaitingRepeat, DetailParent, DetailWrite, DetailLevel, Count };
	enum class ParentReason { Missing, NoRoot, OtherRoot, Cell, Nested, Writer, Unbounded, Count };
	constexpr MeshKind parentKind(ParentReason reason)
	{
		return reason == ParentReason::Writer || reason == ParentReason::Unbounded
			? MeshKind::DetailWrite : MeshKind::DetailParent;
	}
	void inspectMissingParent(Frame *, void const *instance, bool levelZero, bool stableLevel,
		bool owned, bool sameCell, bool safeRoot);
	MeshKind rejectParent(Frame *, ParentReason reason, bool currentChild);
	MeshKind checkStaticHistory(Frame *, void const *instance, void const *owner, Matrix const &pose, bool cached);
	enum class RoomDetail { Other, Changing, Unlinked, Writer, Unsafe, Current, Count };
	bool roomScanActive(Frame const *);
	bool skipRoomDraw(Frame *, void const *instance, void const *owner, void const *cell, bool primary, bool children, RoomDetail detail = RoomDetail::Other);
	bool skipStaticDraw(Frame *, void const *instance, MeshKind kind = MeshKind::Direct);
	void finish(Frame *);
}
