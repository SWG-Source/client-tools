// ======================================================================
//
// test_photo_mode.cpp
//
// Exhaustive unit test suite for PhotoModeController (Wave 5.2 Item #4).
//
// Strictly C++98, C++11, MinGW-w64, and VS2013 Update 5 (v120) compliant.
// Verifies zero heap allocations via global operator new override.
//
// ======================================================================

#include "../PhotoModeController.h"

#include <cfloat>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <new>

using swg::nextgen::photomode::PhotoModeCameraState;
using swg::nextgen::photomode::PhotoModeConfig;
using swg::nextgen::photomode::PhotoModeController;
using swg::nextgen::photomode::PhotoModeInput;
using swg::nextgen::photomode::PhotoModeLutPreset;
using swg::nextgen::photomode::PhotoModeSettings;
using swg::nextgen::photomode::PhotoVec3;

namespace
{

// ----------------------------------------------------------------------
// Global heap-allocation counter (proves zero steady-state & ctor allocs)
// ----------------------------------------------------------------------

static int  g_allocCount   = 0;
static bool g_trackAllocs  = false;
static int  g_testsPassed  = 0;
static int  g_testsFailed  = 0;

} // anonymous namespace

void * operator new(std::size_t size)
{
	if (g_trackAllocs)
		++g_allocCount;
	void * p = std::malloc(size ? size : 1);
	if (!p)
		throw std::bad_alloc();
	return p;
}

