// ======================================================================
//
// test_camera_origin_rebase.cpp
//
// Standalone unit test suite for CameraOriginRebase.
// Verifies:
//   - Disabled-by-default kill switch & exact identity pass-through
//   - Double -> float32 camera-relative precision at 16,000 m (< 1e-5 m
//     vs raw float32 quantization error) and inverse round-trip
//   - Quantized CSM shadow-map texel snapping (idempotence, exact grid
//     alignment, anti-shimmering shift invariance, Z preservation)
//   - Origin management, reset, and NaN/Inf/zero-texel/overflow sanitization
//   - Zero heap allocations
//
// Strictly C++98, C++11, and VS2013 (v120) compatible.
//
// ======================================================================

#include "../CameraOriginRebase.h"

#include <cfloat>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <limits>
#include <new>

using swg::nextgen::pacing::CameraOriginRebase;
using swg::nextgen::pacing::Vec2d;
using swg::nextgen::pacing::Vec3d;
using swg::nextgen::pacing::Vec3f;

namespace
{

int g_failures = 0;

bool g_countAllocations = false;
size_t g_allocCount = 0;

void check(bool cond, const char * expr, int line)
{
	if (!cond)
	{
		std::fprintf(stderr, "[FAIL] Line %d: %s\n", line, expr);
		++g_failures;
	}
}

#define CHECK(expr) check((expr), #expr, __LINE__)

bool isFiniteDLocal(double x)
{
#if defined(_MSC_VER) && (_MSC_VER < 1900)
	return (_isnan(x) == 0) && (_finite(x) != 0);
#elif (__cplusplus >= 201103L) || (defined(_MSC_VER) && (_MSC_VER >= 1900))
	return std::isfinite(x) != 0;
#else
	return (x == x) && ((x - x) == 0.0);
#endif
}

bool isFiniteFLocal(float x)
{
#if defined(_MSC_VER) && (_MSC_VER < 1900)
	const double d = static_cast<double>(x);
	return (_isnan(d) == 0) && (_finite(d) != 0);
#elif (__cplusplus >= 201103L) || (defined(_MSC_VER) && (_MSC_VER >= 1900))
	return std::isfinite(x) != 0;
#else
	return (x == x) && ((x - x) == 0.0f);
#endif
}

bool bitEqualF(float a, float b)
{
	return std::memcmp(&a, &b, sizeof(float)) == 0;
}

bool bitEqualD(double a, double b)
{
	return std::memcmp(&a, &b, sizeof(double)) == 0;
}

double maxAxisError(const Vec3f & actual, const Vec3d & expected)
{
	const double ex = std::fabs(static_cast<double>(actual.x) - expected.x);
	const double ey = std::fabs(static_cast<double>(actual.y) - expected.y);
	const double ez = std::fabs(static_cast<double>(actual.z) - expected.z);
	double m = ex;
	if (ey > m)
		m = ey;
	if (ez > m)
		m = ez;
	return m;
}

double maxAxisErrorD(const Vec3d & actual, const Vec3d & expected)
{
	const double ex = std::fabs(actual.x - expected.x);
	const double ey = std::fabs(actual.y - expected.y);
	const double ez = std::fabs(actual.z - expected.z);
	double m = ex;
	if (ey > m)
		m = ey;
	if (ez > m)
		m = ez;
	return m;
}

void testDisabledByDefaultIdentityPassThrough()
{
	CameraOriginRebase r;
	CHECK(!r.isEnabled());
	CHECK(r.getOrigin().x == 0.0);
	CHECK(r.getOrigin().y == 0.0);
	CHECK(r.getOrigin().z == 0.0);

	// Setting an origin while disabled must still yield exact identity pass-through.
	CHECK(r.setOrigin(Vec3d(16000.0, 250.5, -16000.0)));
	CHECK(bitEqualD(r.getOrigin().x, 16000.0));
	CHECK(bitEqualD(r.getOrigin().y, 250.5));
	CHECK(bitEqualD(r.getOrigin().z, -16000.0));

	const Vec3d worldPos(16003.123456, 251.75, -15998.876543);
	const Vec3f out = r.worldToCameraRelative(worldPos);
	CHECK(bitEqualF(out.x, static_cast<float>(worldPos.x)));
	CHECK(bitEqualF(out.y, static_cast<float>(worldPos.y)));
	CHECK(bitEqualF(out.z, static_cast<float>(worldPos.z)));

	const Vec3f explicitOut = r.worldToCameraRelative(worldPos, Vec3d(16000.0, 0.0, 16000.0));
	CHECK(bitEqualF(explicitOut.x, static_cast<float>(worldPos.x)));
	CHECK(bitEqualF(explicitOut.y, static_cast<float>(worldPos.y)));
	CHECK(bitEqualF(explicitOut.z, static_cast<float>(worldPos.z)));

	const Vec3f relPos(12.345f, -6.789f, 42.125f);
	const Vec3d inv = r.cameraRelativeToWorld(relPos);
	CHECK(bitEqualD(inv.x, static_cast<double>(relPos.x)));
	CHECK(bitEqualD(inv.y, static_cast<double>(relPos.y)));
	CHECK(bitEqualD(inv.z, static_cast<double>(relPos.z)));

	const Vec2d center2(123.456789, -987.654321);
	const Vec2d snapped2 = r.snapCascadeCenterToTexelGrid(center2, 0.25);
	CHECK(bitEqualD(snapped2.x, center2.x));
	CHECK(bitEqualD(snapped2.y, center2.y));

	const Vec3d center3(123.456789, -987.654321, 55.33);
	const Vec3d snapped3 = r.snapCascadeCenterToTexelGrid(center3, 0.25);
	CHECK(bitEqualD(snapped3.x, center3.x));
	CHECK(bitEqualD(snapped3.y, center3.y));
	CHECK(bitEqualD(snapped3.z, center3.z));

	// Toggling off after enabling restores exact identity pass-through.
	r.setEnabled(true);
	CHECK(r.isEnabled());
	const Vec3f rebased = r.worldToCameraRelative(worldPos);
	CHECK(std::fabs(static_cast<double>(rebased.x) - 3.123456) < 1e-5);
	r.setEnabled(false);
	CHECK(!r.isEnabled());
	const Vec3f passAgain = r.worldToCameraRelative(worldPos);
	CHECK(bitEqualF(passAgain.x, static_cast<float>(worldPos.x)));
	CHECK(bitEqualF(passAgain.y, static_cast<float>(worldPos.y)));
	CHECK(bitEqualF(passAgain.z, static_cast<float>(worldPos.z)));
}

void testOriginSetAndReset()
{
	CameraOriginRebase r(true);
	CHECK(r.isEnabled());
	CHECK(r.setOrigin(Vec3d(100.0, 200.0, 300.0)));
	CHECK(bitEqualD(r.getOrigin().x, 100.0));
	CHECK(bitEqualD(r.getOrigin().y, 200.0));
	CHECK(bitEqualD(r.getOrigin().z, 300.0));

	const double nanVal = std::numeric_limits<double>::quiet_NaN();
	const double infVal = std::numeric_limits<double>::infinity();
	CHECK(!r.setOrigin(Vec3d(nanVal, 0.0, 0.0)));
	CHECK(!r.setOrigin(Vec3d(0.0, infVal, 0.0)));
	CHECK(!r.setOrigin(Vec3d(0.0, 0.0, -infVal)));

	// Previous valid origin must be untouched after rejected updates.
	CHECK(bitEqualD(r.getOrigin().x, 100.0));
	CHECK(bitEqualD(r.getOrigin().y, 200.0));
	CHECK(bitEqualD(r.getOrigin().z, 300.0));

	// Reset zeroes origin while preserving enabled flag.
	r.reset();
	CHECK(r.isEnabled());
	CHECK(r.getOrigin().x == 0.0);
	CHECK(r.getOrigin().y == 0.0);
	CHECK(r.getOrigin().z == 0.0);
}

void testPrecisionAt16KmPlanetEdge()
{
	const Vec3d origin(16000.37, 250.19, -16000.61);
	CameraOriginRebase r(true);
	CHECK(r.setOrigin(origin));

	double maxRawFloat32Err = 0.0;
	double maxRebasedErr = 0.0;
	double maxRoundTripErr = 0.0;

	// Sample 1000 local offsets up to ~10 m from the camera at 16 km planet corners.
	for (int i = 0; i < 1000; ++i)
	{
		const double t = static_cast<double>(i);
		const Vec3d localOffset(
			std::sin(t * 0.13) * 5.0 + 0.000123 * (t - 500.0),
			std::cos(t * 0.17) * 2.5 + 0.000077 * (t - 500.0),
			std::sin(t * 0.29) * 5.0 - 0.000191 * (t - 500.0));

		const Vec3d worldPos(
			origin.x + localOffset.x,
			origin.y + localOffset.y,
			origin.z + localOffset.z);

		// Raw float32 path: cast world and origin to float32 before subtracting.
		const Vec3f rawFloat32(
			static_cast<float>(worldPos.x) - static_cast<float>(origin.x),
			static_cast<float>(worldPos.y) - static_cast<float>(origin.y),
			static_cast<float>(worldPos.z) - static_cast<float>(origin.z));

		// Rebased path: subtract in double precision before casting to float32.
		const Vec3f rebased = r.worldToCameraRelative(worldPos);
		const Vec3f rebasedExplicit = r.worldToCameraRelative(worldPos, origin);
		CHECK(bitEqualF(rebased.x, rebasedExplicit.x));
		CHECK(bitEqualF(rebased.y, rebasedExplicit.y));
		CHECK(bitEqualF(rebased.z, rebasedExplicit.z));

		const double rawErr = maxAxisError(rawFloat32, localOffset);
		const double rebErr = maxAxisError(rebased, localOffset);
		if (rawErr > maxRawFloat32Err)
			maxRawFloat32Err = rawErr;
		if (rebErr > maxRebasedErr)
			maxRebasedErr = rebErr;

		const Vec3d roundTrip = r.cameraRelativeToWorld(rebased);
		const double rtErr = maxAxisErrorD(roundTrip, worldPos);
		if (rtErr > maxRoundTripErr)
			maxRoundTripErr = rtErr;
	}

	std::printf(
		"INFO: 16km precision proof: maxRawFloat32Err=%.9g m, maxRebasedErr=%.9g m, speedup=%.1fx\n",
		maxRawFloat32Err,
		maxRebasedErr,
		(maxRebasedErr > 0.0) ? (maxRawFloat32Err / maxRebasedErr) : 0.0);

	// At 16,000 m, raw float32 quantization error is ~0.5-1.0 mm (> 4e-4 m).
	CHECK(maxRawFloat32Err > 4.0e-4);
	// Double-precision camera-relative rebasing keeps error strictly < 1e-5 m.
	CHECK(maxRebasedErr < 1.0e-5);
	// Round-trip back to double-precision world coordinates stays < 1e-5 m.
	CHECK(maxRoundTripErr < 1.0e-5);
	CHECK(maxRebasedErr * 100.0 < maxRawFloat32Err);
}

void testComputeTexelSize()
{
	const double nanVal = std::numeric_limits<double>::quiet_NaN();
	const double infVal = std::numeric_limits<double>::infinity();

	CHECK(bitEqualD(CameraOriginRebase::computeTexelSize(64.0, 2048.0), 0.03125));
	CHECK(std::fabs(CameraOriginRebase::computeTexelSize(100.0, 2048.0) - (100.0 / 2048.0)) < 1e-15);

	CHECK(CameraOriginRebase::computeTexelSize(0.0, 2048.0) == 0.0);
	CHECK(CameraOriginRebase::computeTexelSize(-64.0, 2048.0) == 0.0);
	CHECK(CameraOriginRebase::computeTexelSize(64.0, 0.0) == 0.0);
	CHECK(CameraOriginRebase::computeTexelSize(64.0, -2048.0) == 0.0);
	CHECK(CameraOriginRebase::computeTexelSize(nanVal, 2048.0) == 0.0);
	CHECK(CameraOriginRebase::computeTexelSize(64.0, nanVal) == 0.0);
	CHECK(CameraOriginRebase::computeTexelSize(infVal, 2048.0) == 0.0);
	CHECK(CameraOriginRebase::computeTexelSize(64.0, infVal) == 0.0);
	CHECK(CameraOriginRebase::computeTexelSize(-infVal, 2048.0) == 0.0);
	CHECK(CameraOriginRebase::computeTexelSize(DBL_MAX, 1.0e-10) == 0.0); // overflow -> 0.0
	CHECK(CameraOriginRebase::computeTexelSize(1.0e-320, 1.0e10) == 0.0); // underflow -> 0.0
}

void testCsmTexelSnapping()
{
	CameraOriginRebase r(true);

	// Power-of-two exact texel size: 64 m / 2048 px = 0.03125 m/texel.
	const double texel = CameraOriginRebase::computeTexelSize(64.0, 2048.0);
	CHECK(texel > 0.0);

	// 1. Sub-texel camera panning around a grid center must remain locked (zero shimmer).
	const double baseX = 128.0 * texel;
	const double baseY = -256.0 * texel;
	for (int i = -49; i <= 49; ++i)
	{
		const double frac = static_cast<double>(i) * 0.01; // [-0.49, +0.49] texels
		const Vec2d s2 = r.snapCascadeCenterToTexelGrid(
			Vec2d(baseX + frac * texel, baseY - frac * texel),
			texel);
		CHECK(bitEqualD(s2.x, baseX));
		CHECK(bitEqualD(s2.y, baseY));
	}

	// 2. Non-power-of-two texel size: 100 m / 2048 px.
	const double npotTexel = CameraOriginRebase::computeTexelSize(100.0, 2048.0);
	const Vec3d raw(1234.5678, -987.6543, 42.123456);
	const Vec3d snap1 = r.snapCascadeCenterToTexelGrid(raw, npotTexel);
	const Vec3d snap2 = r.snapCascadeCenterToTexelGrid(snap1, npotTexel);

	// Idempotent
	CHECK(bitEqualD(snap1.x, snap2.x));
	CHECK(bitEqualD(snap1.y, snap2.y));
	CHECK(bitEqualD(snap1.z, snap2.z));

	// Depth axis (Z) preserved verbatim
	CHECK(bitEqualD(snap1.z, raw.z));

	// Snap error strictly <= 0.5 * texel
	CHECK(std::fabs(snap1.x - raw.x) <= 0.5 * npotTexel + 1e-12);
	CHECK(std::fabs(snap1.y - raw.y) <= 0.5 * npotTexel + 1e-12);

	// Aligned to integer multiple of texelSize
	const double ix = snap1.x / npotTexel;
	const double iy = snap1.y / npotTexel;
	CHECK(std::fabs(ix - std::floor(ix + 0.5)) < 1e-9);
	CHECK(std::fabs(iy - std::floor(iy + 0.5)) < 1e-9);

	// Panning by arbitrary offsets always produces exact integer-texel deltas.
	const Vec2d pA = r.snapCascadeCenterToTexelGrid(Vec2d(500.123, -300.789), texel);
	const Vec2d pB = r.snapCascadeCenterToTexelGrid(Vec2d(501.456, -299.321), texel);
	const double dxTexels = (pB.x - pA.x) / texel;
	const double dyTexels = (pB.y - pA.y) / texel;
	CHECK(std::fabs(dxTexels - std::floor(dxTexels + 0.5)) < 1e-12);
	CHECK(std::fabs(dyTexels - std::floor(dyTexels + 0.5)) < 1e-12);

	// Half-step boundary behavior (floor(x + 0.5)).
	CHECK(bitEqualD(r.snapCascadeCenterToTexelGrid(Vec2d(0.5, -0.5), 1.0).x, 1.0));
	CHECK(bitEqualD(r.snapCascadeCenterToTexelGrid(Vec2d(0.5, -0.5), 1.0).y, 0.0));
	CHECK(bitEqualD(r.snapCascadeCenterToTexelGrid(Vec2d(-0.75, -0.25), 1.0).x, -1.0));
	CHECK(bitEqualD(r.snapCascadeCenterToTexelGrid(Vec2d(-0.75, -0.25), 1.0).y, 0.0));
}

void testSanitizationAndEdgeCases()
{
	const double nanVal = std::numeric_limits<double>::quiet_NaN();
	const double infVal = std::numeric_limits<double>::infinity();
	const float  nanF   = std::numeric_limits<float>::quiet_NaN();
	const float  infF   = std::numeric_limits<float>::infinity();

	CameraOriginRebase enabled(true);
	CameraOriginRebase disabled(false);

	// World -> camera-relative with NaN/Inf world coordinates (both enabled & disabled).
	{
		const Vec3f outE = enabled.worldToCameraRelative(Vec3d(nanVal, infVal, -infVal));
		CHECK(isFiniteFLocal(outE.x) && outE.x == 0.0f);
		CHECK(isFiniteFLocal(outE.y) && outE.y == 0.0f);
		CHECK(isFiniteFLocal(outE.z) && outE.z == 0.0f);

		const Vec3f outD = disabled.worldToCameraRelative(Vec3d(nanVal, infVal, -infVal));
		CHECK(isFiniteFLocal(outD.x) && outD.x == 0.0f);
		CHECK(isFiniteFLocal(outD.y) && outD.y == 0.0f);
		CHECK(isFiniteFLocal(outD.z) && outD.z == 0.0f);
	}

	// Explicit NaN/Inf origin component sanitizes only affected axis to 0.0f.
	{
		const Vec3f out = enabled.worldToCameraRelative(
			Vec3d(100.0, 200.0, 300.0),
			Vec3d(nanVal, infVal, 295.0));
		CHECK(isFiniteFLocal(out.x) && out.x == 0.0f);
		CHECK(isFiniteFLocal(out.y) && out.y == 0.0f);
		CHECK(bitEqualF(out.z, 5.0f));
	}

	// Overflowing double subtraction and finite double outside float range.
	{
		const Vec3f subOverflow = enabled.worldToCameraRelative(
			Vec3d(DBL_MAX, -DBL_MAX, 1.0e100),
			Vec3d(-DBL_MAX, DBL_MAX, 0.0));
		CHECK(isFiniteFLocal(subOverflow.x) && subOverflow.x == 0.0f);
		CHECK(isFiniteFLocal(subOverflow.y) && subOverflow.y == 0.0f);
		CHECK(isFiniteFLocal(subOverflow.z) && bitEqualF(subOverflow.z, FLT_MAX));

		const Vec3f passClamp = disabled.worldToCameraRelative(Vec3d(1.0e100, -1.0e100, 42.0));
		CHECK(isFiniteFLocal(passClamp.x) && bitEqualF(passClamp.x, FLT_MAX));
		CHECK(isFiniteFLocal(passClamp.y) && bitEqualF(passClamp.y, -FLT_MAX));
		CHECK(bitEqualF(passClamp.z, 42.0f));
	}

	// Inverse helper sanitization.
	{
		const Vec3d invBad = enabled.cameraRelativeToWorld(Vec3f(nanF, infF, -infF));
		CHECK(isFiniteDLocal(invBad.x) && invBad.x == 0.0);
		CHECK(isFiniteDLocal(invBad.y) && invBad.y == 0.0);
		CHECK(isFiniteDLocal(invBad.z) && invBad.z == 0.0);

		const Vec3d invExtreme = enabled.cameraRelativeToWorld(
			Vec3f(FLT_MAX, -FLT_MAX, 1.0f),
			Vec3d(DBL_MAX, -DBL_MAX, 2.0));
		CHECK(isFiniteDLocal(invExtreme.x) && bitEqualD(invExtreme.x, DBL_MAX));
		CHECK(isFiniteDLocal(invExtreme.y) && bitEqualD(invExtreme.y, -DBL_MAX));
		CHECK(bitEqualD(invExtreme.z, 3.0));
	}

	// CSM snapping with zero, negative, NaN, Inf texelSize.
	{
		const Vec2d c(12.34, -56.78);
		const double badTexels[5] = { 0.0, -0.0, -1.0, nanVal, infVal };
		for (int i = 0; i < 5; ++i)
		{
			const Vec2d s = enabled.snapCascadeCenterToTexelGrid(c, badTexels[i]);
			CHECK(bitEqualD(s.x, c.x));
			CHECK(bitEqualD(s.y, c.y));
		}

		// Non-finite center components always sanitized to 0.0 even with bad texelSize or disabled.
		const Vec3d badCenter(nanVal, infVal, -infVal);
		const Vec3d se = enabled.snapCascadeCenterToTexelGrid(badCenter, 0.0);
		CHECK(isFiniteDLocal(se.x) && se.x == 0.0);
		CHECK(isFiniteDLocal(se.y) && se.y == 0.0);
		CHECK(isFiniteDLocal(se.z) && se.z == 0.0);

		const Vec3d sd = disabled.snapCascadeCenterToTexelGrid(badCenter, 1.0);
		CHECK(isFiniteDLocal(sd.x) && sd.x == 0.0);
		CHECK(isFiniteDLocal(sd.y) && sd.y == 0.0);
		CHECK(isFiniteDLocal(sd.z) && sd.z == 0.0);

		// Quotient overflow (huge value / tiny texelSize) returns finite original value.
		const Vec2d huge(1.0e200, -1.0e200);
		const Vec2d sh = enabled.snapCascadeCenterToTexelGrid(huge, 1.0e-200);
		CHECK(isFiniteDLocal(sh.x) && bitEqualD(sh.x, huge.x));
		CHECK(isFiniteDLocal(sh.y) && bitEqualD(sh.y, huge.y));
	}
}

void testZeroHeapAllocations()
{
	g_allocCount = 0;
	g_countAllocations = true;

	CameraOriginRebase r(true);
	CHECK(r.setOrigin(Vec3d(16000.0, 100.0, -16000.0)));
	const double texel = CameraOriginRebase::computeTexelSize(64.0, 2048.0);
	for (int i = 0; i < 1000; ++i)
	{
		const double d = static_cast<double>(i) * 0.017;
		const Vec3f rel = r.worldToCameraRelative(Vec3d(16000.0 + d, 100.0 + d, -16000.0 - d));
		const Vec3d wrl = r.cameraRelativeToWorld(rel);
		const Vec2d s2  = r.snapCascadeCenterToTexelGrid(Vec2d(d * 10.0, -d * 7.0), texel);
		const Vec3d s3  = r.snapCascadeCenterToTexelGrid(Vec3d(d * 10.0, -d * 7.0, wrl.y), texel);
		(void)s2;
		(void)s3;
	}
	r.reset();

	g_countAllocations = false;
	CHECK(g_allocCount == 0);
}

} // anonymous namespace

#if !defined(__SANITIZE_ADDRESS__)
void * operator new(std::size_t sz)
{
	if (g_countAllocations)
		++g_allocCount;
	void * p = std::malloc(sz ? sz : 1);
	if (!p)
		throw std::bad_alloc();
	return p;
}

void * operator new[](std::size_t sz)
{
	if (g_countAllocations)
		++g_allocCount;
	void * p = std::malloc(sz ? sz : 1);
	if (!p)
		throw std::bad_alloc();
	return p;
}

void operator delete(void * p) throw()
{
	std::free(p);
}

void operator delete[](void * p) throw()
{
	std::free(p);
}
#endif

int main()
{
	testDisabledByDefaultIdentityPassThrough();
	testOriginSetAndReset();
	testPrecisionAt16KmPlanetEdge();
	testComputeTexelSize();
	testCsmTexelSnapping();
	testSanitizationAndEdgeCases();
	testZeroHeapAllocations();

	if (g_failures == 0)
	{
		std::printf("PASS: test_camera_origin_rebase (all checks passed, 0 allocs)\n");
		return 0;
	}
	std::fprintf(stderr, "FAIL: %d failure(s)\n", g_failures);
	return 1;
}
