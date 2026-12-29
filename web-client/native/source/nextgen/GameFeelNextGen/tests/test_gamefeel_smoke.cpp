// ======================================================================
// test_gamefeel_smoke.cpp
// Standalone smoke test for GameFeelNextGen Wave 3 wire-up verification.
// Compiles under C++11 (g++ and x86_64-w64-mingw32-g++) with -Wall -Wextra -Werror.
// Does not touch SWG engine headers, Clock, user.cfg, or SwgClient_r.exe.
// ======================================================================

#include "../EasingCurves.h"
#include "../TraumaCameraShake.h"
#include "../CameraDynamics.h"
#include "../CosmeticHitStop.h"
#include "../XInputHaptics.h"
#include "../ImpactFrameController.h"

#include <cassert>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <limits>
#include <new>

using namespace swg::nextgen::gamefeel;

#if !defined(__SANITIZE_ADDRESS__)
static bool g_trackAllocs = false;
static unsigned long g_allocCount = 0ul;

void * operator new(std::size_t size)
{
	if (g_trackAllocs)
		++g_allocCount;
	void * p = std::malloc(size ? size : 1u);
	if (!p)
		throw std::bad_alloc();
	return p;
}

void operator delete(void * p) throw()
{
	std::free(p);
}

void * operator new[](std::size_t size)
{
	if (g_trackAllocs)
		++g_allocCount;
	void * p = std::malloc(size ? size : 1u);
	if (!p)
		throw std::bad_alloc();
	return p;
}

void operator delete[](void * p) throw()
{
	std::free(p);
}
#endif

static void testTraumaShake()
{
	TraumaCameraShake shake;
	shake.addTrauma(0.8f);
	CameraShakeOffset off = shake.update(0.016f);
	assert(shake.isShaking());
	assert(std::fabs(off.rollRad) <= shake.getConfig().maxRollRad + 1.0e-5f);

	// Explosion radial attenuation & zeroing outside radius
	const float addedOut = shake.addExplosionTrauma(1.0f, Vec3(100.0f, 0.0f, 0.0f), Vec3(0.0f, 0.0f, 0.0f), 5.0f, 50.0f);
	assert(addedOut == 0.0f);
	const float addedIn = shake.addExplosionTrauma(0.5f, Vec3(2.0f, 0.0f, 0.0f), Vec3(0.0f, 0.0f, 0.0f), 5.0f, 50.0f);
	assert(addedIn > 0.49f);

	// UI/photo-mode disable/reset clears output immediately
	shake.setEnabled(false);
	CameraShakeOffset zeroOff = shake.update(0.016f);
	assert(zeroOff.yawRad == 0.0f && zeroOff.pitchRad == 0.0f && zeroOff.rollRad == 0.0f);
	assert(lengthSq(zeroOff.translation) == 0.0f);
	shake.setEnabled(true);
	shake.reset();
	assert(!shake.isShaking());

	// Legacy jitter single-tick exact expiry (0.40s / 0.01s = 40 ticks)
	shake.triggerLegacyJitter(Vec3(1.0f, 0.0f, 0.0f), 0.40f, 0.02f, 12.0f);
	for (int i = 0; i < 40; ++i)
		shake.update(0.01f);
	assert(shake.getTrauma() >= 0.0f);
}

static void testCameraDynamics()
{
	CameraFollowSmoother smoother;
	CameraFollowTarget tgt;
	tgt.position_w = Vec3(0.0f, 0.0f, 0.0f);
	tgt.zoom = 5.0f;
	smoother.snapTo(tgt);

	tgt.position_w = Vec3(50.0f, 0.0f, 0.0f);
	CameraFollowOutput out = smoother.update(tgt, 0.016f);
	// Hard tether prevents camera from lagging beyond maxPositionLagMeters (6.0f default)
	assert(std::fabs(tgt.position_w.x - out.position_w.x) <= smoother.getConfig().maxPositionLagMeters + 1.0e-3f);

	CameraLookAhead la;
	Vec3 offset = la.update(Vec3(0.0f, 0.0f, 0.0f), Vec3(0.0f, 0.0f, 20.0f), true, Vec3(0.0f, 0.0f, 25.0f), 0.05f);
	assert(offset.z > 0.0f);
	assert(length(offset) <= la.getConfig().maxCombinedMeters + 1.0e-4f);

	DynamicFovController fov;
	fov.reset(60.0f);
	fov.addFovKick(4.0f);
	const float widened = fov.updateDeg(60.0f, 35.0f, false, true, 0.05f);
	assert(widened > 64.0f && widened <= fov.getConfig().maxFovDeg);
}

