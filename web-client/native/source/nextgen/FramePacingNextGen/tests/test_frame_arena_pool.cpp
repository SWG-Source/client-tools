// ======================================================================
//
// test_frame_arena_pool.cpp
//
// Standalone unit test suite for FrameArenaPool and TimeSliceBudget.
// Verifies alignment (including unaligned base buffers), overflow-safe
// arithmetic, high-water-mark telemetry, per-frame reset, markers,
// budget clamping [0..100], NaN/Inf/negative sanitization, per-frame
// items-deferred telemetry, and zero heap allocations.
//
// Strictly C++98, C++11, and VS2013 (v120) compatible.
//
// ======================================================================

#include "../FrameArenaPool.h"

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <limits>
#include <new>

using swg::nextgen::pacing::FrameArenaPool;
using swg::nextgen::pacing::FrameArenaStats;
using swg::nextgen::pacing::TimeSliceBudget;
using swg::nextgen::pacing::TimeSliceTelemetry;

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

bool isAligned(const void * ptr, size_t alignment)
{
	const uintptr_t addr = reinterpret_cast<uintptr_t>(ptr);
	return (addr & static_cast<uintptr_t>(alignment - 1)) == 0;
}

size_t maxSizeT()
{
	return static_cast<size_t>(-1);
}

size_t highestPowerOfTwoSizeT()
{
	return (maxSizeT() >> 1) + 1;
}

void takeConstRef(const size_t & v)
{
	CHECK(v == 16);
}

void testArenaEmptyAndNullBuffer()
{
	FrameArenaPool empty;
	CHECK(!empty.isValid());
	CHECK(empty.getCapacity() == 0);
	CHECK(empty.getUsedBytes() == 0);
	CHECK(empty.getRemainingBytes() == 0);
	CHECK(empty.getHighWaterMark() == 0);
	CHECK(empty.allocate(16) == 0);
	CHECK(empty.getFrameFailedAllocCount() == 1);
	CHECK(empty.getTotalFailedAllocCount() == 1);
	CHECK(empty.getTotalAllocCount() == 0);

	FrameArenaStats s = empty.getStats();
	CHECK(s.capacityBytes == 0);
	CHECK(s.usedBytes == 0);
	CHECK(s.remainingBytes == 0);
	CHECK(s.utilizationRatio == 0.0);
	CHECK(s.highWaterRatio == 0.0);

	// Non-zero capacity with null pointer must stay empty.
	FrameArenaPool nullBuf(0, 1024);
	CHECK(!nullBuf.isValid());
	CHECK(nullBuf.getCapacity() == 0);
	CHECK(nullBuf.allocate(8) == 0);
	CHECK(nullBuf.getTotalFailedAllocCount() == 1);

	// Valid pointer with zero capacity must stay empty.
	unsigned char storage[16];
	FrameArenaPool zeroCap(storage, 0);
	CHECK(!zeroCap.isValid());
	CHECK(zeroCap.getCapacity() == 0);
	CHECK(zeroCap.allocate(8) == 0);

	// ODR-use check for kDefaultAlignment.
	takeConstRef(FrameArenaPool::kDefaultAlignment);
}

void testIsPowerOfTwo()
{
	const size_t topPow2 = highestPowerOfTwoSizeT();

	CHECK(!FrameArenaPool::isPowerOfTwo(0));
	CHECK(FrameArenaPool::isPowerOfTwo(1));
	CHECK(FrameArenaPool::isPowerOfTwo(2));
	CHECK(!FrameArenaPool::isPowerOfTwo(3));
	CHECK(FrameArenaPool::isPowerOfTwo(4));
	CHECK(!FrameArenaPool::isPowerOfTwo(5));
	CHECK(!FrameArenaPool::isPowerOfTwo(6));
	CHECK(!FrameArenaPool::isPowerOfTwo(7));
	CHECK(FrameArenaPool::isPowerOfTwo(8));
	CHECK(!FrameArenaPool::isPowerOfTwo(12));
	CHECK(FrameArenaPool::isPowerOfTwo(16));
	CHECK(FrameArenaPool::isPowerOfTwo(64));
	CHECK(FrameArenaPool::isPowerOfTwo(4096));
	CHECK(!FrameArenaPool::isPowerOfTwo(maxSizeT()));
	CHECK(FrameArenaPool::isPowerOfTwo(topPow2));
	CHECK(!FrameArenaPool::isPowerOfTwo(topPow2 + 1));
}

