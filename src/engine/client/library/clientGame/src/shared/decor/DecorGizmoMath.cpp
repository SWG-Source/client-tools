// ======================================================================
//
// DecorGizmoMath.cpp
//
// See DecorGizmoMath.h for conventions. VS2013-compatible.
//
// ======================================================================

#ifndef DECOR_GIZMO_STANDALONE
#include "clientGame/FirstClientGame.h"
#include "clientGame/DecorGizmoMath.h"
#else
#include "DecorGizmoMath.h"
#endif

#include <cmath>

namespace DecorGizmo
{
	// ------------------------------------------------------------------

	const float PI               = 3.14159265358979323846f;
	const float MIN_MOVE_STEP    = 0.01f;
	const float MAX_MOVE_STEP    = 1.0f;
	const float ORBIT_MIN_PITCH  = -89.0f;
	const float ORBIT_MAX_PITCH  = 89.0f;
	const float ORBIT_MIN_RADIUS = 0.25f;

	namespace
	{
		const float EPSILON          = 1.0e-6f;
		// Below this |sin| between ray and axis the drag is treated as parallel.
		const float PARALLEL_EPSILON = 1.0e-4f;

		const float s_rotationSnapPresets[] = { 0.0f, 5.0f, 15.0f, 45.0f, 90.0f };
		const int   s_rotationSnapPresetCount = static_cast<int>(sizeof(s_rotationSnapPresets) / sizeof(s_rotationSnapPresets[0]));

		float clampFloat(float v, float lo, float hi)
		{
			return v < lo ? lo : (v > hi ? hi : v);
		}

		// Two unit vectors u, v perpendicular to n with cross(u, v) == n.
		void buildPerpendicularBasis(const Vec3 & n, Vec3 & u, Vec3 & v)
		{
			const Vec3 helper = (std::fabs(n.y) < 0.99f) ? Vec3(0.0f, 1.0f, 0.0f) : Vec3(1.0f, 0.0f, 0.0f);
			u = normalize(cross(helper, n));
			v = cross(n, u);
		}
	}

	// ------------------------------------------------------------------

	float dot(const Vec3 & a, const Vec3 & b)
	{
		return a.x * b.x + a.y * b.y + a.z * b.z;
	}

	Vec3 cross(const Vec3 & a, const Vec3 & b)
	{
		return Vec3(a.y * b.z - a.z * b.y,
		            a.z * b.x - a.x * b.z,
		            a.x * b.y - a.y * b.x);
	}

	float length(const Vec3 & v)
	{
		return std::sqrt(dot(v, v));
	}

	Vec3 normalize(const Vec3 & v)
	{
		const float len = length(v);
		if (len < EPSILON)
			return Vec3();
		return v * (1.0f / len);
	}

	float degToRad(float degrees)
	{
		return degrees * (PI / 180.0f);
	}

	float radToDeg(float radians)
	{
		return radians * (180.0f / PI);
	}

	float wrapAngleDegrees(float degrees)
	{
		float a = std::fmod(degrees, 360.0f);
		if (a <= -180.0f)
			a += 360.0f;
		else if (a > 180.0f)
			a -= 360.0f;
		return a;
	}

	float normalizeAngleDegrees360(float degrees)
	{
		float a = std::fmod(degrees, 360.0f);
		if (a < 0.0f)
			a += 360.0f;
		if (a >= 360.0f) // guards -0.000001 + 360 rounding to 360
			a = 0.0f;
		return a;
	}

	// ==================================================================
	// 1. Axis-arrow translation

	bool closestAxisParam(const Ray & ray, const Vec3 & axisOrigin, const Vec3 & axisDir, float & outT)
	{
		const Vec3 a = normalize(axisDir);
		const Vec3 d = normalize(ray.direction);
		if (dot(a, a) < 0.5f || dot(d, d) < 0.5f)
			return false;

		// Closest points between line P(s) = axisOrigin + s*a and Q(u) = ray.origin + u*d.
		const Vec3  w0    = axisOrigin - ray.origin;
		const float b     = dot(a, d);
		const float dd    = dot(a, w0);
		const float e     = dot(d, w0);
		const float denom = 1.0f - b * b; // |a| = |d| = 1, so this is sin^2 of the angle

		if (denom < PARALLEL_EPSILON * PARALLEL_EPSILON)
			return false;

		outT = (b * e - dd) / denom;
		return true;
	}

