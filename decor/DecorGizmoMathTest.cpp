// Standalone console test for DecorGizmoMath. Returns the number of failures.
//   cl /nologo /EHsc /W4 DecorGizmoMath.cpp DecorGizmoMathTest.cpp

#include "../src/engine/client/library/clientGame/src/shared/decor/DecorGizmoMath.h"

#include <cmath>
#include <cstdio>

using namespace DecorGizmo;

namespace
{
	int s_failures = 0;
	int s_checks   = 0;

	void check(bool ok, const char * what, int line)
	{
		++s_checks;
		if (!ok)
		{
			++s_failures;
			std::printf("FAIL line %d: %s\n", line, what);
		}
	}

	bool near(float a, float b, float eps = 1.0e-3f)
	{
		return std::fabs(a - b) <= eps;
	}

	bool nearVec(const Vec3 & a, const Vec3 & b, float eps = 1.0e-3f)
	{
		return near(a.x, b.x, eps) && near(a.y, b.y, eps) && near(a.z, b.z, eps);
	}
}

#define CHECK(expr) check((expr), #expr, __LINE__)

static void testSnapping()
{
	CHECK(near(quantize(0.37f, 0.25f), 0.25f));
	CHECK(near(quantize(0.38f, 0.25f), 0.50f));
	CHECK(near(quantize(-0.38f, 0.25f), -0.50f));
	CHECK(near(quantize(1.234f, 0.0f), 1.234f));
	CHECK(nearVec(quantize(Vec3(0.104f, 0.096f, -0.051f), 0.1f), Vec3(0.1f, 0.1f, -0.1f)));

	CHECK(near(clampMoveStep(0.001f), 0.01f));
	CHECK(near(clampMoveStep(5.0f), 1.0f));
	CHECK(near(clampMoveStep(0.5f), 0.5f));

	CHECK(near(snapAngleDegrees(52.0f, 15.0f), 45.0f));
	CHECK(near(snapAngleDegrees(53.0f, 15.0f), 60.0f));
	CHECK(near(snapAngleDegrees(52.0f, 0.0f), 52.0f));
	CHECK(near(snapAngleDegrees(130.0f, 90.0f), 90.0f));

	CHECK(near(wrapAngleDegrees(350.0f), -10.0f));
	CHECK(near(wrapAngleDegrees(-190.0f), 170.0f));
	CHECK(near(wrapAngleDegrees(180.0f), 180.0f));
	CHECK(near(normalizeAngleDegrees360(-90.0f), 270.0f));
	CHECK(near(normalizeAngleDegrees360(720.0f), 0.0f));

	CHECK(getRotationSnapPresetCount() == 5);
	CHECK(near(getRotationSnapPresetDegrees(0), 0.0f));
	CHECK(near(getRotationSnapPresetDegrees(2), 15.0f));
	CHECK(near(getRotationSnapPresetDegrees(99), 90.0f));
	CHECK(findRotationSnapPresetIndex(44.0f) == 3);

	// Snap the result, not the delta: base 10 + raw 37 = 47 -> 45.
	CHECK(near(applySnappedAngle(10.0f, 37.0f, 15.0f), 45.0f));
	CHECK(near(applySnappedAngle(350.0f, 20.0f, 0.0f), 10.0f));
	CHECK(near(applySnappedMove(1.0f, 0.26f, 0.25f), 1.25f));
}

