// ======================================================================
//
// test_frame_pacing_telemetry.cpp
//
// Standalone unit test suite for FramePacingTelemetry.
// Verifies statistical accuracy, ring-buffer wraparound, hitch detection,
// NaN/Inf/negative sanitization, kill switch, reset, limiter precision,
// and zero heap allocations.
//
// Strictly C++98, C++11, and VS2013 (v120) compatible.
//
// ======================================================================

#include "../FramePacingTelemetry.h"

#include <cfloat>
#include <climits>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <limits>
#include <new>

using swg::nextgen::pacing::FramePacingSnapshot;
using swg::nextgen::pacing::FramePacingTelemetry;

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

bool nearD(double a, double b, double eps)
{
	return std::fabs(a - b) <= eps;
}

bool isFiniteLocal(double x)
{
#if defined(_MSC_VER) && (_MSC_VER < 1900)
	return (_isnan(x) == 0) && (_finite(x) != 0);
#elif (__cplusplus >= 201103L) || (defined(_MSC_VER) && (_MSC_VER >= 1900))
	return std::isfinite(x) != 0;
#else
	return (x == x) && ((x - x) == 0.0);
#endif
}

void testEmptyState()
{
	FramePacingTelemetry t;
	CHECK(t.isEnabled());
	CHECK(t.getCapacity() == 1024);
	CHECK(t.getSampleCount() == 0);
	CHECK(t.getTotalFramesRecorded() == 0);
	CHECK(t.getRejectedSamples() == 0);

	FramePacingSnapshot s = t.computeSnapshot();
	CHECK(s.enabled);
	CHECK(s.sampleCount == 0);
	CHECK(s.totalFramesRecorded == 0);
	CHECK(s.rejectedSamples == 0);
	CHECK(s.minMs == 0.0);
	CHECK(s.maxMs == 0.0);
	CHECK(s.avgMs == 0.0);
	CHECK(s.avgFps == 0.0);
	CHECK(s.p50Ms == 0.0);
	CHECK(s.p95Ms == 0.0);
	CHECK(s.p99Ms == 0.0);
	CHECK(s.onePctLowFps == 0.0);
	CHECK(s.pointOnePctLowFps == 0.0);
	CHECK(s.hitchCount == 0);
}

void testSingleSample()
{
	FramePacingTelemetry t;
	CHECK(t.recordFrameMs(16.0));
	CHECK(t.getSampleCount() == 1);
	CHECK(t.getTotalFramesRecorded() == 1);

	FramePacingSnapshot s = t.computeSnapshot();
	CHECK(s.sampleCount == 1);
	CHECK(nearD(s.minMs, 16.0, 1e-9));
	CHECK(nearD(s.maxMs, 16.0, 1e-9));
	CHECK(nearD(s.avgMs, 16.0, 1e-9));
	CHECK(nearD(s.p50Ms, 16.0, 1e-9));
	CHECK(nearD(s.p95Ms, 16.0, 1e-9));
	CHECK(nearD(s.p99Ms, 16.0, 1e-9));
	CHECK(nearD(s.avgFps, 62.5, 1e-9));
	CHECK(nearD(s.onePctLowFps, 62.5, 1e-9));
	CHECK(nearD(s.pointOnePctLowFps, 62.5, 1e-9));
	CHECK(s.hitchCount == 0);
}

void testSteady60Fps()
{
	FramePacingTelemetry t;
	const double frameMs = 1000.0 / 60.0;
	for (size_t i = 0; i < FramePacingTelemetry::kCapacity; ++i)
	{
		CHECK(t.recordFrameMs(frameMs));
	}

	FramePacingSnapshot s = t.computeSnapshot();
	CHECK(s.sampleCount == 1024);
	CHECK(s.totalFramesRecorded == 1024);
	CHECK(s.rejectedSamples == 0);
	CHECK(nearD(s.minMs, frameMs, 1e-9));
	CHECK(nearD(s.maxMs, frameMs, 1e-9));
	CHECK(nearD(s.avgMs, frameMs, 1e-9));
	CHECK(nearD(s.p50Ms, frameMs, 1e-9));
	CHECK(nearD(s.p95Ms, frameMs, 1e-9));
	CHECK(nearD(s.p99Ms, frameMs, 1e-9));
	CHECK(nearD(s.avgFps, 60.0, 1e-9));
	CHECK(nearD(s.onePctLowFps, 60.0, 1e-9));
	CHECK(nearD(s.pointOnePctLowFps, 60.0, 1e-9));
	CHECK(s.hitchCount == 0);
}