static void testCosmeticHitStop()
{
	// 1-2 frame crit configuration at 60 FPS (16ms - 32ms)
	CosmeticHitStopConfig cfg;
	cfg.minDurationSec = 0.016f;
	cfg.maxDurationSec = 0.034f;
	cfg.criticalDurationSec = 0.032f;
	CosmeticHitStop hs(cfg);

	const uint64_t attacker = 1001ull;
	const uint64_t target   = 2002ull;
	hs.triggerPair(attacker, target, HSS_Critical, 0.75f);
	assert(hs.isFrozen(attacker));
	assert(hs.isFrozen(target));
	assert(hs.resolveVisualAlterDt(attacker, 0.016f) == 0.0f);
	assert(hs.resolveVisualAlterDt(3003ull, 0.016f) == 0.016f);

	hs.update(0.025f);
	assert(!hs.isFrozen(attacker)); // ~24ms attacker freeze already thawed
	assert(hs.isFrozen(target));    // ~32ms target freeze still active

	hs.update(0.016f);
	assert(!hs.isFrozen(target));
	assert(hs.resolveVisualAlterDt(target, 0.016f) == 0.016f);

	// Retrigger cooldown blocks immediate spam
	assert(!hs.triggerSingle(target, 0.032f, true));
}

static void testXInputHaptics()
{
	XInputHaptics haptics;
	// Initialize is a clean no-op when DLL/controller is absent
	(void)haptics.initialize();
	haptics.triggerEvent(HE_BlasterFire, 1.0f);
	const float atten = haptics.triggerExplosion(1.0f, 10.0f, 5.0f, 50.0f);
	assert(atten > 0.0f && atten < 1.0f);
	haptics.update(0.016f); // tick 0 evaluates at elapsedSec == 0 (attack ramp starts at 0)
	haptics.update(0.016f); // tick 1 evaluates at elapsedSec == 0.016f (post-attack)
	assert(haptics.getCurrentLeftMotor() > 0.0f);
	haptics.stopAll();
	assert(haptics.getCurrentLeftMotor() == 0.0f);
	assert(haptics.getCurrentRightMotor() == 0.0f);
	haptics.shutdown();
}

static void assertImpactStateNeutral(const ImpactFrameState & st)
{
	assert(!st.active);
	assert(st.pulseIntensity == 0.0f);
	assert(st.desaturation == 0.0f);
	assert(st.contrastMultiplier == 1.0f);
	assert(st.exposureMultiplier == 1.0f);
	assert(st.tintStrength == 0.0f);
	assert(st.tintR == 1.0f);
	assert(st.tintG == 1.0f);
	assert(st.tintB == 1.0f);
}

static void assertImpactStateFinite(const ImpactFrameState & st)
{
	assert(std::isfinite(st.pulseIntensity) && st.pulseIntensity >= 0.0f && st.pulseIntensity <= 1.0f);
	assert(std::isfinite(st.desaturation) && st.desaturation >= 0.0f && st.desaturation <= 1.0f);
	assert(std::isfinite(st.contrastMultiplier) && st.contrastMultiplier >= 1.0f);
	assert(std::isfinite(st.exposureMultiplier) && st.exposureMultiplier >= 1.0f);
	assert(std::isfinite(st.tintStrength) && st.tintStrength >= 0.0f && st.tintStrength <= 1.0f);
	assert(std::isfinite(st.tintR) && std::isfinite(st.tintG) && std::isfinite(st.tintB));
}