static void testAxisProjection()
{
	const Vec3 origin(0.0f, 0.0f, 0.0f);
	const Vec3 xAxis(1.0f, 0.0f, 0.0f);

	float t = 0.0f;
	CHECK(closestAxisParam(Ray(Vec3(2.0f, 5.0f, 0.0f), Vec3(0.0f, -1.0f, 0.0f)), origin, xAxis, t));
	CHECK(near(t, 2.0f));

	// Oblique ray from a camera behind/above: closest point still x = 3.
	CHECK(closestAxisParam(Ray(Vec3(3.0f, 4.0f, -4.0f), Vec3(0.0f, -1.0f, 1.0f)), origin, xAxis, t));
	CHECK(near(t, 3.0f));

	// Non-unit axis direction is normalized.
	CHECK(closestAxisParam(Ray(Vec3(2.0f, 5.0f, 0.0f), Vec3(0.0f, -1.0f, 0.0f)), origin, Vec3(10.0f, 0.0f, 0.0f), t));
	CHECK(near(t, 2.0f));

	Vec3 delta;
	CHECK(axisDragDelta(Ray(Vec3(2.0f, 5.0f, 0.0f), Vec3(0.0f, -1.0f, 0.0f)),
	                    Ray(Vec3(5.0f, 5.0f, 0.0f), Vec3(0.0f, -1.0f, 0.0f)),
	                    origin, xAxis, delta));
	CHECK(nearVec(delta, Vec3(3.0f, 0.0f, 0.0f)));

	// Y-axis drag with the axis anchored at the object.
	CHECK(axisDragDelta(Ray(Vec3(10.0f, 1.0f, 5.0f), Vec3(-1.0f, 0.0f, 0.0f)),
	                    Ray(Vec3(10.0f, 1.5f, 5.0f), Vec3(-1.0f, 0.0f, 0.0f)),
	                    Vec3(0.0f, 1.0f, 5.0f), Vec3(0.0f, 1.0f, 0.0f), delta));
	CHECK(nearVec(delta, Vec3(0.0f, 0.5f, 0.0f)));

	// Ray parallel to the axis: rejected.
	CHECK(!closestAxisParam(Ray(Vec3(0.0f, 1.0f, 0.0f), Vec3(1.0f, 0.0f, 0.0f)), origin, xAxis, t));
}

static void testRingRotation()
{
	const Vec3 center(0.0f, 0.0f, 0.0f);
	const Vec3 up(0.0f, 1.0f, 0.0f);

	Vec3 hit;
	CHECK(rayPlaneIntersect(Ray(Vec3(1.0f, 5.0f, 0.0f), Vec3(0.0f, -1.0f, 0.0f)), center, up, hit));
	CHECK(nearVec(hit, Vec3(1.0f, 0.0f, 0.0f)));
	CHECK(!rayPlaneIntersect(Ray(Vec3(1.0f, 5.0f, 0.0f), Vec3(0.0f, 1.0f, 0.0f)), center, up, hit)); // behind
	CHECK(!rayPlaneIntersect(Ray(Vec3(1.0f, 5.0f, 0.0f), Vec3(1.0f, 0.0f, 0.0f)), center, up, hit)); // parallel

	// +Z -> +X about +Y is +90 (same sense as positive SWG yaw).
	float delta = 0.0f;
	CHECK(ringDragAngleDelta(Ray(Vec3(0.0f, 5.0f, 1.0f), Vec3(0.0f, -1.0f, 0.0f)),
	                         Ray(Vec3(1.0f, 5.0f, 0.0f), Vec3(0.0f, -1.0f, 0.0f)),
	                         center, up, delta));
	CHECK(near(delta, 90.0f));

	// And back again is -90.
	CHECK(ringDragAngleDelta(Ray(Vec3(1.0f, 5.0f, 0.0f), Vec3(0.0f, -1.0f, 0.0f)),
	                         Ray(Vec3(0.0f, 5.0f, 1.0f), Vec3(0.0f, -1.0f, 0.0f)),
	                         center, up, delta));
	CHECK(near(delta, -90.0f));

	// Crossing the +/-180 seam gives the short way round.
	// (For the +Y ring the seam lies along -Z.)
	CHECK(ringDragAngleDelta(Ray(Vec3(0.1f, 5.0f, -1.0f), Vec3(0.0f, -1.0f, 0.0f)),
	                         Ray(Vec3(-0.1f, 5.0f, -1.0f), Vec3(0.0f, -1.0f, 0.0f)),
	                         center, up, delta));
	CHECK(std::fabs(delta) < 20.0f);

	// Ring about +X (pitch ring), center offset from origin.
	const Vec3 c2(5.0f, 2.0f, 3.0f);
	CHECK(ringDragAngleDelta(Ray(Vec3(10.0f, 3.0f, 3.0f), Vec3(-1.0f, 0.0f, 0.0f)),
	                         Ray(Vec3(10.0f, 2.0f, 4.0f), Vec3(-1.0f, 0.0f, 0.0f)),
	                         c2, Vec3(1.0f, 0.0f, 0.0f), delta));
	// Rotating +Y to +Z about +X is +90 by the right-hand rule.
	CHECK(near(delta, 90.0f));
}