void testKnownPercentilesAndLows()
{
	// Case A: 990 frames at 10 ms + 10 frames at 50 ms (exact 1% slow).
	{
		FramePacingTelemetry t;
		for (int i = 0; i < 990; ++i)
			CHECK(t.recordFrameMs(10.0));
		for (int i = 0; i < 10; ++i)
			CHECK(t.recordFrameMs(50.0));

		FramePacingSnapshot s = t.computeSnapshot();
		CHECK(s.sampleCount == 1000);
		CHECK(nearD(s.minMs, 10.0, 1e-9));
		CHECK(nearD(s.maxMs, 50.0, 1e-9));
		CHECK(nearD(s.avgMs, 10.4, 1e-9));
		CHECK(nearD(s.avgFps, 1000.0 / 10.4, 1e-6));
		CHECK(nearD(s.p50Ms, 10.0, 1e-9));
		CHECK(nearD(s.p95Ms, 10.0, 1e-9));
		// R-7 pos = 0.99 * 999 = 989.01 -> 10.0 + 0.01 * (50.0 - 10.0) = 10.4
		CHECK(nearD(s.p99Ms, 10.4, 1e-6));
		// Slowest 1% (10 frames) are all 50 ms -> 20 FPS
		CHECK(nearD(s.onePctLowFps, 20.0, 1e-9));
		// Slowest 0.1% (1 frame) is 50 ms -> 20 FPS
		CHECK(nearD(s.pointOnePctLowFps, 20.0, 1e-9));
		CHECK(s.hitchCount == 10);
	}

	// Case B: 999 frames at 10 ms + 1 huge spike at 200 ms.
	{
		FramePacingTelemetry t;
		for (int i = 0; i < 999; ++i)
			CHECK(t.recordFrameMs(10.0));
		CHECK(t.recordFrameMs(200.0));

		FramePacingSnapshot s = t.computeSnapshot();
		// Slowest 0.1% (1 frame) = 200 ms -> 5 FPS
		CHECK(nearD(s.pointOnePctLowFps, 5.0, 1e-9));
		// Slowest 1% (10 frames) = 9*10 + 1*200 = 290 / 10 = 29 ms
		CHECK(nearD(s.onePctLowFps, 1000.0 / 29.0, 1e-6));
		CHECK(s.hitchCount == 1);
	}

	// Case C: Uniform 1.0 .. 1000.0 ms (interleaved order to exercise sorting).
	{
		FramePacingTelemetry t;
		for (int i = 0; i < 1000; ++i)
		{
			const int val = ((i * 37) % 1000) + 1; // 37 is coprime to 1000
			CHECK(t.recordFrameMs(static_cast<double>(val)));
		}

		FramePacingSnapshot s = t.computeSnapshot();
		CHECK(nearD(s.minMs, 1.0, 1e-9));
		CHECK(nearD(s.maxMs, 1000.0, 1e-9));
		CHECK(nearD(s.avgMs, 500.5, 1e-9));
		CHECK(nearD(s.p50Ms, 500.5, 1e-9));
		CHECK(nearD(s.p95Ms, 950.05, 1e-6));
		CHECK(nearD(s.p99Ms, 990.01, 1e-6));
		// Slowest 10 frames: 991..1000 -> mean 995.5
		CHECK(nearD(s.onePctLowFps, 1000.0 / 995.5, 1e-6));
		// Slowest 1 frame: 1000 -> 1.0 FPS
		CHECK(nearD(s.pointOnePctLowFps, 1.0, 1e-9));
	}
}

void testHitchThresholds()
{
	// Median-driven hitch (> 2x median even though < 33.3 ms):
	{
		FramePacingTelemetry t;
		for (int i = 0; i < 100; ++i)
			CHECK(t.recordFrameMs(8.0));
		CHECK(t.recordFrameMs(16.0)); // exactly 2x median -> NOT a hitch
		CHECK(t.recordFrameMs(16.1)); // > 2x median (16.0) -> hitch
		CHECK(t.recordFrameMs(25.0)); // > 2x median (< 33.3) -> hitch

		FramePacingSnapshot s = t.computeSnapshot();
		CHECK(nearD(s.p50Ms, 8.0, 1e-9));
		CHECK(s.hitchCount == 2);
	}

	// Absolute-driven hitch (> 33.3 ms even when <= 2x median):
	{
		FramePacingTelemetry t;
		for (int i = 0; i < 100; ++i)
			CHECK(t.recordFrameMs(20.0)); // 2x median is 40.0 ms
		CHECK(t.recordFrameMs(33.3));     // exactly 33.3 ms -> NOT a hitch
		CHECK(t.recordFrameMs(33.31));    // > 33.3 ms -> hitch
		CHECK(t.recordFrameMs(39.0));     // > 33.3 ms (even though < 40.0) -> hitch

		FramePacingSnapshot s = t.computeSnapshot();
		CHECK(nearD(s.p50Ms, 20.0, 1e-9));
		CHECK(s.hitchCount == 2);
	}
}

