// ======================================================================
//
// DecorGizmoMath.h
//
// Self-contained math + undo helpers for the SWG Decoration Mode gizmo.
// No SWG headers. Compatible with Visual Studio 2013 (v120, C++11 subset):
// no constexpr, no noexcept, no C++14 features.
//
// Conventions (match the SWG client):
//   * Y is up, Z is "forward" (yaw 0 faces +Z), X is right.
//   * Angles passed to the public API are in DEGREES unless the name says
//     otherwise.
//   * Ring rotation deltas are measured with the right-hand rule about the
//     supplied axis. Rotating about +Y by +90 takes +Z to +X, which is the
//     same direction as a positive SWG yaw, so a +Y ring delta can be added
//     to yaw directly. Verify pitch/roll signs in-game and negate if needed.
//
// ======================================================================

#ifndef INCLUDED_DecorGizmoMath_H
#define INCLUDED_DecorGizmoMath_H

#include <vector>

namespace DecorGizmo
{
	// ------------------------------------------------------------------
	// Basic vector type

	struct Vec3
	{
		float x;
		float y;
		float z;

		Vec3() : x(0.0f), y(0.0f), z(0.0f) {}
		Vec3(float px, float py, float pz) : x(px), y(py), z(pz) {}

		Vec3 operator+(const Vec3 & o) const { return Vec3(x + o.x, y + o.y, z + o.z); }
		Vec3 operator-(const Vec3 & o) const { return Vec3(x - o.x, y - o.y, z - o.z); }
		Vec3 operator*(float s) const        { return Vec3(x * s, y * s, z * s); }
		Vec3 operator-() const               { return Vec3(-x, -y, -z); }
	};

	float dot(const Vec3 & a, const Vec3 & b);
	Vec3  cross(const Vec3 & a, const Vec3 & b);
	float length(const Vec3 & v);
	// Returns the zero vector if v is (nearly) zero length.
	Vec3  normalize(const Vec3 & v);

	struct Ray
	{
		Vec3 origin;
		Vec3 direction; // need not be normalized

		Ray() {}
		Ray(const Vec3 & o, const Vec3 & d) : origin(o), direction(d) {}
	};

	extern const float PI;
	float degToRad(float degrees);
	float radToDeg(float radians);

	// Wraps to (-180, 180].
	float wrapAngleDegrees(float degrees);
	// Wraps to [0, 360).
	float normalizeAngleDegrees360(float degrees);

	// ------------------------------------------------------------------
	// 1. Axis-arrow translation

	// Parameter t of the point on the axis line (axisOrigin + t * normalize(axisDir))
	// that is closest to the ray. Returns false if the ray is (nearly) parallel to
	// the axis or the axis direction is degenerate - keep the last good value.
	bool closestAxisParam(const Ray & ray, const Vec3 & axisOrigin, const Vec3 & axisDir, float & outT);

	// World-space translation produced by dragging an axis arrow from the mouse
	// ray at drag start to the current mouse ray. axisOrigin is the object's
	// position at drag start. Returns false (outDelta untouched) when either ray
	// is parallel to the axis.
	bool axisDragDelta(const Ray & startRay, const Ray & currentRay, const Vec3 & axisOrigin, const Vec3 & axisDir, Vec3 & outDelta);

	// ------------------------------------------------------------------
	// 2. Rotation-ring dragging

	// Intersect a ray with the plane through planePoint with the given normal.
	// Only hits in front of the ray origin count.
	bool rayPlaneIntersect(const Ray & ray, const Vec3 & planePoint, const Vec3 & planeNormal, Vec3 & outHit);

	// Angle (degrees, (-180, 180]) of point p around the ring axis, measured in
	// a stable basis perpendicular to the axis.
	float angleAroundAxis(const Vec3 & p, const Vec3 & center, const Vec3 & axis);

	// Signed angle delta (degrees, (-180, 180]) between where the start ray and
	// the current ray hit the ring plane. For drags that can exceed 180 degrees,
	// call this frame-to-frame (previous ray -> current ray) and accumulate.
	bool ringDragAngleDelta(const Ray & startRay, const Ray & currentRay, const Vec3 & center, const Vec3 & axis, float & outDeltaDegrees);

	// ------------------------------------------------------------------
	// 3. Step quantization and angle snapping

	extern const float MIN_MOVE_STEP; // 0.01 m
	extern const float MAX_MOVE_STEP; // 1.0 m

	float clampMoveStep(float step);

	// Rounds value to the nearest multiple of step. step <= 0 returns value.
	float quantize(float value, float step);
	Vec3  quantize(const Vec3 & v, float step);

	// Snaps an angle (degrees) to the nearest multiple of snapDegrees.
	// snapDegrees <= 0 means "Off" and returns the angle unchanged.
	float snapAngleDegrees(float degrees, float snapDegrees);

	// Rotation-snap slider presets: Off / 5 / 15 / 45 / 90.
	int   getRotationSnapPresetCount();
	float getRotationSnapPresetDegrees(int index); // index is clamped
	int   findRotationSnapPresetIndex(float snapDegrees); // nearest preset

	// Applies an accumulated raw drag to a base value and snaps the *result*,
	// so the object lands on absolute grid values rather than drifting.
	float applySnappedAngle(float baseDegrees, float rawAccumulatedDeltaDegrees, float snapDegrees);
	float applySnappedMove(float baseValue, float rawAccumulatedDelta, float step);

	// ------------------------------------------------------------------
	// 4. Orbit camera

	struct OrbitCamera
	{
		Vec3 position;   // camera eye
		Vec3 lookTarget; // point the camera looks at
		Vec3 forward;    // normalized look direction
	};

	extern const float ORBIT_MIN_PITCH;  // -89 degrees
	extern const float ORBIT_MAX_PITCH;  //  89 degrees
	extern const float ORBIT_MIN_RADIUS; //  0.25 m

	// yawDegrees: heading the camera looks toward (0 = +Z, 90 = +X).
	// pitchDegrees: positive raises the camera above the target, looking down.
	// Pitch and radius are clamped to the limits above.
	OrbitCamera computeOrbitCamera(float yawDegrees, float pitchDegrees, float radius, const Vec3 & target);

	// ------------------------------------------------------------------
	// 5. Undo / redo

	struct DecorTransform
	{
		// SWG NetworkId values are signed 64-bit.
		long long networkId;
		long long cellId; // 0 = world / no cell
		float x;
		float y;
		float z;
		float yaw;
		float pitch;
		float roll;

		DecorTransform();
		DecorTransform(long long oid, long long cell, float px, float py, float pz, float pyaw, float ppitch, float proll);

		bool operator==(const DecorTransform & o) const;
		bool operator!=(const DecorTransform & o) const { return !(*this == o); }
	};

	// Each entry records one completed edit as a before/after pair:
	// undo() hands back the "before" snapshot to apply, redo() the "after".
	class DecorUndoStack
	{
	public:
		explicit DecorUndoStack(size_t maxEntries = 64);

		// Records an edit. Discards any redo history. Ignored if before == after.
		void push(const DecorTransform & before, const DecorTransform & after);

		bool undo(DecorTransform & outToApply);
		bool redo(DecorTransform & outToApply);
		void clear();

		bool   canUndo() const;
		bool   canRedo() const;
		size_t size() const;       // total stored edits
		size_t undoCount() const;  // edits that can be undone

	private:
		struct Entry
		{
			DecorTransform before;
			DecorTransform after;
		};

		std::vector<Entry> m_entries;
		size_t             m_cursor; // number of applied (undoable) entries
		size_t             m_maxEntries;
	};
}

#endif