static void testOrbitCamera()
{
	OrbitCamera cam = computeOrbitCamera(0.0f, 0.0f, 10.0f, Vec3(0.0f, 0.0f, 0.0f));
	CHECK(nearVec(cam.position, Vec3(0.0f, 0.0f, -10.0f)));
	CHECK(nearVec(cam.forward, Vec3(0.0f, 0.0f, 1.0f)));
	CHECK(nearVec(cam.lookTarget, Vec3(0.0f, 0.0f, 0.0f)));

	cam = computeOrbitCamera(90.0f, 0.0f, 4.0f, Vec3(1.0f, 2.0f, 3.0f));
	CHECK(nearVec(cam.position, Vec3(-3.0f, 2.0f, 3.0f)));

	cam = computeOrbitCamera(0.0f, 30.0f, 10.0f, Vec3(0.0f, 0.0f, 0.0f));
	CHECK(near(cam.position.y, 5.0f));
	CHECK(near(length(cam.position), 10.0f));

	// Pitch clamped to 89, radius clamped to minimum.
	cam = computeOrbitCamera(0.0f, 120.0f, 10.0f, Vec3(0.0f, 0.0f, 0.0f));
	CHECK(near(cam.position.y, 10.0f * std::sin(degToRad(89.0f))));
	cam = computeOrbitCamera(0.0f, 0.0f, 0.0f, Vec3(0.0f, 0.0f, 0.0f));
	CHECK(near(length(cam.position), ORBIT_MIN_RADIUS));
}

static void testUndoRedo()
{
	const DecorTransform a(1001, 55, 0.0f, 0.0f, 0.0f,  0.0f, 0.0f, 0.0f);
	const DecorTransform b(1001, 55, 1.0f, 0.0f, 0.0f,  0.0f, 0.0f, 0.0f);
	const DecorTransform c(1001, 55, 1.0f, 0.0f, 0.0f, 90.0f, 0.0f, 0.0f);
	const DecorTransform d(1001, 55, 1.0f, 0.5f, 0.0f, 90.0f, 0.0f, 0.0f);

	DecorUndoStack stack;
	DecorTransform out;

	CHECK(!stack.canUndo());
	CHECK(!stack.undo(out));

	stack.push(a, b);
	stack.push(b, c);
	stack.push(c, c); // no-op edit ignored
	CHECK(stack.size() == 2);

	CHECK(stack.undo(out) && out == b);
	CHECK(stack.undo(out) && out == a);
	CHECK(!stack.undo(out));
	CHECK(stack.canRedo());

	CHECK(stack.redo(out) && out == b);
	CHECK(stack.undoCount() == 1);

	// New edit discards the redo branch (b -> c).
	stack.push(b, d);
	CHECK(!stack.canRedo());
	CHECK(stack.size() == 2);
	CHECK(stack.undo(out) && out == b);
	CHECK(stack.redo(out) && out == d);

	stack.clear();
	CHECK(!stack.canUndo() && !stack.canRedo() && stack.size() == 0);

	// Depth limit drops the oldest edits.
	DecorUndoStack small(3);
	for (int i = 0; i < 5; ++i)
		small.push(DecorTransform(1, 0, static_cast<float>(i), 0, 0, 0, 0, 0),
		           DecorTransform(1, 0, static_cast<float>(i + 1), 0, 0, 0, 0, 0));
	CHECK(small.size() == 3);
	CHECK(small.undo(out) && near(out.x, 4.0f));
	CHECK(small.undo(out) && near(out.x, 3.0f));
	CHECK(small.undo(out) && near(out.x, 2.0f));
	CHECK(!small.undo(out));
}

int main()
{
	testSnapping();
	testAxisProjection();
	testRingRotation();
	testOrbitCamera();
	testUndoRedo();

	std::printf("%d checks, %d failures\n", s_checks, s_failures);
	return s_failures;
}