void testRingBufferWraparound()
{
	FramePacingTelemetry t;
	for (size_t i = 0; i < FramePacingTelemetry::kCapacity; ++i)
		CHECK(t.recordFrameMs(100.0));

	FramePacingSnapshot s1 = t.computeSnapshot();
	CHECK(s1.sampleCount == 1024);
	CHECK(nearD(s1.avgMs, 100.0, 1e-9));
	CHECK(s1.hitchCount == 1024);

	// Partially overwrite half the buffer.
	for (size_t i = 0; i < 512; ++i)
		CHECK(t.recordFrameMs(10.0));

	FramePacingSnapshot s2 = t.computeSnapshot();
	CHECK(s2.sampleCount == 1024);
	CHECK(s2.totalFramesRecorded == 1536);
	CHECK(nearD(s2.avgMs, 55.0, 1e-9));
	CHECK(s2.hitchCount == 512);

	// Overwrite the remaining old samples.
	for (size_t i = 0; i < 512; ++i)
		CHECK(t.recordFrameMs(10.0));

	FramePacingSnapshot s3 = t.computeSnapshot();
	CHECK(s3.sampleCount == 1024);
	CHECK(s3.totalFramesRecorded == 2048);
	CHECK(nearD(s3.minMs, 10.0, 1e-9));
	CHECK(nearD(s3.maxMs, 10.0, 1e-9));
	CHECK(nearD(s3.avgMs, 10.0, 1e-9));
	CHECK(nearD(s3.avgFps, 100.0, 1e-9));
	CHECK(s3.hitchCount == 0);
}

void testUnitConversionsAndSanitization()
{
	FramePacingTelemetry t;
	const double nanVal = std::numeric_limits<double>::quiet_NaN();
	const double infVal = std::numeric_limits<double>::infinity();

	CHECK(!t.recordFrameMs(nanVal));
	CHECK(!t.recordFrameMs(infVal));
	CHECK(!t.recordFrameMs(-infVal));
	CHECK(!t.recordFrameMs(0.0));
	CHECK(!t.recordFrameMs(-0.0));
	CHECK(!t.recordFrameMs(-16.6));
	CHECK(!t.recordFrameNs(nanVal));
	CHECK(!t.recordFrameNs(infVal));
	CHECK(!t.recordFrameNs(-100.0));
	CHECK(!t.recordFrameNs(0.0));
	CHECK(!t.recordFrameNs(1.0e-320)); // underflows to 0.0 ms
	CHECK(!t.recordFrameSeconds(nanVal));
	CHECK(!t.recordFrameSeconds(infVal));
	CHECK(!t.recordFrameSeconds(-0.016));
	CHECK(!t.recordFrameSeconds(0.0));
	CHECK(!t.recordFrameSeconds(DBL_MAX)); // overflows to +Inf ms

	CHECK(t.getSampleCount() == 0);
	CHECK(t.getTotalFramesRecorded() == 0);
	CHECK(t.getRejectedSamples() == 16);

	CHECK(t.recordFrameNs(16000000.0));   // 16 ms
	CHECK(t.recordFrameSeconds(0.008));   // 8 ms
	CHECK(t.recordFrameMs(24.0));         // 24 ms

	FramePacingSnapshot s = t.computeSnapshot();
	CHECK(s.sampleCount == 3);
	CHECK(s.totalFramesRecorded == 3);
	CHECK(s.rejectedSamples == 16);
	CHECK(nearD(s.minMs, 8.0, 1e-9));
	CHECK(nearD(s.maxMs, 24.0, 1e-9));
	CHECK(nearD(s.avgMs, 16.0, 1e-9));
	CHECK(nearD(s.p50Ms, 16.0, 1e-9));
}

void testExtremeFiniteSamples()
{
	FramePacingTelemetry t;
	CHECK(t.recordFrameMs(DBL_MAX * 0.75));
	CHECK(t.recordFrameMs(DBL_MAX * 0.75));

	FramePacingSnapshot s = t.computeSnapshot();
	CHECK(s.sampleCount == 2);
	CHECK(isFiniteLocal(s.avgMs));
	CHECK(isFiniteLocal(s.p50Ms));
	CHECK(isFiniteLocal(s.p99Ms));
	CHECK(isFiniteLocal(s.onePctLowFps));
	CHECK(isFiniteLocal(s.pointOnePctLowFps));
}