void testAlignmentIncludingUnalignedBase()
{
	unsigned char backing[4096];
	std::memset(backing, 0xAA, sizeof(backing));

	const size_t baseOffsets[] = { 0, 1, 3, 7, 13 };
	const size_t alignments[] = { 1, 2, 4, 8, 16, 32, 64, 128, 256 };

	for (size_t b = 0; b < sizeof(baseOffsets) / sizeof(baseOffsets[0]); ++b)
	{
		const size_t baseOff = baseOffsets[b];
		FrameArenaPool arena(backing + baseOff, sizeof(backing) - baseOff);
		CHECK(arena.isValid());

		unsigned char * prevEnd = backing + baseOff;
		for (size_t a = 0; a < sizeof(alignments) / sizeof(alignments[0]); ++a)
		{
			const size_t align = alignments[a];
			const size_t reqSize = 11 + a;
			void * p = arena.allocate(reqSize, align);
			CHECK(p != 0);
			CHECK(isAligned(p, align));

			unsigned char * bytePtr = static_cast<unsigned char *>(p);
			CHECK(bytePtr >= prevEnd);
			CHECK(bytePtr + reqSize <= backing + sizeof(backing));

			// Verify writable without overlapping prior allocations.
			std::memset(bytePtr, static_cast<int>(0x10 + a), reqSize);
			prevEnd = bytePtr + reqSize;
		}
		CHECK(arena.getFrameAllocCount() == sizeof(alignments) / sizeof(alignments[0]));
		CHECK(arena.getFrameFailedAllocCount() == 0);
	}
}

void testInvalidAlignmentsAndZeroSize()
{
	unsigned char backing[256];
	FrameArenaPool arena(backing, sizeof(backing));

	// Zero-byte allocation returns null without moving cursor or failing.
	CHECK(arena.allocate(0, 16) == 0);
	CHECK(arena.getUsedBytes() == 0);
	CHECK(arena.getFrameAllocCount() == 0);
	CHECK(arena.getFrameFailedAllocCount() == 0);

	// Zero-byte allocation with invalid alignment still returns null safely.
	CHECK(arena.allocate(0, 3) == 0);
	CHECK(arena.getUsedBytes() == 0);

	const size_t badAligns[] = { 0, 3, 5, 6, 7, 9, 12, 15, 24, 100, maxSizeT() };
	for (size_t i = 0; i < sizeof(badAligns) / sizeof(badAligns[0]); ++i)
	{
		CHECK(arena.allocate(16, badAligns[i]) == 0);
	}
	CHECK(arena.getUsedBytes() == 0);
	CHECK(arena.getFrameAllocCount() == 0);
	CHECK(arena.getFrameFailedAllocCount() == sizeof(badAligns) / sizeof(badAligns[0]));
	CHECK(arena.getTotalFailedAllocCount() == sizeof(badAligns) / sizeof(badAligns[0]));

	// Arena remains completely usable after invalid requests.
	void * ok = arena.allocate(16, 16);
	CHECK(ok != 0);
	CHECK(isAligned(ok, 16));
	CHECK(arena.getFrameAllocCount() == 1);
}

void testOverflowAndExactFit()
{
	unsigned char backing[128];
	FrameArenaPool arena(backing, sizeof(backing));

	const size_t smax = maxSizeT();
	const size_t topPow2 = highestPowerOfTwoSizeT();

	CHECK(arena.allocate(smax, 1) == 0);
	CHECK(arena.allocate(smax - 1, 1) == 0);
	CHECK(arena.allocate(smax - 15, 16) == 0);
	CHECK(arena.allocate(16, topPow2) == 0);
	CHECK(arena.allocate(129, 1) == 0);
	CHECK(arena.getUsedBytes() == 0);
	CHECK(arena.getHighWaterMark() == 0);
	CHECK(arena.getFrameFailedAllocCount() == 5);

	// Overflowing allocateArray count * sizeof(double).
	const size_t badCount = (smax / sizeof(double)) + 1;
	CHECK(arena.allocateArray<double>(badCount, 8) == 0);
	CHECK(arena.allocateArray<double>(0, 8) == 0);
	CHECK(arena.getFrameFailedAllocCount() == 6);

	// Valid exact-fit fill with alignment 1.
	void * first = arena.allocate(100, 1);
	CHECK(first != 0);
	CHECK(arena.getRemainingBytes() == 28);
	CHECK(arena.allocate(29, 1) == 0);
	void * second = arena.allocate(28, 1);
	CHECK(second != 0);
	CHECK(arena.getUsedBytes() == 128);
	CHECK(arena.getRemainingBytes() == 0);
	CHECK(arena.getHighWaterMark() == 128);
	CHECK(arena.allocate(1, 1) == 0);

	// Zeroed allocation helper.
	arena.reset();
	std::memset(backing, 0xFF, sizeof(backing));
	unsigned char * z = static_cast<unsigned char *>(arena.allocateZeroed(32, 16));
	CHECK(z != 0);
	CHECK(isAligned(z, 16));
	for (size_t i = 0; i < 32; ++i)
		CHECK(z[i] == 0);

	// Valid typed array allocation.
	double * arr = arena.allocateArray<double>(4, 8);
	CHECK(arr != 0);
	CHECK(isAligned(arr, 8));
	arr[0] = 1.5;
	arr[3] = 9.25;
	CHECK(nearD(arr[0], 1.5, 1e-12));
	CHECK(nearD(arr[3], 9.25, 1e-12));
}