	bool axisDragDelta(const Ray & startRay, const Ray & currentRay, const Vec3 & axisOrigin, const Vec3 & axisDir, Vec3 & outDelta)
	{
		float t0 = 0.0f;
		float t1 = 0.0f;
		if (!closestAxisParam(startRay, axisOrigin, axisDir, t0))
			return false;
		if (!closestAxisParam(currentRay, axisOrigin, axisDir, t1))
			return false;

		outDelta = normalize(axisDir) * (t1 - t0);
		return true;
	}

	// ==================================================================
	// 2. Rotation-ring dragging

	bool rayPlaneIntersect(const Ray & ray, const Vec3 & planePoint, const Vec3 & planeNormal, Vec3 & outHit)
	{
		const Vec3  n     = normalize(planeNormal);
		const float denom = dot(n, ray.direction);
		if (std::fabs(denom) < EPSILON)
			return false;

		const float t = dot(n, planePoint - ray.origin) / denom;
		if (t < 0.0f)
			return false;

		outHit = ray.origin + ray.direction * t;
		return true;
	}

	float angleAroundAxis(const Vec3 & p, const Vec3 & center, const Vec3 & axis)
	{
		Vec3 u;
		Vec3 v;
		buildPerpendicularBasis(normalize(axis), u, v);

		const Vec3 offset = p - center;
		return radToDeg(std::atan2(dot(offset, v), dot(offset, u)));
	}

	bool ringDragAngleDelta(const Ray & startRay, const Ray & currentRay, const Vec3 & center, const Vec3 & axis, float & outDeltaDegrees)
	{
		Vec3 hit0;
		Vec3 hit1;
		if (!rayPlaneIntersect(startRay, center, axis, hit0))
			return false;
		if (!rayPlaneIntersect(currentRay, center, axis, hit1))
			return false;

		// Hits right on the pivot have no meaningful angle.
		const float minRadiusSq = 1.0e-6f;
		if (dot(hit0 - center, hit0 - center) < minRadiusSq || dot(hit1 - center, hit1 - center) < minRadiusSq)
			return false;

		const float a0 = angleAroundAxis(hit0, center, axis);
		const float a1 = angleAroundAxis(hit1, center, axis);
		outDeltaDegrees = wrapAngleDegrees(a1 - a0);
		return true;
	}

	// ==================================================================
	// 3. Step quantization and angle snapping

	float clampMoveStep(float step)
	{
		return clampFloat(step, MIN_MOVE_STEP, MAX_MOVE_STEP);
	}

	float quantize(float value, float step)
	{
		if (step <= 0.0f)
			return value;
		return std::floor(value / step + 0.5f) * step;
	}

	Vec3 quantize(const Vec3 & v, float step)
	{
		return Vec3(quantize(v.x, step), quantize(v.y, step), quantize(v.z, step));
	}

	float snapAngleDegrees(float degrees, float snapDegrees)
	{
		if (snapDegrees <= 0.0f)
			return degrees;
		return quantize(degrees, snapDegrees);
	}

	int getRotationSnapPresetCount()
	{
		return s_rotationSnapPresetCount;
	}

	float getRotationSnapPresetDegrees(int index)
	{
		if (index < 0)
			index = 0;
		if (index >= s_rotationSnapPresetCount)
			index = s_rotationSnapPresetCount - 1;
		return s_rotationSnapPresets[index];
	}

	int findRotationSnapPresetIndex(float snapDegrees)
	{
		int   best     = 0;
		float bestDiff = std::fabs(snapDegrees - s_rotationSnapPresets[0]);
		for (int i = 1; i < s_rotationSnapPresetCount; ++i)
		{
			const float diff = std::fabs(snapDegrees - s_rotationSnapPresets[i]);
			if (diff < bestDiff)
			{
				best     = i;
				bestDiff = diff;
			}
		}
		return best;
	}

