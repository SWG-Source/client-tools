// ======================================================================
//
// FrameArenaPool.h
//
// Zero-allocation caller-supplied linear bump arena (FrameArenaPool)
// and cooperative time-sliced job budget tracker (TimeSliceBudget)
// for SWG Next-Gen.
//
// ARCHITECTURAL GUARANTEES:
//   - Zero heap allocations during construction, allocation, reset,
//     budget checking, and telemetry collection (no malloc/new calls).
//   - Strictly VS2013 Update 5 (v120), C++98, and C++11 compatible.
//   - Zero external SDK, GPU, or platform dependencies.
//   - Overflow-safe pointer and size arithmetic for all alignments and
//     requested byte counts.
//   - Full sanitization of NaN, Inf, and negative budget/elapsed inputs.
//   - `timeSliceBudgetMs` clamped to [0, 100], where 0 = disabled/unlimited.
//
// ======================================================================

#ifndef INCLUDED_FramePacingNextGen_FrameArenaPool_H
#define INCLUDED_FramePacingNextGen_FrameArenaPool_H

#include <stddef.h>
#include <stdint.h>

namespace swg
{
namespace nextgen
{
namespace pacing
{

// ----------------------------------------------------------------------
// Snapshot of FrameArenaPool usage and high-water-mark telemetry.
// ----------------------------------------------------------------------

struct FrameArenaStats
{
	size_t   capacityBytes;
	size_t   usedBytes;
	size_t   remainingBytes;
	size_t   highWaterMarkBytes;
	size_t   framePaddingBytes;
	size_t   frameAllocCount;
	size_t   frameFailedAllocCount;
	uint64_t totalAllocCount;
	uint64_t totalFailedAllocCount;
	uint64_t totalFramesReset;
	double   utilizationRatio;
	double   highWaterRatio;

	FrameArenaStats()
		: capacityBytes(0)
		, usedBytes(0)
		, remainingBytes(0)
		, highWaterMarkBytes(0)
		, framePaddingBytes(0)
		, frameAllocCount(0)
		, frameFailedAllocCount(0)
		, totalAllocCount(0)
		, totalFailedAllocCount(0)
		, totalFramesReset(0)
		, utilizationRatio(0.0)
		, highWaterRatio(0.0)
	{
	}
};

// ----------------------------------------------------------------------
// Caller-supplied-buffer linear bump arena with O(1) alloc and reset.
//
// Memory ownership remains strictly with the caller; FrameArenaPool
// never allocates, reallocates, or frees backing storage.
// ----------------------------------------------------------------------

class FrameArenaPool
{
public:

	static const size_t kDefaultAlignment = 16;

	FrameArenaPool();
	FrameArenaPool(void * buffer, size_t capacityBytes);

	// Rebinds the arena to a caller-supplied buffer and resets all
	// per-frame state and high-water-mark telemetry.
	// If `buffer` is null, the arena becomes empty (capacity 0).
	void attachBuffer(void * buffer, size_t capacityBytes);

	// Returns true if `value` is a non-zero power of two.
	static bool isPowerOfTwo(size_t value);

	// O(1) aligned linear bump allocation from the backing buffer.
	//   - Aligns the returned ADDRESS (not merely the offset) to
	//     `alignment`, so unaligned caller buffers are handled safely.
	//   - Returns null without moving the cursor if `sizeBytes == 0`.
	//   - Returns null and increments failed-alloc telemetry if no buffer
	//     is attached, `alignment` is not a power of two, or padding plus
	//     `sizeBytes` would overflow or exceed remaining capacity.
	void * allocate(size_t sizeBytes, size_t alignment = kDefaultAlignment);

	// Same as allocate(), then zeroes the returned range (O(sizeBytes)).
	void * allocateZeroed(size_t sizeBytes, size_t alignment = kDefaultAlignment);

	// Overflow-safe typed array allocation helper (raw uninitialized storage;
	// constructors/destructors are not invoked).
	template <typename T>
	T * allocateArray(size_t count, size_t alignment = kDefaultAlignment)
	{
		if (count == 0)
			return 0;
		const size_t maxCount = static_cast<size_t>(-1) / sizeof(T);
		if (count > maxCount)
		{
			recordOverflowFailure();
			return 0;
		}
		return static_cast<T *>(allocate(count * sizeof(T), alignment));
	}

	// O(1) per-frame rewind. Clears cursor and per-frame counters while
	// preserving high-water-mark and cumulative allocation telemetry.
	void reset();

	// Lowers the high-water mark to the current live used byte count.
	void resetHighWaterMark();

	// Temporary scratch scope helpers within the current frame.
	size_t saveMarker() const { return m_offset; }
	bool   restoreMarker(size_t marker);

	bool     isValid() const               { return (m_buffer != 0) && (m_capacity > 0); }
	size_t   getCapacity() const           { return m_capacity; }
	size_t   getUsedBytes() const          { return m_offset; }
	size_t   getRemainingBytes() const     { return m_capacity - m_offset; }
	size_t   getHighWaterMark() const      { return m_highWaterMark; }
	size_t   getFramePaddingBytes() const  { return m_framePaddingBytes; }
	size_t   getFrameAllocCount() const    { return m_frameAllocCount; }
	size_t   getFrameFailedAllocCount() const { return m_frameFailedAllocCount; }
	uint64_t getTotalAllocCount() const    { return m_totalAllocCount; }
	uint64_t getTotalFailedAllocCount() const { return m_totalFailedAllocCount; }
	uint64_t getTotalFramesReset() const   { return m_totalFramesReset; }

	void getStats(FrameArenaStats & out) const;
	FrameArenaStats getStats() const;

private:

	FrameArenaPool(const FrameArenaPool &);
	FrameArenaPool & operator=(const FrameArenaPool &);

	void recordOverflowFailure();

	unsigned char * m_buffer;
	size_t          m_capacity;
	size_t          m_offset;
	size_t          m_highWaterMark;
	size_t          m_framePaddingBytes;
	size_t          m_frameAllocCount;
	size_t          m_frameFailedAllocCount;
	uint64_t        m_totalAllocCount;
	uint64_t        m_totalFailedAllocCount;
	uint64_t        m_totalFramesReset;
};

// ----------------------------------------------------------------------
// Snapshot of TimeSliceBudget per-frame and cumulative telemetry.
// ----------------------------------------------------------------------

struct TimeSliceTelemetry
{
	double   budgetMs;
	bool     enabled;
	uint64_t frameItemsProcessed;
	uint64_t frameItemsDeferred;
	double   frameLastElapsedMs;
	bool     frameBudgetExhausted;
	uint64_t totalItemsProcessed;
	uint64_t totalItemsDeferred;
	uint64_t peakItemsDeferredPerFrame;
	uint64_t totalFrames;
	uint64_t totalBudgetExhaustedFrames;

	TimeSliceTelemetry()
		: budgetMs(0.0)
		, enabled(false)
		, frameItemsProcessed(0)
		, frameItemsDeferred(0)
		, frameLastElapsedMs(0.0)
		, frameBudgetExhausted(false)
		, totalItemsProcessed(0)
		, totalItemsDeferred(0)
		, peakItemsDeferredPerFrame(0)
		, totalFrames(0)
		, totalBudgetExhaustedFrames(0)
	{
	}
};

// ----------------------------------------------------------------------
// Cooperative time-sliced job budget tracker.
//
// `timeSliceBudgetMs` is sanitized and clamped to [0, 100]:
//   - 0.0 (default) means disabled / unlimited budget.
//   - Values > 100.0 or +Inf clamp to 100.0 ms.
//   - Values < 0.0, -Inf, or NaN sanitize to 0.0 ms (disabled).
//
// Elapsed time sanitization when enabled:
//   - NaN, +Inf, or -Inf fail closed (hasBudgetRemaining -> false).
//   - Finite negative elapsed times clamp to 0.0 ms.
// ----------------------------------------------------------------------

class TimeSliceBudget
{
public:

	static const double kMinBudgetMs;
	static const double kMaxBudgetMs;

	TimeSliceBudget();
	explicit TimeSliceBudget(double timeSliceBudgetMs);

	// Sanitizes and clamps a raw budget value into [0.0, 100.0].
	static double sanitizeBudgetMs(double timeSliceBudgetMs);

	void   setBudgetMs(double timeSliceBudgetMs);
	double getBudgetMs() const { return m_budgetMs; }
	bool   isEnabled() const   { return m_budgetMs > 0.0; }

	// Returns true when budget is disabled (0.0) or when sanitized
	// `elapsedMs < m_budgetMs`. Non-finite `elapsedMs` fails closed
	// (returns false) when budget is enabled.
	bool hasBudgetRemaining(double elapsedMs) const;

	// Returns remaining budget in ms when enabled (0.0 if exhausted,
	// non-finite elapsedMs, or when budget is disabled/unlimited).
	double getRemainingBudgetMs(double elapsedMs) const;

	// Starts a new frame's per-frame counters (preserves budget and totals).
	void beginFrame();

	// Records processed / deferred job items for the current frame.
	// Updates both per-frame and cumulative/peak telemetry immediately.
	void recordItemProcessed();
	void recordItemDeferred();
	void recordItemsDeferred(uint64_t count);

	// Evaluates hasBudgetRemaining(elapsedMs) and records elapsed time and
	// budget-exhaustion state for the current frame.
	bool checkAndTrackBudget(double elapsedMs);

	// Finalizes the current frame, recording elapsed time and incrementing
	// frame counters (including budget-exhausted frame count if triggered).
	void endFrame(double elapsedMs);

	// Clears both per-frame and cumulative telemetry while preserving budget.
	void reset();

	uint64_t getFrameItemsProcessed() const        { return m_frameItemsProcessed; }
	uint64_t getFrameItemsDeferred() const         { return m_frameItemsDeferred; }
	double   getFrameLastElapsedMs() const         { return m_frameLastElapsedMs; }
	bool     wasFrameBudgetExhausted() const       { return m_frameBudgetExhausted; }
	uint64_t getTotalItemsProcessed() const        { return m_totalItemsProcessed; }
	uint64_t getTotalItemsDeferred() const         { return m_totalItemsDeferred; }
	uint64_t getPeakItemsDeferredPerFrame() const  { return m_peakItemsDeferredPerFrame; }
	uint64_t getTotalFrames() const                { return m_totalFrames; }
	uint64_t getTotalBudgetExhaustedFrames() const { return m_totalBudgetExhaustedFrames; }

	void getTelemetry(TimeSliceTelemetry & out) const;
	TimeSliceTelemetry getTelemetry() const;

private:

	double   m_budgetMs;
	uint64_t m_frameItemsProcessed;
	uint64_t m_frameItemsDeferred;
	double   m_frameLastElapsedMs;
	bool     m_frameBudgetExhausted;
	uint64_t m_totalItemsProcessed;
	uint64_t m_totalItemsDeferred;
	uint64_t m_peakItemsDeferredPerFrame;
	uint64_t m_totalFrames;
	uint64_t m_totalBudgetExhaustedFrames;
};

} // namespace pacing
} // namespace nextgen
} // namespace swg

#endif // INCLUDED_FramePacingNextGen_FrameArenaPool_H