void testResetHighWaterAndMarkers()
{
	unsigned char backing[512];
	FrameArenaPool arena(backing, sizeof(backing));

	CHECK(arena.allocate(200, 1) != 0);
	const size_t peak1 = arena.getHighWaterMark();
	CHECK(peak1 == 200);
	CHECK(arena.getFrameAllocCount() == 1);

	const size_t mark = arena.saveMarker();
	CHECK(mark == 200);
	CHECK(arena.allocate(100, 1) != 0);
	CHECK(arena.getUsedBytes() == 300);
	CHECK(arena.getHighWaterMark() == 300);

	// Invalid future marker must fail without modifying offset.
	CHECK(!arena.restoreMarker(301));
	CHECK(arena.getUsedBytes() == 300);

	// Valid rewind restores cursor while keeping high-water mark.
	CHECK(arena.restoreMarker(mark));
	CHECK(arena.getUsedBytes() == 200);
	CHECK(arena.getHighWaterMark() == 300);

	// Reset clears per-frame state but preserves high-water mark & totals.
	CHECK(arena.allocate(1000, 1) == 0);
	CHECK(arena.getFrameFailedAllocCount() == 1);

	arena.reset();
	CHECK(arena.getUsedBytes() == 0);
	CHECK(arena.getRemainingBytes() == 512);
	CHECK(arena.getHighWaterMark() == 300);
	CHECK(arena.getFrameAllocCount() == 0);
	CHECK(arena.getFrameFailedAllocCount() == 0);
	CHECK(arena.getFramePaddingBytes() == 0);
	CHECK(arena.getTotalAllocCount() == 2);
	CHECK(arena.getTotalFailedAllocCount() == 1);
	CHECK(arena.getTotalFramesReset() == 1);

	FrameArenaStats s;
	arena.getStats(s);
	CHECK(s.capacityBytes == 512);
	CHECK(s.usedBytes == 0);
	CHECK(s.highWaterMarkBytes == 300);
	CHECK(nearD(s.utilizationRatio, 0.0, 1e-12));
	CHECK(nearD(s.highWaterRatio, 300.0 / 512.0, 1e-12));

	// resetHighWaterMark lowers peak to current live offset (not below it).
	CHECK(arena.allocate(64, 1) != 0);
	arena.resetHighWaterMark();
	CHECK(arena.getHighWaterMark() == 64);

	// Reattaching buffer resets everything cleanly.
	unsigned char backing2[128];
	arena.attachBuffer(backing2, sizeof(backing2));
	CHECK(arena.isValid());
	CHECK(arena.getCapacity() == 128);
	CHECK(arena.getUsedBytes() == 0);
	CHECK(arena.getHighWaterMark() == 0);
	CHECK(arena.getTotalAllocCount() == 0);
	CHECK(arena.getTotalFailedAllocCount() == 0);
	CHECK(arena.getTotalFramesReset() == 0);

	// Detach via attachBuffer(0, 0).
	arena.attachBuffer(0, 0);
	CHECK(!arena.isValid());
	CHECK(arena.getCapacity() == 0);
}