void * operator new[](std::size_t size)
{
	if (g_trackAllocs)
		++g_allocCount;
	void * p = std::malloc(size ? size : 1);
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

namespace
{

#define CHECK(expr)                                                                 \
	do {                                                                            \
		if (!(expr)) {                                                              \
			std::fprintf(stderr, "FAIL [%s:%d]: %s\n", __FILE__, __LINE__, #expr);  \
			++g_testsFailed;                                                        \
			return;                                                                 \
		}                                                                           \
	} while (0)

bool approxEq(float a, float b, float eps)
{
	return std::fabs(static_cast<double>(a) - static_cast<double>(b)) <= static_cast<double>(eps);
}

bool isFin(float x)
{
#if defined(_MSC_VER) && (_MSC_VER < 1900)
	return (_isnan(static_cast<double>(x)) == 0) && (_finite(static_cast<double>(x)) != 0);
#elif (__cplusplus >= 201103L) || (defined(_MSC_VER) && (_MSC_VER >= 1900))
	return std::isfinite(x) != 0;
#else
	return (x == x) && ((x - x) == 0.0f);
#endif
}

float vecDist(const PhotoVec3 & a, const PhotoVec3 & b)
{
	const double dx = static_cast<double>(a.x) - static_cast<double>(b.x);
	const double dy = static_cast<double>(a.y) - static_cast<double>(b.y);
	const double dz = static_cast<double>(a.z) - static_cast<double>(b.z);
	return static_cast<float>(std::sqrt(dx * dx + dy * dy + dz * dz));
}

float vecDot(const PhotoVec3 & a, const PhotoVec3 & b)
{
	return a.x * b.x + a.y * b.y + a.z * b.z;
}

float vecLen(const PhotoVec3 & a)
{
	return static_cast<float>(std::sqrt(
		static_cast<double>(a.x) * static_cast<double>(a.x) +
		static_cast<double>(a.y) * static_cast<double>(a.y) +
		static_cast<double>(a.z) * static_cast<double>(a.z)));
}

float makeNaN()
{
	volatile float zero = 0.0f;
	return zero / zero;
}

float makePosInf()
{
	volatile float one = 1.0f;
	volatile float zero = 0.0f;
	return one / zero;
}

float makeNegInf()
{
	volatile float negOne = -1.0f;
	volatile float zero = 0.0f;
	return negOne / zero;
}

PhotoModeCameraState makeSampleGameplayCamera()
{
	PhotoModeCameraState s;
	s.positionWorld = PhotoVec3(123.456f, 7.89f, -42.125f);
	s.yawDeg = 37.25f;
	s.pitchDeg = -11.5f;
	s.settings.fovDeg = 67.5f;
	s.settings.rollDeg = 2.25f;
	s.settings.apertureFStop = 8.0f;
	s.settings.focusDistanceMeters = 14.25f;
	s.settings.exposureBiasEv = -0.35f;
	s.settings.hideHud = false;
	s.settings.lutOverrideEnabled = false;
	s.settings.lutPresetIndex = swg::nextgen::photomode::PML_Tatooine;
	return s;
}

bool floatBitsEq(float a, float b)
{
	uint32_t ba = 0u;
	uint32_t bb = 0u;
	std::memcpy(&ba, &a, sizeof(ba));
	std::memcpy(&bb, &b, sizeof(bb));
	return ba == bb;
}

bool stateExactBitEq(const PhotoModeCameraState & a, const PhotoModeCameraState & b)
{
	return floatBitsEq(a.positionWorld.x, b.positionWorld.x) &&
	       floatBitsEq(a.positionWorld.y, b.positionWorld.y) &&
	       floatBitsEq(a.positionWorld.z, b.positionWorld.z) &&
	       floatBitsEq(a.yawDeg, b.yawDeg) &&
	       floatBitsEq(a.pitchDeg, b.pitchDeg) &&
	       floatBitsEq(a.settings.fovDeg, b.settings.fovDeg) &&
	       floatBitsEq(a.settings.rollDeg, b.settings.rollDeg) &&
	       floatBitsEq(a.settings.apertureFStop, b.settings.apertureFStop) &&
	       floatBitsEq(a.settings.focusDistanceMeters, b.settings.focusDistanceMeters) &&
	       floatBitsEq(a.settings.exposureBiasEv, b.settings.exposureBiasEv) &&
	       (a.settings.hideHud == b.settings.hideHud) &&
	       (a.settings.lutOverrideEnabled == b.settings.lutOverrideEnabled) &&
	       (a.settings.lutPresetIndex == b.settings.lutPresetIndex);
}

bool stateAllFinite(const PhotoModeCameraState & s)
{
	return isFin(s.positionWorld.x) &&
	       isFin(s.positionWorld.y) &&
	       isFin(s.positionWorld.z) &&
	       isFin(s.yawDeg) &&
	       isFin(s.pitchDeg) &&
	       isFin(s.settings.fovDeg) &&
	       isFin(s.settings.rollDeg) &&
	       isFin(s.settings.apertureFStop) &&
	       isFin(s.settings.focusDistanceMeters) &&
	       isFin(s.settings.exposureBiasEv);
}

// ----------------------------------------------------------------------
// Tests
// ----------------------------------------------------------------------

void testKillSwitchAndExactRestore()
{
	PhotoModeController pm;
	CHECK(!pm.isEnabled());
	CHECK(!pm.isActive());
	CHECK(!pm.hasPendingRestore());
	CHECK(pm.getEnterCount() == 0u);
	CHECK(pm.getExitCount() == 0u);

	const PhotoModeCameraState gp = makeSampleGameplayCamera();
	const PhotoVec3 anchor(120.0f, 6.0f, -40.0f);

	// Disabled by default: enter and mutations must fail / no-op.
	CHECK(!pm.enter(gp, anchor));
	CHECK(!pm.isActive());
	CHECK(!pm.panLocal(1.0f, 1.0f, 1.0f));
	CHECK(!pm.look(10.0f, 5.0f));
	CHECK(!pm.orbitAroundAnchor(10.0f, 5.0f));
	CHECK(!pm.setFovDeg(90.0f));
	CHECK(!pm.setRollDeg(15.0f));
	CHECK(!pm.setApertureFStop(2.0f));
	CHECK(!pm.setFocusDistanceMeters(3.0f));
	CHECK(!pm.setExposureBiasEv(1.5f));
	CHECK(!pm.setHideHud(true));
	CHECK(!pm.setLutOverride(true, swg::nextgen::photomode::PML_Cantina));
	CHECK(!pm.exit());

	// Enable and enter.
	pm.setEnabled(true);
	CHECK(pm.isEnabled());
	CHECK(pm.enter(gp, anchor));
	CHECK(pm.isActive());
	CHECK(pm.getEnterCount() == 1u);
	CHECK(pm.isHudHidden()); // hideHudOnEnter defaults to true

	// Re-entering while active must fail.
	CHECK(!pm.enter(gp, anchor));

	// Mutate every single camera and optical setting dramatically.
	CHECK(pm.panLocal(9.0f, -6.0f, 4.0f));
	CHECK(pm.look(120.0f, 35.0f));
	CHECK(pm.setFovDeg(25.0f));
	CHECK(pm.setRollDeg(-40.0f));
	CHECK(pm.setApertureFStop(1.4f));
	CHECK(pm.setFocusDistanceMeters(1.25f));
	CHECK(pm.setExposureBiasEv(2.75f));
	CHECK(pm.setHideHud(true));
	CHECK(pm.setLutOverride(true, swg::nextgen::photomode::PML_Hoth));

	// Exit restores EXACT bit-for-bit gameplay camera state.
	PhotoModeCameraState restored;
	restored.positionWorld = PhotoVec3(-999.0f, -999.0f, -999.0f);
	restored.yawDeg = -179.0f;
	restored.settings.fovDeg = 20.0f;
	restored.settings.hideHud = true;
	CHECK(pm.exit(restored));
	CHECK(!pm.isActive());
	CHECK(pm.getExitCount() == 1u);
	CHECK(!pm.hasPendingRestore());
	CHECK(stateExactBitEq(restored, gp));
	CHECK(stateExactBitEq(pm.getCameraState(), gp));
	CHECK(!pm.isHudHidden());
	CHECK(!pm.isLutOverrideActive());

	// Disabling kill switch while active exits cleanly & sets pending restore.
	CHECK(pm.enter(gp, anchor));
	CHECK(pm.setFovDeg(105.0f));
	CHECK(pm.setExposureBiasEv(-2.5f));
	pm.setEnabled(false);
	CHECK(!pm.isActive());
	CHECK(pm.getExitCount() == 2u);
	CHECK(pm.hasPendingRestore());

	PhotoModeCameraState restored2;
	restored2.positionWorld = PhotoVec3(999.0f, 999.0f, 999.0f);
	restored2.settings.lutPresetIndex = swg::nextgen::photomode::PML_Tritan;
	CHECK(pm.consumePendingRestore(restored2));
	CHECK(!pm.hasPendingRestore());
	CHECK(stateExactBitEq(restored2, gp));
	CHECK(!pm.consumePendingRestore(restored2));

	++g_testsPassed;
}

void testSphericalLeashStrict15Meters()
{
	// Config trying to exceed 15 m must be hard-clamped to 15.0 m.
	PhotoModeConfig cfg;
	cfg.maxLeashRadiusMeters = 500.0f;
	PhotoModeController pm(cfg);
	CHECK(pm.getConfig().maxLeashRadiusMeters <= 15.0f);
	CHECK(approxEq(pm.getConfig().maxLeashRadiusMeters, 15.0f, 1.0e-5f));

	// NaN / Inf / negative config leash must sanitize safely inside [0, 15].
	cfg.maxLeashRadiusMeters = makePosInf();
	pm.setConfig(cfg);
	CHECK(pm.getConfig().maxLeashRadiusMeters <= 15.0f);

	cfg.maxLeashRadiusMeters = makeNaN();
	pm.setConfig(cfg);
	CHECK(pm.getConfig().maxLeashRadiusMeters <= 15.0f);

	cfg.maxLeashRadiusMeters = -10.0f;
	pm.setConfig(cfg);
	CHECK(approxEq(pm.getConfig().maxLeashRadiusMeters, 0.0f, 1.0e-6f));

	cfg.maxLeashRadiusMeters = 15.0f;
	cfg.moveSpeedMetersPerSec = 30.0f;
	pm.setConfig(cfg);
	pm.setEnabled(true);

	// Enter from 200 m away: initial camera must immediately be <= 15.0 m.
	PhotoModeCameraState farCam = makeSampleGameplayCamera();
	farCam.positionWorld = PhotoVec3(200.0f, 80.0f, -150.0f);
	const PhotoVec3 anchor(0.0f, 1.5f, 0.0f);
	CHECK(pm.enter(farCam, anchor));
	CHECK(pm.getDistanceFromAnchorMeters() <= 15.0f);
	CHECK(vecDist(pm.getCameraState().positionWorld, anchor) <= 15.0f);

	// Exit still restores exact original 200 m gameplay camera.
	PhotoModeCameraState out;
	CHECK(pm.exit(out));
	CHECK(stateExactBitEq(out, farCam));

	// Re-enter at large SWG world coordinates and hammer pan/elevation for 2000 frames.
	const PhotoVec3 worldAnchor(7420.25f, 128.5f, -6890.75f);
	PhotoModeCameraState localCam;
	localCam.positionWorld = PhotoVec3(7420.25f, 130.0f, -6895.0f);
	CHECK(pm.enter(localCam, worldAnchor));

	PhotoModeInput in;
	in.panRight = 1.0f;
	in.panForward = 1.0f;
	in.elevation = 1.0f;
	for (int i = 0; i < 2000; ++i)
	{
		const PhotoModeCameraState st = pm.update(in, worldAnchor, 0.05f);
		CHECK(stateAllFinite(st));
		CHECK(vecDist(st.positionWorld, worldAnchor) <= 15.0f);
		CHECK(pm.getDistanceFromAnchorMeters() <= 15.0f);
	}

	// Direct setPositionWorld with extreme finite values must stay <= 15.0 m.
	CHECK(pm.setPositionWorld(PhotoVec3(1.0e30f, -1.0e30f, 1.0e30f)));
	CHECK(stateAllFinite(pm.getCameraState()));
	CHECK(vecDist(pm.getCameraState().positionWorld, worldAnchor) <= 15.0f);

	// Extreme pan delta must not overflow or escape leash.
	CHECK(pm.panLocal(FLT_MAX * 0.5f, FLT_MAX * 0.5f, -FLT_MAX * 0.5f));
	CHECK(stateAllFinite(pm.getCameraState()));
	CHECK(vecDist(pm.getCameraState().positionWorld, worldAnchor) <= 15.0f);

	// Moving anchor shifts camera back inside <= 15.0 m immediately.
	const PhotoVec3 shiftedAnchor(7500.0f, 140.0f, -6800.0f);
	CHECK(pm.setAnchorWorld(shiftedAnchor));
	CHECK(vecDist(pm.getCameraState().positionWorld, shiftedAnchor) <= 15.0f);

	// Zero-radius clamp snaps strictly to anchor.
	const PhotoVec3 zeroClamped = PhotoModeController::clampToLeashSphere(
		PhotoVec3(10.0f, 20.0f, 30.0f),
		PhotoVec3(1.0f, 2.0f, 3.0f),
		0.0f);
	CHECK(approxEq(zeroClamped.x, 1.0f, 1.0e-6f));
	CHECK(approxEq(zeroClamped.y, 2.0f, 1.0e-6f));
	CHECK(approxEq(zeroClamped.z, 3.0f, 1.0e-6f));

	++g_testsPassed;
}

void testOrbitPanLookAndBasis()
{
	// Verify SWG LH Y-up +Z forward orthonormal basis at multiple orientations.
	PhotoVec3 r, u, f;
	PhotoModeController::computeBasis(0.0f, 0.0f, 0.0f, r, u, f);
	CHECK(approxEq(r.x, 1.0f, 1.0e-5f) && approxEq(r.y, 0.0f, 1.0e-5f) && approxEq(r.z, 0.0f, 1.0e-5f));
	CHECK(approxEq(u.x, 0.0f, 1.0e-5f) && approxEq(u.y, 1.0f, 1.0e-5f) && approxEq(u.z, 0.0f, 1.0e-5f));
	CHECK(approxEq(f.x, 0.0f, 1.0e-5f) && approxEq(f.y, 0.0f, 1.0e-5f) && approxEq(f.z, 1.0f, 1.0e-5f));

	PhotoModeController::computeBasis(43.0f, -21.0f, 33.0f, r, u, f);
	CHECK(approxEq(vecLen(r), 1.0f, 1.0e-5f));
	CHECK(approxEq(vecLen(u), 1.0f, 1.0e-5f));
	CHECK(approxEq(vecLen(f), 1.0f, 1.0e-5f));
	CHECK(approxEq(vecDot(r, u), 0.0f, 1.0e-5f));
	CHECK(approxEq(vecDot(r, f), 0.0f, 1.0e-5f));
	CHECK(approxEq(vecDot(u, f), 0.0f, 1.0e-5f));

	// Verify orbit preserves radius and faces anchor avatar.
	PhotoModeController pm;
	pm.setEnabled(true);
	const PhotoVec3 anchor(0.0f, 0.0f, 0.0f);
	PhotoModeCameraState gp;
	gp.positionWorld = PhotoVec3(0.0f, 0.0f, -8.0f);
	gp.yawDeg = 0.0f;
	gp.pitchDeg = 0.0f;
	CHECK(pm.enter(gp, anchor));

	CHECK(pm.orbitAroundAnchor(90.0f, 0.0f));
	CHECK(approxEq(pm.getDistanceFromAnchorMeters(), 8.0f, 1.0e-3f));
	// Azimuth went from 180 deg (-Z) to -90 deg (-X), so camera faces +X (yaw = +90).
	CHECK(approxEq(pm.getCameraState().positionWorld.x, -8.0f, 1.0e-3f));
	CHECK(approxEq(pm.getCameraState().positionWorld.z, 0.0f, 1.0e-3f));
	CHECK(approxEq(pm.getCameraState().yawDeg, 90.0f, 1.0e-3f));

	// Pitch clamped safely to avoid gimbal lock.
	CHECK(pm.orbitAroundAnchor(0.0f, 500.0f));
	CHECK(pm.getCameraState().pitchDeg <= 85.0f && pm.getCameraState().pitchDeg >= -85.0f);
	CHECK(pm.getDistanceFromAnchorMeters() <= 15.0f);

	// Reset pose returns to gameplay pose inside leash.
	CHECK(pm.resetPoseToGameplay());
	CHECK(approxEq(pm.getCameraState().positionWorld.z, -8.0f, 1.0e-4f));
	CHECK(approxEq(pm.getCameraState().yawDeg, 0.0f, 1.0e-4f));

	// Reset settings returns defaults (keeping hideHudOnEnter).
	CHECK(pm.setFovDeg(30.0f));
	CHECK(pm.setRollDeg(30.0f));
	CHECK(pm.setExposureBiasEv(2.0f));
	CHECK(pm.resetSettingsToDefaults());
	CHECK(approxEq(pm.getCameraState().settings.fovDeg, 60.0f, 1.0e-5f));
	CHECK(approxEq(pm.getCameraState().settings.rollDeg, 0.0f, 1.0e-5f));
	CHECK(approxEq(pm.getCameraState().settings.exposureBiasEv, 0.0f, 1.0e-5f));
	CHECK(pm.isHudHidden());

	++g_testsPassed;
}

void testOpticalControlsAndLutPresets()
{
	PhotoModeController pm;
	pm.setEnabled(true);
	const PhotoModeCameraState gp = makeSampleGameplayCamera();
	CHECK(pm.enter(gp, PhotoVec3(123.456f, 7.89f, -32.125f)));

	// FOV [20, 110]
	CHECK(pm.setFovDeg(5.0f));
	CHECK(approxEq(pm.getCameraState().settings.fovDeg, 20.0f, 1.0e-5f));
	CHECK(pm.setFovDeg(250.0f));
	CHECK(approxEq(pm.getCameraState().settings.fovDeg, 110.0f, 1.0e-5f));
	CHECK(pm.setFovDeg(55.5f));
	CHECK(approxEq(pm.getCameraState().settings.fovDeg, 55.5f, 1.0e-5f));

	// Roll [-45, +45]
	CHECK(pm.setRollDeg(-90.0f));
	CHECK(approxEq(pm.getCameraState().settings.rollDeg, -45.0f, 1.0e-5f));
	CHECK(pm.setRollDeg(90.0f));
	CHECK(approxEq(pm.getCameraState().settings.rollDeg, 45.0f, 1.0e-5f));

	// DoF Aperture [f/1.4, f/22]
	CHECK(pm.setApertureFStop(0.5f));
	CHECK(approxEq(pm.getCameraState().settings.apertureFStop, 1.4f, 1.0e-5f));
	CHECK(pm.setApertureFStop(64.0f));
	CHECK(approxEq(pm.getCameraState().settings.apertureFStop, 22.0f, 1.0e-5f));

	// Focus distance [0.25, 500] and focusOnAnchor()
	CHECK(pm.setFocusDistanceMeters(0.01f));
	CHECK(approxEq(pm.getCameraState().settings.focusDistanceMeters, 0.25f, 1.0e-5f));
	CHECK(pm.setFocusDistanceMeters(10000.0f));
	CHECK(approxEq(pm.getCameraState().settings.focusDistanceMeters, 500.0f, 1.0e-5f));
	CHECK(pm.focusOnAnchor());
	CHECK(approxEq(pm.getCameraState().settings.focusDistanceMeters, 10.0f, 1.0e-3f));

	// Exposure bias [-3, +3 EV] and linear multiplier 2^EV
	CHECK(pm.setExposureBiasEv(-10.0f));
	CHECK(approxEq(pm.getCameraState().settings.exposureBiasEv, -3.0f, 1.0e-5f));
	CHECK(approxEq(pm.getExposureMultiplier(), 0.125f, 1.0e-5f));
	CHECK(pm.setExposureBiasEv(0.0f));
	CHECK(approxEq(pm.getExposureMultiplier(), 1.0f, 1.0e-5f));
	CHECK(pm.setExposureBiasEv(10.0f));
	CHECK(approxEq(pm.getCameraState().settings.exposureBiasEv, 3.0f, 1.0e-5f));
	CHECK(approxEq(pm.getExposureMultiplier(), 8.0f, 1.0e-5f));

	// HUD-hide toggle
	CHECK(pm.setHideHud(false));
	CHECK(!pm.isHudHidden());
	CHECK(pm.setHideHud(true));
	CHECK(pm.isHudHidden());

	// All 9 LUT presets + names + invalid clamping
	CHECK(PhotoModeController::lutPresetCount() == 9);
	const char * expectedNames[9] = {
		"Neutral", "ACES", "Tatooine", "Hoth", "Cantina",
		"Station", "Protan", "Deutan", "Tritan"
	};
	for (int i = 0; i < 9; ++i)
	{
		CHECK(std::strcmp(PhotoModeController::getLutPresetName(i), expectedNames[i]) == 0);
		CHECK(pm.setLutOverride(true, i));
		CHECK(pm.isLutOverrideActive());
		CHECK(pm.getLutPresetIndex() == i);
	}
	CHECK(std::strcmp(PhotoModeController::getLutPresetName(-1), "Neutral") == 0);
	CHECK(std::strcmp(PhotoModeController::getLutPresetName(99), "Neutral") == 0);
	CHECK(pm.setLutPresetIndex(-5));
	CHECK(pm.getLutPresetIndex() == swg::nextgen::photomode::PML_Neutral);
	CHECK(pm.setLutPresetIndex(999));
	CHECK(pm.getLutPresetIndex() == swg::nextgen::photomode::PML_Neutral);
	CHECK(pm.setLutOverrideEnabled(false));
	CHECK(!pm.isLutOverrideActive());

	++g_testsPassed;
}

void testNaNInfAndNegativeDtSanitization()
{
	const float nan  = makeNaN();
	const float pinf = makePosInf();
	const float ninf = makeNegInf();

	PhotoModeController pm;
	pm.setEnabled(true);

	PhotoModeCameraState poison;
	poison.positionWorld = PhotoVec3(nan, pinf, ninf);
	poison.yawDeg = nan;
	poison.pitchDeg = pinf;
	poison.settings.fovDeg = nan;
	poison.settings.rollDeg = ninf;
	poison.settings.apertureFStop = pinf;
	poison.settings.focusDistanceMeters = nan;
	poison.settings.exposureBiasEv = pinf;
	poison.settings.lutPresetIndex = -42;

	CHECK(pm.enter(poison, PhotoVec3(nan, ninf, pinf)));
	CHECK(stateAllFinite(pm.getCameraState()));
	CHECK(pm.getDistanceFromAnchorMeters() <= 15.0f);
	CHECK(pm.getLutPresetIndex() == swg::nextgen::photomode::PML_Neutral);

	// Record valid state, then hit every input/dt/setter with NaN/Inf/negative dt.
	const PhotoModeCameraState baseline = pm.getCameraState();

	PhotoModeInput badIn;
	badIn.panRight = nan;
	badIn.panForward = pinf;
	badIn.elevation = ninf;
	badIn.lookYaw = nan;
	badIn.lookPitch = pinf;
	badIn.orbitYaw = ninf;
	badIn.orbitPitch = nan;
	badIn.fovDeltaDeg = nan;
	badIn.rollDeltaDeg = pinf;
	badIn.exposureDeltaEv = ninf;
	badIn.focusDeltaMeters = nan;
	badIn.apertureDeltaStop = pinf;

	const float badDts[5] = { nan, pinf, ninf, -1.0f, 0.0f };
	for (int i = 0; i < 5; ++i)
	{
		const PhotoModeCameraState st = pm.update(badIn, PhotoVec3(nan, pinf, ninf), badDts[i]);
		CHECK(stateAllFinite(st));
		CHECK(pm.getDistanceFromAnchorMeters() <= 15.0f);
		CHECK(stateExactBitEq(st, baseline));
	}

	CHECK(pm.setFovDeg(nan));
	CHECK(pm.setRollDeg(pinf));
	CHECK(pm.setApertureFStop(ninf));
	CHECK(pm.setFocusDistanceMeters(nan));
	CHECK(pm.setExposureBiasEv(pinf));
	CHECK(!pm.setPositionWorld(PhotoVec3(nan, 0.0f, 0.0f)));
	CHECK(!pm.setAnchorWorld(PhotoVec3(0.0f, pinf, 0.0f)));
	CHECK(pm.panLocal(nan, pinf, ninf));
	CHECK(pm.look(nan, pinf));
	CHECK(pm.orbitAroundAnchor(ninf, nan));

	CHECK(stateAllFinite(pm.getCameraState()));
	CHECK(stateExactBitEq(pm.getCameraState(), baseline));

	// Huge finite dt must be clamped to maxDtSec (default 0.1s).
	PhotoModeInput moveIn;
	moveIn.panForward = 1.0f;
	const PhotoModeCameraState moved = pm.update(moveIn, PhotoVec3(0.0f, 0.0f, 0.0f), 1000.0f);
	CHECK(stateAllFinite(moved));
	// maxSpeed = 6.0 m/s * maxDt = 0.1 s => 0.6 m movement (far below 15 m).
	CHECK(approxEq(pm.getDistanceFromAnchorMeters(), 0.6f, 1.0e-4f));

	++g_testsPassed;
}

void testZeroHeapAllocations()
{
	g_allocCount = 0;
	g_trackAllocs = true;

	PhotoModeConfig cfg;
	PhotoModeController pm(cfg);
	pm.setEnabled(true);
	const PhotoModeCameraState gp = makeSampleGameplayCamera();
	const PhotoVec3 anchor(120.0f, 6.0f, -40.0f);
	CHECK(pm.enter(gp, anchor));

	PhotoModeInput in;
	in.panRight = 0.5f;
	in.panForward = 0.3f;
	in.elevation = 0.2f;
	in.orbitYaw = 0.4f;
	in.lookPitch = -0.1f;
	for (int i = 0; i < 1000; ++i)
	{
		(void)pm.update(in, anchor, 0.016f);
		(void)pm.setLutPresetIndex(i % 9);
		(void)PhotoModeController::getLutPresetName(i % 9);
		(void)pm.getExposureMultiplier();
	}

	PhotoModeCameraState restored;
	CHECK(pm.exit(restored));

	g_trackAllocs = false;
	CHECK(g_allocCount == 0);

	++g_testsPassed;
}

} // anonymous namespace

int main()
{
	testKillSwitchAndExactRestore();
	testSphericalLeashStrict15Meters();
	testOrbitPanLookAndBasis();
	testOpticalControlsAndLutPresets();
	testNaNInfAndNegativeDtSanitization();
	testZeroHeapAllocations();

	std::printf("PhotoModeController tests: %d passed, %d failed\n", g_testsPassed, g_testsFailed);
	return (g_testsFailed == 0) ? 0 : 1;
}