static void testImpactFrameController()
{
	// 1. Default disabled & neutral output
	ImpactFrameController ctrl;
	assert(!ctrl.isEnabled());
	assert(!ctrl.isActive());
	assert(!ctrl.isOnCooldown());
	assertImpactStateNeutral(ctrl.getState());

	assert(!ctrl.trigger(IPK_Critical));
	assert(!ctrl.triggerHeavy(1.0f));
	assert(!ctrl.triggerCritical(1.0f));
	assert(!ctrl.triggerCustom(1.0f, 0.050f));
	assert(!ctrl.isActive());
	assert(!ctrl.isOnCooldown());
	assertImpactStateNeutral(ctrl.update(0.016f));

	// 2. Hard <= 60 ms duration bound & subtle scalar outputs
	ImpactFrameConfig cfg;
	cfg.maxDurationSec = 0.500f;       // must clamp to 0.060s
	cfg.criticalDurationSec = 0.250f;  // must clamp to 0.060s
	cfg.heavyDurationSec = 0.040f;
	cfg.cooldownSec = 0.200f;
	cfg.decayCurve = IPDC_QuadOut;
	ctrl.setConfig(cfg);
	assert(ctrl.getConfig().maxDurationSec <= ImpactFrameController::hardMaxDurationSec() + 1.0e-6f);
	assert(ctrl.getConfig().criticalDurationSec <= ImpactFrameController::hardMaxDurationSec() + 1.0e-6f);

	ctrl.setEnabled(true);
	assert(ctrl.isEnabled());
	assert(ctrl.triggerCustom(1.0f, 5.0f)); // excessive duration must clamp to <= 60ms
	assert(ctrl.isActive());
	assert(ctrl.isOnCooldown());
	assert(ctrl.getRemainingTimeSec() <= 0.060f + 1.0e-6f);
	assert(ctrl.getRemainingTimeSec() > 0.059f);
	assert(std::fabs(ctrl.getPulseIntensity() - 1.0f) < 1.0e-5f);
	assert(ctrl.getDesaturation() > 0.0f && ctrl.getDesaturation() <= cfg.maxDesaturation + 1.0e-5f);
	assert(ctrl.getContrastMultiplier() > 1.0f && ctrl.getContrastMultiplier() <= 1.0f + cfg.maxContrastBoost + 1.0e-5f);
	assert(ctrl.getExposureMultiplier() > 1.0f && ctrl.getExposureMultiplier() <= 1.0f + cfg.maxExposureTintDelta + 1.0e-5f);
	assert(ctrl.getTintStrength() > 0.0f && ctrl.getTintStrength() <= cfg.maxTintStrength + 1.0e-5f);

	// 3. Cooldown enforcement: blocked while active & after expiry until cooldown elapses
	assert(!ctrl.trigger(IPK_Critical));
	assert(!ctrl.triggerHeavy(1.0f));
	ImpactFrameState mid = ctrl.update(0.030f);
	assertImpactStateFinite(mid);
	assert(mid.active);
	assert(mid.pulseIntensity > 0.0f && mid.pulseIntensity < 1.0f);
	assert(!ctrl.trigger(IPK_Critical));

	ImpactFrameState ended = ctrl.update(0.030f); // total 60ms -> pulse expires
	assertImpactStateNeutral(ended);
	assert(!ctrl.isActive());
	assert(ctrl.isOnCooldown());
	assert(!ctrl.trigger(IPK_Critical)); // still cooling down (140ms left)

	(void)ctrl.update(0.100f); // 40ms cooldown left (clamped to maxDt=0.100s)
	assert(ctrl.isOnCooldown());
	assert(!ctrl.trigger(IPK_Heavy));

	(void)ctrl.update(0.041f); // cooldown elapsed
	assert(!ctrl.isOnCooldown());
	assert(ctrl.triggerHeavy(1.0f));
	assert(ctrl.isActive());
	assert(std::fabs(ctrl.getPulseIntensity() - cfg.heavyIntensity) < 1.0e-5f);

	// Zero-cooldown still blocks retrigger while active so pulse cannot exceed 60ms
	ImpactFrameConfig zeroCdCfg;
	zeroCdCfg.cooldownSec = 0.0f;
	zeroCdCfg.heavyDurationSec = 0.030f;
	ctrl.reset();
	ctrl.setConfig(zeroCdCfg);
	assert(ctrl.trigger(IPK_Heavy));
	assert(!ctrl.trigger(IPK_Heavy));
	assertImpactStateNeutral(ctrl.update(0.030f));
	assert(ctrl.trigger(IPK_Heavy));
	ctrl.reset();

	// 4. Decay curves: monotonic decrease and exact analytical midpoint checks
	const ImpactPulseDecayCurve curves[4] = { IPDC_Linear, IPDC_QuadOut, IPDC_CubicOut, IPDC_ExpoOut };
	for (int c = 0; c < 4; ++c)
	{
		ImpactFrameConfig curveCfg;
		curveCfg.decayCurve = curves[c];
		curveCfg.criticalDurationSec = 0.060f;
		curveCfg.criticalIntensity = 1.0f;
		curveCfg.cooldownSec = 0.0f;
		ctrl.setConfig(curveCfg);
		assert(ctrl.trigger(IPK_Critical));

		float prev = ctrl.getPulseIntensity();
		assert(std::fabs(prev - 1.0f) < 1.0e-5f);
		for (int step = 1; step <= 6; ++step)
		{
			ImpactFrameState st = ctrl.update(0.005f); // up to 30ms = midpoint u=0.5
			assertImpactStateFinite(st);
			assert(st.pulseIntensity <= prev);
			prev = st.pulseIntensity;
		}
		if (curves[c] == IPDC_Linear)
			assert(std::fabs(prev - 0.50f) < 1.0e-4f);
		else if (curves[c] == IPDC_QuadOut)
			assert(std::fabs(prev - 0.25f) < 1.0e-4f);
		else if (curves[c] == IPDC_CubicOut)
			assert(std::fabs(prev - 0.125f) < 1.0e-4f);
		else if (curves[c] == IPDC_ExpoOut)
			assert(prev > 0.0f && prev < 0.50f);

		for (int step = 7; step <= 11; ++step)
		{
			ImpactFrameState st = ctrl.update(0.005f); // 35..55ms
			assertImpactStateFinite(st);
			assert(st.pulseIntensity <= prev);
			prev = st.pulseIntensity;
		}
		ImpactFrameState done = ctrl.update(0.006f); // 61ms -> expired
		assertImpactStateNeutral(done);
	}

	// 5. NaN / Inf / negative / zero dt & parameter sanitization
	const float qNaN = std::numeric_limits<float>::quiet_NaN();
	const float pInf = std::numeric_limits<float>::infinity();
	const float nInf = -std::numeric_limits<float>::infinity();

	ImpactFrameConfig poisonCfg;
	poisonCfg.maxDurationSec = qNaN;
	poisonCfg.heavyDurationSec = pInf;
	poisonCfg.criticalDurationSec = -1.0f;
	poisonCfg.heavyIntensity = qNaN;
	poisonCfg.criticalIntensity = pInf;
	poisonCfg.cooldownSec = nInf;
	poisonCfg.maxDesaturation = qNaN;
	poisonCfg.maxContrastBoost = pInf;
	poisonCfg.maxExposureTintDelta = nInf;
	poisonCfg.maxTintStrength = qNaN;
	poisonCfg.tintR = pInf;
	poisonCfg.tintG = qNaN;
	poisonCfg.tintB = nInf;
	poisonCfg.maxDt = qNaN;
	ctrl.setConfig(poisonCfg);
	assert(std::isfinite(ctrl.getConfig().maxDurationSec) && ctrl.getConfig().maxDurationSec <= 0.060f);
	assert(std::isfinite(ctrl.getConfig().heavyIntensity));
	assert(std::isfinite(ctrl.getConfig().cooldownSec));

	ImpactFrameConfig cleanCfg;
	cleanCfg.criticalDurationSec = 0.050f;
	cleanCfg.cooldownSec = 0.200f;
	cleanCfg.decayCurve = IPDC_Linear;
	ctrl.setConfig(cleanCfg);

	assert(!ctrl.triggerCustom(qNaN, 0.040f));
	assert(!ctrl.triggerCustom(1.0f, qNaN));
	assert(!ctrl.triggerCustom(pInf, 0.040f));
	assert(!ctrl.triggerCustom(1.0f, pInf));
	assert(!ctrl.triggerCustom(-0.5f, 0.040f));
	assert(!ctrl.triggerCustom(1.0f, -0.040f));
	assert(!ctrl.triggerHeavy(qNaN));
	assert(!ctrl.triggerCritical(nInf));
	assert(!ctrl.isActive());

	assert(ctrl.trigger(IPK_Critical));
	const float beforeBadDt = ctrl.getPulseIntensity();
	const float remBeforeBadDt = ctrl.getRemainingTimeSec();
	const float cdBeforeBadDt = ctrl.getCooldownRemainingSec();

	const float badDts[5] = { qNaN, pInf, nInf, -0.016f, 0.0f };
	for (int i = 0; i < 5; ++i)
	{
		ImpactFrameState st = ctrl.update(badDts[i]);
		assertImpactStateFinite(st);
		assert(st.active);
		assert(st.pulseIntensity == beforeBadDt);
		assert(ctrl.getRemainingTimeSec() == remBeforeBadDt);
		assert(ctrl.getCooldownRemainingSec() == cdBeforeBadDt);
	}

	// 6. Clean reset, disable switch, intensity scale & live maxDuration clamp
	ctrl.setEnabled(false);
	assert(!ctrl.isEnabled());
	assert(!ctrl.isActive());
	assert(!ctrl.isOnCooldown());
	assertImpactStateNeutral(ctrl.getState());

	ctrl.setEnabled(true);
	assert(!ctrl.isActive());
	assert(!ctrl.isOnCooldown());
	assertImpactStateNeutral(ctrl.getState());

	ctrl.setIntensityScale(0.5f);
	assert(ctrl.trigger(IPK_Critical));
	assert(std::fabs(ctrl.getPulseIntensity() - 0.5f) < 1.0e-5f);
	ctrl.setIntensityScale(0.0f);
	assert(!ctrl.isActive());
	assertImpactStateNeutral(ctrl.getState());
	ctrl.setIntensityScale(1.0f);
	ctrl.reset();
	assert(ctrl.isEnabled());
	assert(!ctrl.isActive());
	assert(!ctrl.isOnCooldown());

	assert(ctrl.triggerCustom(1.0f, 0.060f));
	ImpactFrameConfig tightCfg = cleanCfg;
	tightCfg.maxDurationSec = 0.020f;
	ctrl.setConfig(tightCfg);
	assert(ctrl.getRemainingTimeSec() <= 0.020f + 1.0e-6f);
	assertImpactStateNeutral(ctrl.update(0.020f));

	// 7. Zero steady-state heap allocations
	ImpactFrameConfig perfCfg;
	perfCfg.cooldownSec = 0.0f;
	perfCfg.criticalDurationSec = 0.040f;
	ctrl.reset();
	ctrl.setConfig(perfCfg);
	ctrl.setEnabled(true);

#if !defined(__SANITIZE_ADDRESS__)
	g_allocCount = 0ul;
	g_trackAllocs = true;
#endif
	for (int frame = 0; frame < 10000; ++frame)
	{
		if ((frame % 5) == 0)
			(void)ctrl.triggerCritical(0.9f);
		ImpactFrameState st = ctrl.update(0.016f);
		assert(st.pulseIntensity >= 0.0f && st.pulseIntensity <= 1.0f);
		if ((frame % 1000) == 999)
			ctrl.reset();
	}
#if !defined(__SANITIZE_ADDRESS__)
	g_trackAllocs = false;
	assert(g_allocCount == 0ul);
#endif
}

int main()
{
	testTraumaShake();
	testCameraDynamics();
	testCosmeticHitStop();
	testXInputHaptics();
	testImpactFrameController();
	std::printf("GAMEFEEL WIREUP SMOKE TESTS PASSED\n");
	return 0;
}