void testTimeSliceBudgetClampingAndSanitization()
{
	const double nanVal = std::numeric_limits<double>::quiet_NaN();
	const double posInf = std::numeric_limits<double>::infinity();
	const double negInf = -std::numeric_limits<double>::infinity();

	// Default is 0.0 (disabled / unlimited).
	TimeSliceBudget def;
	CHECK(!def.isEnabled());
	CHECK(def.getBudgetMs() == 0.0);
	CHECK(def.hasBudgetRemaining(0.0));
	CHECK(def.hasBudgetRemaining(10.0));
	CHECK(def.hasBudgetRemaining(10000.0));
	CHECK(def.hasBudgetRemaining(-5.0));
	CHECK(def.hasBudgetRemaining(nanVal));
	CHECK(def.hasBudgetRemaining(posInf));
	CHECK(def.hasBudgetRemaining(negInf));
	CHECK(def.getRemainingBudgetMs(5.0) == 0.0);

	// Static sanitization clamps into [0, 100].
	CHECK(TimeSliceBudget::sanitizeBudgetMs(nanVal) == 0.0);
	CHECK(TimeSliceBudget::sanitizeBudgetMs(negInf) == 0.0);
	CHECK(TimeSliceBudget::sanitizeBudgetMs(-25.0) == 0.0);
	CHECK(TimeSliceBudget::sanitizeBudgetMs(-0.0) == 0.0);
	CHECK(TimeSliceBudget::sanitizeBudgetMs(0.0) == 0.0);
	CHECK(nearD(TimeSliceBudget::sanitizeBudgetMs(2.5), 2.5, 1e-12));
	CHECK(nearD(TimeSliceBudget::sanitizeBudgetMs(100.0), 100.0, 1e-12));
	CHECK(nearD(TimeSliceBudget::sanitizeBudgetMs(100.001), 100.0, 1e-12));
	CHECK(nearD(TimeSliceBudget::sanitizeBudgetMs(500.0), 100.0, 1e-12));
	CHECK(nearD(TimeSliceBudget::sanitizeBudgetMs(posInf), 100.0, 1e-12));

	// Enabled budget boundary checks.
	TimeSliceBudget b(2.0);
	CHECK(b.isEnabled());
	CHECK(nearD(b.getBudgetMs(), 2.0, 1e-12));
	CHECK(b.hasBudgetRemaining(0.0));
	CHECK(b.hasBudgetRemaining(1.999));
	CHECK(!b.hasBudgetRemaining(2.0));
	CHECK(!b.hasBudgetRemaining(2.001));
	CHECK(!b.hasBudgetRemaining(100.0));

	// Finite negative elapsedMs clamps to 0.0.
	CHECK(b.hasBudgetRemaining(-1.25));
	CHECK(nearD(b.getRemainingBudgetMs(-1.25), 2.0, 1e-12));
	CHECK(nearD(b.getRemainingBudgetMs(0.75), 1.25, 1e-12));
	CHECK(b.getRemainingBudgetMs(2.0) == 0.0);
	CHECK(b.getRemainingBudgetMs(5.0) == 0.0);

	// Non-finite elapsedMs fails closed when enabled.
	CHECK(!b.hasBudgetRemaining(nanVal));
	CHECK(!b.hasBudgetRemaining(posInf));
	CHECK(!b.hasBudgetRemaining(negInf));
	CHECK(b.getRemainingBudgetMs(nanVal) == 0.0);
	CHECK(b.getRemainingBudgetMs(posInf) == 0.0);
	CHECK(b.getRemainingBudgetMs(negInf) == 0.0);

	// Constructor and setter clamping.
	TimeSliceBudget over(250.0);
	CHECK(nearD(over.getBudgetMs(), 100.0, 1e-12));
	over.setBudgetMs(-1.0);
	CHECK(!over.isEnabled());
	CHECK(over.getBudgetMs() == 0.0);
	over.setBudgetMs(posInf);
	CHECK(nearD(over.getBudgetMs(), 100.0, 1e-12));
	over.setBudgetMs(nanVal);
	CHECK(!over.isEnabled());
	CHECK(over.getBudgetMs() == 0.0);
}