	float applySnappedAngle(float baseDegrees, float rawAccumulatedDeltaDegrees, float snapDegrees)
	{
		return normalizeAngleDegrees360(snapAngleDegrees(baseDegrees + rawAccumulatedDeltaDegrees, snapDegrees));
	}

	float applySnappedMove(float baseValue, float rawAccumulatedDelta, float step)
	{
		return quantize(baseValue + rawAccumulatedDelta, step);
	}

	// ==================================================================
	// 4. Orbit camera

	OrbitCamera computeOrbitCamera(float yawDegrees, float pitchDegrees, float radius, const Vec3 & target)
	{
		const float pitch = degToRad(clampFloat(pitchDegrees, ORBIT_MIN_PITCH, ORBIT_MAX_PITCH));
		const float yaw   = degToRad(yawDegrees);
		const float r     = radius < ORBIT_MIN_RADIUS ? ORBIT_MIN_RADIUS : radius;

		const float cp = std::cos(pitch);

		OrbitCamera result;
		result.forward    = Vec3(cp * std::sin(yaw), -std::sin(pitch), cp * std::cos(yaw));
		result.lookTarget = target;
		result.position   = target - result.forward * r;
		return result;
	}

	// ==================================================================
	// 5. Undo / redo

	DecorTransform::DecorTransform() :
		networkId(0),
		cellId(0),
		x(0.0f),
		y(0.0f),
		z(0.0f),
		yaw(0.0f),
		pitch(0.0f),
		roll(0.0f)
	{
	}

	DecorTransform::DecorTransform(long long oid, long long cell, float px, float py, float pz, float pyaw, float ppitch, float proll) :
		networkId(oid),
		cellId(cell),
		x(px),
		y(py),
		z(pz),
		yaw(pyaw),
		pitch(ppitch),
		roll(proll)
	{
	}

	bool DecorTransform::operator==(const DecorTransform & o) const
	{
		return networkId == o.networkId && cellId == o.cellId
			&& x == o.x && y == o.y && z == o.z
			&& yaw == o.yaw && pitch == o.pitch && roll == o.roll;
	}

	// ------------------------------------------------------------------

	DecorUndoStack::DecorUndoStack(size_t maxEntries) :
		m_entries(),
		m_cursor(0),
		m_maxEntries(maxEntries > 0 ? maxEntries : 1)
	{
	}

	void DecorUndoStack::push(const DecorTransform & before, const DecorTransform & after)
	{
		if (before == after)
			return;

		// A new edit invalidates the redo branch.
		m_entries.resize(m_cursor);

		Entry entry;
		entry.before = before;
		entry.after  = after;
		m_entries.push_back(entry);

		if (m_entries.size() > m_maxEntries)
			m_entries.erase(m_entries.begin(), m_entries.begin() + (m_entries.size() - m_maxEntries));

		m_cursor = m_entries.size();
	}

	bool DecorUndoStack::undo(DecorTransform & outToApply)
	{
		if (m_cursor == 0)
			return false;
		--m_cursor;
		outToApply = m_entries[m_cursor].before;
		return true;
	}

	bool DecorUndoStack::redo(DecorTransform & outToApply)
	{
		if (m_cursor >= m_entries.size())
			return false;
		outToApply = m_entries[m_cursor].after;
		++m_cursor;
		return true;
	}

	void DecorUndoStack::clear()
	{
		m_entries.clear();
		m_cursor = 0;
	}

	bool DecorUndoStack::canUndo() const
	{
		return m_cursor > 0;
	}

	bool DecorUndoStack::canRedo() const
	{
		return m_cursor < m_entries.size();
	}

	size_t DecorUndoStack::size() const
	{
		return m_entries.size();
	}

	size_t DecorUndoStack::undoCount() const
	{
		return m_cursor;
	}
}
