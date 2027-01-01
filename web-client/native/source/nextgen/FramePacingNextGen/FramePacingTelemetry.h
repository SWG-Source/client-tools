// ======================================================================
//
// FramePacingTelemetry.h
//
// Zero-allocation fixed-capacity frame pacing telemetry ring buffer
// (avg, p50, p95, p99, 1% low FPS, 0.1% low FPS, hitch count) and
// high-precision frame-rate limiter wait helper for SWG Next-Gen.
//
// ARCHITECTURAL GUARANTEES:
//   - Zero heap allocations during construction, recording, snapshot
//     computation, limiter calculation, and reset (inline fixed storage).
//   - Strictly VS2013 Update 5 (v120), C++98, and C++11 compatible.
//   - Zero external SDK or platform dependencies.
//   - Full sanitization of NaN, Inf, zero, and negative samples.
//   - Safe kill switch (`enabled`) that defaults on and gates recording.
//
// ======================================================================

#ifndef INCLUDED_FramePacingNextGen_FramePacingTelemetry_H
#define INCLUDED_FramePacingNextGen_FramePacingTelemetry_H

#include <stddef.h>
#include <stdint.h>

namespace swg
{
namespace nextgen
{
namespace pacing
{

// ----------------------------------------------------------------------
// Snapshot of computed frame-pacing statistics over the active window.
//
//   - hitchCount counts samples in the active window where:
//         sampleMs > (kHitchMedianMultiplier * p50Ms)
//      || sampleMs > kHitchAbsoluteMs
//     (i.e. > 2x median or > 33.3 ms).
//   - onePctLowFps is computed from the mean frame time of the slowest
//     max(1, ceil(sampleCount * 0.01)) frames in the window.
//   - pointOnePctLowFps is computed from the mean frame time of the
//     slowest max(1, ceil(sampleCount * 0.001)) frames in the window.
// ----------------------------------------------------------------------

struct FramePacingSnapshot
{
	size_t   sampleCount;
	uint64_t totalFramesRecorded;
	uint64_t rejectedSamples;
	double   minMs;
	double   maxMs;
	double   avgMs;
	double   avgFps;
	double   p50Ms;
	double   p95Ms;
	double   p99Ms;
	double   onePctLowFps;
	double   pointOnePctLowFps;
	size_t   hitchCount;
	bool     enabled;

	FramePacingSnapshot()
		: sampleCount(0)
		, totalFramesRecorded(0)
		, rejectedSamples(0)
		, minMs(0.0)
		, maxMs(0.0)
		, avgMs(0.0)
		, avgFps(0.0)
		, p50Ms(0.0)
		, p95Ms(0.0)
		, p99Ms(0.0)
		, onePctLowFps(0.0)
		, pointOnePctLowFps(0.0)
		, hitchCount(0)
		, enabled(false)
	{
	}
};

// ----------------------------------------------------------------------
// Fixed-capacity, zero-allocation frame-pacing telemetry collector.
// ----------------------------------------------------------------------

class FramePacingTelemetry
{
public:

	static const size_t kCapacity = 1024;
	static const double kHitchAbsoluteMs;
	static const double kHitchMedianMultiplier;

	FramePacingTelemetry();
	explicit FramePacingTelemetry(bool enabled);

	void setEnabled(bool enabled);
	bool isEnabled() const { return m_enabled; }

	// Clears the sample window and counters while preserving `enabled`.
	void reset();

	// Records a single frame duration in milliseconds, nanoseconds, or seconds.
	// Returns true if accepted; returns false if disabled or if the sample is
	// NaN, Inf, negative, or <= 0 (invalid samples increment rejectedSamples
	// when enabled).
	bool recordFrameMs(double frameMs);
	bool recordFrameNs(double frameNs);
	bool recordFrameSeconds(double frameSeconds);

	size_t   getCapacity() const            { return kCapacity; }
	size_t   getSampleCount() const         { return m_count; }
	uint64_t getTotalFramesRecorded() const { return m_totalFramesRecorded; }
	uint64_t getRejectedSamples() const     { return m_rejectedSamples; }

	// Computes percentiles, low-FPS metrics, and hitch count over the active
	// ring-buffer window using stack-local scratch storage (zero heap allocs).
	void computeSnapshot(FramePacingSnapshot & out) const;
	FramePacingSnapshot computeSnapshot() const;

	// High-precision frame limiter wait helper.
	// Returns remaining wait time in nanoseconds to reach targetFpsLimit.
	// Returns 0 if targetFpsLimit <= 0 (disabled), elapsedNs is NaN/Inf/< 0,
	// or elapsedNs has already met/exceeded the target frame budget.
	static uint64_t computeLimiterWaitNs(double elapsedNs, int targetFpsLimit);

private:

	double   m_samplesMs[kCapacity];
	size_t   m_head;
	size_t   m_count;
	uint64_t m_totalFramesRecorded;
	uint64_t m_rejectedSamples;
	bool     m_enabled;
};

} // namespace pacing
} // namespace nextgen
} // namespace swg

#endif // INCLUDED_FramePacingNextGen_FramePacingTelemetry_H