void testKillSwitchAndReset()
{
	FramePacingTelemetry disabled(false);
	CHECK(!disabled.isEnabled());
	CHECK(!disabled.recordFrameMs(16.0));
	CHECK(!disabled.recordFrameMs(std::numeric_limits<double>::quiet_NaN()));
	CHECK(disabled.getSampleCount() == 0);
	CHECK(disabled.getTotalFramesRecorded() == 0);
	CHECK(disabled.getRejectedSamples() == 0);
	CHECK(!disabled.computeSnapshot().enabled);

	disabled.setEnabled(true);
	CHECK(disabled.recordFrameMs(10.0));
	CHECK(disabled.recordFrameMs(20.0));
	disabled.setEnabled(false);
	CHECK(!disabled.recordFrameMs(50.0));
	CHECK(disabled.getSampleCount() == 2);
	CHECK(disabled.getTotalFramesRecorded() == 2);

	disabled.reset();
	CHECK(!disabled.isEnabled()); // reset preserves enabled flag
	CHECK(disabled.getSampleCount() == 0);
	CHECK(disabled.getTotalFramesRecorded() == 0);
	CHECK(disabled.getRejectedSamples() == 0);

	disabled.setEnabled(true);
	CHECK(disabled.recordFrameMs(12.5));
	CHECK(disabled.getSampleCount() == 1);
	CHECK(nearD(disabled.computeSnapshot().avgMs, 12.5, 1e-9));
}

void testComputeLimiterWaitNs()
{
	const double nanVal = std::numeric_limits<double>::quiet_NaN();
	const double infVal = std::numeric_limits<double>::infinity();

	// Disabled / invalid target
	CHECK(FramePacingTelemetry::computeLimiterWaitNs(0.0, 0) == 0);
	CHECK(FramePacingTelemetry::computeLimiterWaitNs(1000.0, 0) == 0);
	CHECK(FramePacingTelemetry::computeLimiterWaitNs(0.0, -60) == 0);

	// Invalid elapsed
	CHECK(FramePacingTelemetry::computeLimiterWaitNs(nanVal, 60) == 0);
	CHECK(FramePacingTelemetry::computeLimiterWaitNs(infVal, 60) == 0);
	CHECK(FramePacingTelemetry::computeLimiterWaitNs(-infVal, 60) == 0);
	CHECK(FramePacingTelemetry::computeLimiterWaitNs(-1.0, 60) == 0);

	// Normal targets
	CHECK(FramePacingTelemetry::computeLimiterWaitNs(0.0, 60) == 16666666ULL);
	CHECK(FramePacingTelemetry::computeLimiterWaitNs(10000000.0, 60) == 6666666ULL);
	CHECK(FramePacingTelemetry::computeLimiterWaitNs(16666666.7, 60) == 0);
	CHECK(FramePacingTelemetry::computeLimiterWaitNs(25000000.0, 60) == 0);

	CHECK(FramePacingTelemetry::computeLimiterWaitNs(0.0, 1) == 1000000000ULL);
	CHECK(FramePacingTelemetry::computeLimiterWaitNs(0.0, 144) == 6944444ULL);
	CHECK(FramePacingTelemetry::computeLimiterWaitNs(0.0, 240) == 4166666ULL);
	CHECK(FramePacingTelemetry::computeLimiterWaitNs(0.0, 1000) == 1000000ULL);
	CHECK(FramePacingTelemetry::computeLimiterWaitNs(250000.0, 1000) == 750000ULL);
	CHECK(FramePacingTelemetry::computeLimiterWaitNs(0.0, INT_MAX) == 0);
}

void testZeroHeapAllocations()
{
	g_allocCount = 0;
	g_countAllocations = true;

	FramePacingTelemetry t;
	for (size_t i = 0; i < 2048; ++i)
	{
		(void)t.recordFrameMs(16.0 + static_cast<double>(i % 7));
		if ((i & 63) == 0)
		{
			FramePacingSnapshot s = t.computeSnapshot();
			(void)s;
		}
	}
	(void)FramePacingTelemetry::computeLimiterWaitNs(5000000.0, 60);
	t.reset();
	FramePacingSnapshot finalSnap;
	t.computeSnapshot(finalSnap);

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
	testEmptyState();
	testSingleSample();
	testSteady60Fps();
	testKnownPercentilesAndLows();
	testHitchThresholds();
	testRingBufferWraparound();
	testUnitConversionsAndSanitization();
	testExtremeFiniteSamples();
	testKillSwitchAndReset();
	testComputeLimiterWaitNs();
	testZeroHeapAllocations();

	if (g_failures == 0)
	{
		std::printf("PASS: test_frame_pacing_telemetry (all checks passed, 0 allocs)\n");
		return 0;
	}
	std::fprintf(stderr, "FAIL: %d failure(s)\n", g_failures);
	return 1;
}
