// collision_twist_test: sharedCollision TestLineTwist4 / TestLineLineTwist against the native
// x64 Release code path (div-branch-alter-b7cd2345a3fc, div-branch-build-plumbing-064f10234fc8).
// Native (MSVC, _M_X64) normalises both line directions with faster_normalize: t = x*x + y*y + z*z (left to right),
// t = sqrtss(t), t = 1.0f / t, then multiplies each component by t. The portable branch wasm used to take calls
// Vector::normalize (divide by the magnitude, and refuse vectors under NORMALIZE_THRESHOLD), which rounds differently
// and keeps a zero normal at zero instead of making it NaN. This test links the CollisionUtils object built from the
// tree under test and compares it, bit for bit on the sign result, with a reference implementation of the native
// formula written here with plain IEEE float operations (sqrtf == sqrtss: both correctly rounded).
#include "sharedFoundation/FirstSharedFoundation.h"
#include "sharedMath/Line3d.h"
#include "sharedMath/Vector.h"
#include <math.h>
#include <stdio.h>
#include <stdint.h>

namespace Collision3d
{
int TestLineTwist4(Line3d const &A, Line3d const &B);      // CollisionUtils.cpp (external linkage, namespace Collision3d)
int TestLineLineTwist(Line3d const &A, Line3d const &B);   // CollisionUtils.h
}
using Collision3d::TestLineTwist4;
using Collision3d::TestLineLineTwist;

static int fails, checks;
#define CHECK(c) do { ++checks; if (!(c)) { fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)

static void nativeNormalize(Vector &V)
{
	volatile float t = (V.x * V.x) + (V.y * V.y) + (V.z * V.z);
	t = sqrtf(t);
	t = 1.0f / t;
	V.x *= t; V.y *= t; V.z *= t;
}
static int nativeTwist4(Line3d const &A, Line3d const &B)
{
	float epsilon = 0.00005f;
	Vector AN = A.getNormal(), BN = B.getNormal();
	nativeNormalize(AN); nativeNormalize(BN);
	Vector N = AN.cross(BN);
	Vector D = B.getPoint() - A.getPoint();
	float V = D.dot(N);
	return V > epsilon ? 1 : V < -epsilon ? -1 : 0;
}
static int portableTwist4(Line3d const &A, Line3d const &B)   // the branch wasm compiled before this fix
{
	float epsilon = 0.00005f;
	Vector AN = A.getNormal(), BN = B.getNormal();
	IGNORE_RETURN(AN.normalize()); IGNORE_RETURN(BN.normalize());
	Vector N = AN.cross(BN);
	Vector D = B.getPoint() - A.getPoint();
	float V = D.dot(N);
	return V > epsilon ? 1 : V < -epsilon ? -1 : 0;
}

static uint32_t s_seed = 12345u;
static float rnd(float lo, float hi) { s_seed = s_seed * 1664525u + 1013904223u; return lo + (hi - lo) * float(s_seed >> 8) / 16777216.0f; }

int main()
{
	int portableDiffers = 0, total = 0;
	// Random pairs at three scales, plus near-coplanar pairs where V sits close to +-epsilon.
	for (int i = 0; i < 300000; ++i)
	{
		float const s = i % 3 == 0 ? 1.0f : i % 3 == 1 ? 100.0f : 0.001f;
		Vector const pa(rnd(-s, s), rnd(-s, s), rnd(-s, s)), da(rnd(-1, 1), rnd(-1, 1), rnd(-1, 1));
		Vector db(rnd(-1, 1), rnd(-1, 1), rnd(-1, 1));
		Vector pb(rnd(-s, s), rnd(-s, s), rnd(-s, s));
		if (i % 2)   // push B's point toward A's plane so V lands near the epsilon band
		{
			Vector n = da.cross(db);
			float const m = n.magnitude();
			if (m > 0.0f) { n /= m; float const d = (pb - pa).dot(n); pb -= n * (d - rnd(-0.0001f, 0.0001f)); }
		}
		Line3d const A(pa, da), B(pb, db);
		int const got = TestLineTwist4(A, B), want = nativeTwist4(A, B);
		++total;
		if (got != want) { ++fails; if (fails < 10) fprintf(stderr, "FAIL pair %d got %d native %d\n", i, got, want); }
		if (portableTwist4(A, B) != want) ++portableDiffers;
		++checks;
		// the public entry runs without trapping on every pair (it orders the lines, so it is not antisymmetric)
		{ int const t = TestLineLineTwist(A, B); CHECK(t >= -1 && t <= 1); }
	}
	// Zero and denormal-length normals: native divides by zero (NaN components, every comparison false -> 0).
	{
		Line3d const A(Vector(0, 0, 0), Vector(0, 0, 0)), B(Vector(1, 2, 3), Vector(0, 1, 0));
		CHECK(TestLineTwist4(A, B) == nativeTwist4(A, B) && nativeTwist4(A, B) == 0);
		Line3d const C(Vector(0, 0, 0), Vector(1e-30f, 0, 0)), E(Vector(0, 0, 5), Vector(0, 1, 0));
		CHECK(TestLineTwist4(C, E) == nativeTwist4(C, E));
		printf("collision_twist_test: tiny normal native=%d portable=%d\n", nativeTwist4(C, E), portableTwist4(C, E));
	}
	printf("collision_twist_test: %d pairs, portable branch would differ on %d\n", total, portableDiffers);
	printf("collision_twist_test: %d checks, %d failures\n", checks, fails);
	return fails ? 1 : 0;
}