void testTimeSliceTelemetry()
{
	TimeSliceBudget budget(4.0);

	// Frame 1: completes under budget, 5 processed, 0 deferred.
	budget.beginFrame();
	for (int i = 0; i < 5; ++i)
	{
		CHECK(budget.checkAndTrackBudget(static_cast<double>(i) * 0.5));
		budget.recordItemProcessed();
	}
	budget.endFrame(2.5);

	TimeSliceTelemetry t1 = budget.getTelemetry();
	CHECK(t1.enabled);
	CHECK(nearD(t1.budgetMs, 4.0, 1e-12));
	CHECK(t1.frameItemsProcessed == 5);
	CHECK(t1.frameItemsDeferred == 0);
	CHECK(nearD(t1.frameLastElapsedMs, 2.5, 1e-12));
	CHECK(!t1.frameBudgetExhausted);
	CHECK(t1.totalItemsProcessed == 5);
	CHECK(t1.totalItemsDeferred == 0);
	CHECK(t1.peakItemsDeferredPerFrame == 0);
	CHECK(t1.totalFrames == 1);
	CHECK(t1.totalBudgetExhaustedFrames == 0);

	// Frame 2: hits budget after 3 items, defers 7 items (1 + batch 6).
	budget.beginFrame();
	CHECK(budget.getFrameItemsProcessed() == 0);
	CHECK(budget.getFrameItemsDeferred() == 0);
	CHECK(!budget.wasFrameBudgetExhausted());

	budget.recordItemProcessed();
	budget.recordItemProcessed();
	budget.recordItemProcessed();
	CHECK(!budget.checkAndTrackBudget(4.2));
	CHECK(budget.wasFrameBudgetExhausted());
	budget.recordItemDeferred();
	budget.recordItemsDeferred(6);
	budget.endFrame(4.2);

	CHECK(budget.getFrameItemsProcessed() == 3);
	CHECK(budget.getFrameItemsDeferred() == 7);
	CHECK(budget.getTotalItemsProcessed() == 8);
	CHECK(budget.getTotalItemsDeferred() == 7);
	CHECK(budget.getPeakItemsDeferredPerFrame() == 7);
	CHECK(budget.getTotalFrames() == 2);
	CHECK(budget.getTotalBudgetExhaustedFrames() == 1);

	// Frame 3: defers 2 items on NaN timer glitch (fails closed).
	budget.beginFrame();
	CHECK(!budget.checkAndTrackBudget(std::numeric_limits<double>::quiet_NaN()));
	budget.recordItemsDeferred(2);
	budget.endFrame(std::numeric_limits<double>::quiet_NaN());

	CHECK(budget.getTotalItemsDeferred() == 9);
	CHECK(budget.getPeakItemsDeferredPerFrame() == 7);
	CHECK(budget.getTotalFrames() == 3);
	CHECK(budget.getTotalBudgetExhaustedFrames() == 2);

	// Frame 4: negative elapsed time sanitized to 0.0 on endFrame.
	budget.beginFrame();
	budget.endFrame(-3.0);
	CHECK(budget.getFrameLastElapsedMs() == 0.0);
	CHECK(!budget.wasFrameBudgetExhausted());
	CHECK(budget.getTotalFrames() == 4);
	CHECK(budget.getTotalBudgetExhaustedFrames() == 2);

	// Reset clears telemetry while preserving budget.
	budget.reset();
	CHECK(budget.isEnabled());
	CHECK(nearD(budget.getBudgetMs(), 4.0, 1e-12));
	CHECK(budget.getFrameItemsProcessed() == 0);
	CHECK(budget.getFrameItemsDeferred() == 0);
	CHECK(budget.getTotalItemsProcessed() == 0);
	CHECK(budget.getTotalItemsDeferred() == 0);
	CHECK(budget.getPeakItemsDeferredPerFrame() == 0);
	CHECK(budget.getTotalFrames() == 0);
	CHECK(budget.getTotalBudgetExhaustedFrames() == 0);
}

void testZeroHeapAllocations()
{
	unsigned char backing[8192];

	g_allocCount = 0;
	g_countAllocations = true;

	FrameArenaPool arena(backing, sizeof(backing));
	TimeSliceBudget budget(2.0);

	for (int frame = 0; frame < 200; ++frame)
	{
		arena.reset();
		budget.beginFrame();

		double elapsed = 0.0;
		for (int job = 0; job < 32; ++job)
		{
			if (!budget.checkAndTrackBudget(elapsed))
			{
				budget.recordItemsDeferred(static_cast<uint64_t>(32 - job));
				break;
			}
			void * scratch = arena.allocate(64, (job % 2 == 0) ? 16 : 32);
			CHECK(scratch != 0);
			budget.recordItemProcessed();
			elapsed += 0.1;
		}
		budget.endFrame(elapsed);
	}

	FrameArenaStats aStats;
	arena.getStats(aStats);
	TimeSliceTelemetry bStats;
	budget.getTelemetry(bStats);

	g_countAllocations = false;

	CHECK(g_allocCount == 0);
	CHECK(aStats.totalFramesReset == 200);
	CHECK(bStats.totalFrames == 200);
	CHECK(bStats.totalItemsDeferred > 0);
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
	testArenaEmptyAndNullBuffer();
	testIsPowerOfTwo();
	testAlignmentIncludingUnalignedBase();
	testInvalidAlignmentsAndZeroSize();
	testOverflowAndExactFit();
	testResetHighWaterAndMarkers();
	testTimeSliceBudgetClampingAndSanitization();
	testTimeSliceTelemetry();
	testZeroHeapAllocations();

	if (g_failures == 0)
	{
		std::printf("PASS: test_frame_arena_pool (all checks passed, 0 allocs)\n");
		return 0;
	}
	std::fprintf(stderr, "FAIL: %d failure(s)\n", g_failures);
	return 1;
}
