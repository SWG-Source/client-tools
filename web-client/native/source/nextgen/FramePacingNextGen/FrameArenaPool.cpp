// ======================================================================
//
// FrameArenaPool.cpp
//
// Zero-allocation caller-supplied linear bump arena (FrameArenaPool)
// and cooperative time-sliced job budget tracker (TimeSliceBudget)
// implementation.
//
// Strictly VS2013 Update 5 (v120), C++98, and C++11 compatible.
// Zero external dependencies. Zero heap allocations.
//
// ======================================================================

#include "FrameArenaPool.h"

#include <cmath>
#include <cstring>

#if defined(_MSC_VER) && (_MSC_VER < 1900)
#  include <float.h>
#endif

namespace swg
{
namespace nextgen
{
namespace pacing
{

namespace
{

inline bool isFiniteD(double x)
{
#if defined(_MSC_VER) && (_MSC_VER < 1900)
	return (_isnan(x) == 0) && (_finite(x) != 0);
#elif (__cplusplus >= 201103L) || (defined(_MSC_VER) && (_MSC_VER >= 1900))
	return std::isfinite(x) != 0;
#else
	return (x == x) && ((x - x) == 0.0);
#endif
}

inline uint64_t maxU64()
{
	return static_cast<uint64_t>(~static_cast<uint64_t>(0));
}

inline uint64_t saturatingAddU64(uint64_t a, uint64_t b)
{
	const uint64_t limit = maxU64();
	if (b > (limit - a))
		return limit;
	return a + b;
}

inline size_t saturatingAddSize(size_t a, size_t b)
{
	const size_t limit = static_cast<size_t>(-1);
	if (b > (limit - a))
		return limit;
	return a + b;
}

// Overflow-safe alignment padding calculation: avoids (address + alignment - 1)
// wraparound near the top of the address space.
inline size_t computeAlignmentPadding(uintptr_t address, size_t alignment)
{
	const uintptr_t mask = static_cast<uintptr_t>(alignment - 1);
	const uintptr_t misalign = address & mask;
	if (misalign == 0)
		return 0;
	return static_cast<size_t>(alignment - static_cast<size_t>(misalign));
}

} // anonymous namespace

// ======================================================================
// FrameArenaPool
// ======================================================================

const size_t FrameArenaPool::kDefaultAlignment;

FrameArenaPool::FrameArenaPool()
	: m_buffer(0)
	, m_capacity(0)
	, m_offset(0)
	, m_highWaterMark(0)
	, m_framePaddingBytes(0)
	, m_frameAllocCount(0)
	, m_frameFailedAllocCount(0)
	, m_totalAllocCount(0)
	, m_totalFailedAllocCount(0)
	, m_totalFramesReset(0)
{
}

FrameArenaPool::FrameArenaPool(void * buffer, size_t capacityBytes)
	: m_buffer(0)
	, m_capacity(0)
	, m_offset(0)
	, m_highWaterMark(0)
	, m_framePaddingBytes(0)
	, m_frameAllocCount(0)
	, m_frameFailedAllocCount(0)
	, m_totalAllocCount(0)
	, m_totalFailedAllocCount(0)
	, m_totalFramesReset(0)
{
	attachBuffer(buffer, capacityBytes);
}

void FrameArenaPool::attachBuffer(void * buffer, size_t capacityBytes)
{
	if ((buffer == 0) || (capacityBytes == 0))
	{
		m_buffer = 0;
		m_capacity = 0;
	}
	else
	{
		m_buffer = static_cast<unsigned char *>(buffer);
		m_capacity = capacityBytes;
	}

	m_offset = 0;
	m_highWaterMark = 0;
	m_framePaddingBytes = 0;
	m_frameAllocCount = 0;
	m_frameFailedAllocCount = 0;
	m_totalAllocCount = 0;
	m_totalFailedAllocCount = 0;
	m_totalFramesReset = 0;
}

bool FrameArenaPool::isPowerOfTwo(size_t value)
{
	return (value != 0) && ((value & (value - 1)) == 0);
}

void FrameArenaPool::recordOverflowFailure()
{
	m_frameFailedAllocCount = saturatingAddSize(m_frameFailedAllocCount, 1);
	m_totalFailedAllocCount = saturatingAddU64(m_totalFailedAllocCount, 1);
}

void * FrameArenaPool::allocate(size_t sizeBytes, size_t alignment)
{
	if (sizeBytes == 0)
		return 0;

	if ((m_buffer == 0) || (m_capacity == 0) || !isPowerOfTwo(alignment))
	{
		recordOverflowFailure();
		return 0;
	}

	// Ensure alignment can be represented without narrowing in uintptr_t.
	const uintptr_t maxPtr = static_cast<uintptr_t>(~static_cast<uintptr_t>(0));
	if (alignment > maxPtr)
	{
		recordOverflowFailure();
		return 0;
	}

	const uintptr_t baseAddr = reinterpret_cast<uintptr_t>(m_buffer);
	const uintptr_t currentAddr = baseAddr + static_cast<uintptr_t>(m_offset);
	const size_t padding = computeAlignmentPadding(currentAddr, alignment);

	const size_t remaining = m_capacity - m_offset;
	if (padding > remaining)
	{
		recordOverflowFailure();
		return 0;
	}

	const size_t remainingAfterPad = remaining - padding;
	if (sizeBytes > remainingAfterPad)
	{
		recordOverflowFailure();
		return 0;
	}

	const size_t alignedOffset = m_offset + padding;
	const size_t newOffset = alignedOffset + sizeBytes;
	unsigned char * const result = m_buffer + alignedOffset;

	m_offset = newOffset;
	if (newOffset > m_highWaterMark)
		m_highWaterMark = newOffset;

	m_framePaddingBytes = saturatingAddSize(m_framePaddingBytes, padding);
	m_frameAllocCount = saturatingAddSize(m_frameAllocCount, 1);
	m_totalAllocCount = saturatingAddU64(m_totalAllocCount, 1);

	return static_cast<void *>(result);
}

void * FrameArenaPool::allocateZeroed(size_t sizeBytes, size_t alignment)
{
	void * const ptr = allocate(sizeBytes, alignment);
	if (ptr != 0)
		std::memset(ptr, 0, sizeBytes);
	return ptr;
}

void FrameArenaPool::reset()
{
	m_offset = 0;
	m_framePaddingBytes = 0;
	m_frameAllocCount = 0;
	m_frameFailedAllocCount = 0;
	m_totalFramesReset = saturatingAddU64(m_totalFramesReset, 1);
}

void FrameArenaPool::resetHighWaterMark()
{
	m_highWaterMark = m_offset;
}

bool FrameArenaPool::restoreMarker(size_t marker)
{
	if (marker > m_offset)
		return false;
	m_offset = marker;
	return true;
}

void FrameArenaPool::getStats(FrameArenaStats & out) const
{
	out.capacityBytes = m_capacity;
	out.usedBytes = m_offset;
	out.remainingBytes = m_capacity - m_offset;
	out.highWaterMarkBytes = m_highWaterMark;
	out.framePaddingBytes = m_framePaddingBytes;
	out.frameAllocCount = m_frameAllocCount;
	out.frameFailedAllocCount = m_frameFailedAllocCount;
	out.totalAllocCount = m_totalAllocCount;
	out.totalFailedAllocCount = m_totalFailedAllocCount;
	out.totalFramesReset = m_totalFramesReset;

	if (m_capacity > 0)
	{
		const double capD = static_cast<double>(m_capacity);
		out.utilizationRatio = static_cast<double>(m_offset) / capD;
		out.highWaterRatio = static_cast<double>(m_highWaterMark) / capD;
	}
	else
	{
		out.utilizationRatio = 0.0;
		out.highWaterRatio = 0.0;
	}
}

FrameArenaStats FrameArenaPool::getStats() const
{
	FrameArenaStats stats;
	getStats(stats);
	return stats;
}

// ======================================================================
// TimeSliceBudget
// ======================================================================

const double TimeSliceBudget::kMinBudgetMs = 0.0;
const double TimeSliceBudget::kMaxBudgetMs = 100.0;

TimeSliceBudget::TimeSliceBudget()
	: m_budgetMs(0.0)
	, m_frameItemsProcessed(0)
	, m_frameItemsDeferred(0)
	, m_frameLastElapsedMs(0.0)
	, m_frameBudgetExhausted(false)
	, m_totalItemsProcessed(0)
	, m_totalItemsDeferred(0)
	, m_peakItemsDeferredPerFrame(0)
	, m_totalFrames(0)
	, m_totalBudgetExhaustedFrames(0)
{
}

TimeSliceBudget::TimeSliceBudget(double timeSliceBudgetMs)
	: m_budgetMs(sanitizeBudgetMs(timeSliceBudgetMs))
	, m_frameItemsProcessed(0)
	, m_frameItemsDeferred(0)
	, m_frameLastElapsedMs(0.0)
	, m_frameBudgetExhausted(false)
	, m_totalItemsProcessed(0)
	, m_totalItemsDeferred(0)
	, m_peakItemsDeferredPerFrame(0)
	, m_totalFrames(0)
	, m_totalBudgetExhaustedFrames(0)
{
}

double TimeSliceBudget::sanitizeBudgetMs(double timeSliceBudgetMs)
{
	if (!isFiniteD(timeSliceBudgetMs))
	{
		// NaN -> disabled (0.0); +Inf -> kMaxBudgetMs; -Inf -> 0.0.
		if (timeSliceBudgetMs != timeSliceBudgetMs)
			return kMinBudgetMs;
		if (timeSliceBudgetMs > 0.0)
			return kMaxBudgetMs;
		return kMinBudgetMs;
	}

	if (timeSliceBudgetMs <= kMinBudgetMs)
		return kMinBudgetMs;
	if (timeSliceBudgetMs >= kMaxBudgetMs)
		return kMaxBudgetMs;
	return timeSliceBudgetMs;
}

void TimeSliceBudget::setBudgetMs(double timeSliceBudgetMs)
{
	m_budgetMs = sanitizeBudgetMs(timeSliceBudgetMs);
}

bool TimeSliceBudget::hasBudgetRemaining(double elapsedMs) const
{
	// 0.0 ms = disabled / unlimited budget.
	if (m_budgetMs <= 0.0)
		return true;

	// Fail closed on NaN or +/-Inf elapsed timestamps to avoid stalling frames.
	if (!isFiniteD(elapsedMs))
		return false;

	// Clamp finite negative elapsed times (e.g. timer jitter) to 0.0 ms.
	const double sanitizedElapsed = (elapsedMs < 0.0) ? 0.0 : elapsedMs;
	return sanitizedElapsed < m_budgetMs;
}

double TimeSliceBudget::getRemainingBudgetMs(double elapsedMs) const
{
	if (m_budgetMs <= 0.0)
		return 0.0;

	if (!isFiniteD(elapsedMs))
		return 0.0;

	const double sanitizedElapsed = (elapsedMs < 0.0) ? 0.0 : elapsedMs;
	if (sanitizedElapsed >= m_budgetMs)
		return 0.0;

	return m_budgetMs - sanitizedElapsed;
}

void TimeSliceBudget::beginFrame()
{
	m_frameItemsProcessed = 0;
	m_frameItemsDeferred = 0;
	m_frameLastElapsedMs = 0.0;
	m_frameBudgetExhausted = false;
}

void TimeSliceBudget::recordItemProcessed()
{
	m_frameItemsProcessed = saturatingAddU64(m_frameItemsProcessed, 1);
	m_totalItemsProcessed = saturatingAddU64(m_totalItemsProcessed, 1);
}

void TimeSliceBudget::recordItemDeferred()
{
	recordItemsDeferred(1);
}

void TimeSliceBudget::recordItemsDeferred(uint64_t count)
{
	if (count == 0)
		return;

	m_frameItemsDeferred = saturatingAddU64(m_frameItemsDeferred, count);
	m_totalItemsDeferred = saturatingAddU64(m_totalItemsDeferred, count);

	if (m_frameItemsDeferred > m_peakItemsDeferredPerFrame)
		m_peakItemsDeferredPerFrame = m_frameItemsDeferred;
}

bool TimeSliceBudget::checkAndTrackBudget(double elapsedMs)
{
	if (isFiniteD(elapsedMs))
		m_frameLastElapsedMs = (elapsedMs < 0.0) ? 0.0 : elapsedMs;

	const bool hasRemaining = hasBudgetRemaining(elapsedMs);
	if (!hasRemaining)
		m_frameBudgetExhausted = true;

	return hasRemaining;
}

void TimeSliceBudget::endFrame(double elapsedMs)
{
	if (isFiniteD(elapsedMs))
	{
		const double sanitizedElapsed = (elapsedMs < 0.0) ? 0.0 : elapsedMs;
		m_frameLastElapsedMs = sanitizedElapsed;
		if ((m_budgetMs > 0.0) && (sanitizedElapsed >= m_budgetMs))
			m_frameBudgetExhausted = true;
	}
	else if (m_budgetMs > 0.0)
	{
		m_frameBudgetExhausted = true;
	}

	m_totalFrames = saturatingAddU64(m_totalFrames, 1);
	if (m_frameBudgetExhausted)
		m_totalBudgetExhaustedFrames = saturatingAddU64(m_totalBudgetExhaustedFrames, 1);
}

void TimeSliceBudget::reset()
{
	m_frameItemsProcessed = 0;
	m_frameItemsDeferred = 0;
	m_frameLastElapsedMs = 0.0;
	m_frameBudgetExhausted = false;
	m_totalItemsProcessed = 0;
	m_totalItemsDeferred = 0;
	m_peakItemsDeferredPerFrame = 0;
	m_totalFrames = 0;
	m_totalBudgetExhaustedFrames = 0;
}

void TimeSliceBudget::getTelemetry(TimeSliceTelemetry & out) const
{
	out.budgetMs = m_budgetMs;
	out.enabled = (m_budgetMs > 0.0);
	out.frameItemsProcessed = m_frameItemsProcessed;
	out.frameItemsDeferred = m_frameItemsDeferred;
	out.frameLastElapsedMs = m_frameLastElapsedMs;
	out.frameBudgetExhausted = m_frameBudgetExhausted;
	out.totalItemsProcessed = m_totalItemsProcessed;
	out.totalItemsDeferred = m_totalItemsDeferred;
	out.peakItemsDeferredPerFrame = m_peakItemsDeferredPerFrame;
	out.totalFrames = m_totalFrames;
	out.totalBudgetExhaustedFrames = m_totalBudgetExhaustedFrames;
}

TimeSliceTelemetry TimeSliceBudget::getTelemetry() const
{
	TimeSliceTelemetry telemetry;
	getTelemetry(telemetry);
	return telemetry;
}

} // namespace pacing
} // namespace nextgen
} // namespace swg
