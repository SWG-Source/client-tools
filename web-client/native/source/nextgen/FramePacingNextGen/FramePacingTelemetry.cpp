// ======================================================================
//
// FramePacingTelemetry.cpp
//
// Zero-allocation fixed-capacity frame pacing telemetry & high-precision
// frame limiter helper.
//
// Strictly VS2013 Update 5 (v120), C++98, and C++11 compatible.
// Zero external dependencies. Zero heap allocations.
//
// ======================================================================

#include "FramePacingTelemetry.h"

#include <algorithm>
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

const size_t FramePacingTelemetry::kCapacity;
const double FramePacingTelemetry::kHitchAbsoluteMs       = 33.3;
const double FramePacingTelemetry::kHitchMedianMultiplier = 2.0;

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

inline bool isValidPositiveFinite(double x)
{
	return isFiniteD(x) && (x > 0.0);
}

inline double computeSafeFps(double frameMs)
{
	if (!isValidPositiveFinite(frameMs))
		return 0.0;
	const double fps = 1000.0 / frameMs;
	return isFiniteD(fps) ? fps : 0.0;
}

double computeSafeMean(const double * values, size_t count)
{
	if (count == 0)
		return 0.0;

	double sum = 0.0;
	for (size_t i = 0; i < count; ++i)
		sum += values[i];

	const double denom = static_cast<double>(count);
	if (isFiniteD(sum))
		return sum / denom;

	// Overflow-safe fallback for extreme finite samples (e.g. near DBL_MAX).
	double scaledSum = 0.0;
	for (size_t i = 0; i < count; ++i)
		scaledSum += values[i] / denom;
	return isFiniteD(scaledSum) ? scaledSum : 0.0;
}

// Linear-interpolated percentile (R-7 / PERCENTILE.INC) over ascending array.
double computePercentileMs(const double * sorted, size_t count, double p)
{
	if (count == 0)
		return 0.0;
	if (count == 1)
		return sorted[0];
	if (p <= 0.0)
		return sorted[0];
	if (p >= 1.0)
		return sorted[count - 1];

	const double pos = p * static_cast<double>(count - 1);
	const size_t lo  = static_cast<size_t>(std::floor(pos));
	const size_t hi  = (lo + 1 < count) ? (lo + 1) : lo;
	const double frac = pos - static_cast<double>(lo);
	const double vLo = sorted[lo];
	const double vHi = sorted[hi];
	// Form avoids overflow when vLo and vHi are huge finite values.
	return vLo + (vHi - vLo) * frac;
}

double computeTailLowFps(const double * sorted, size_t count, double tailFraction)
{
	if (count == 0)
		return 0.0;

	const double rawTail = std::ceil(static_cast<double>(count) * tailFraction);
	size_t tailCount = 1;
	if (isFiniteD(rawTail) && rawTail > 1.0)
		tailCount = static_cast<size_t>(rawTail);
	if (tailCount > count)
		tailCount = count;

	const size_t startIndex = count - tailCount;
	const double meanWorstMs = computeSafeMean(sorted + startIndex, tailCount);
	return computeSafeFps(meanWorstMs);
}

} // anonymous namespace

// ======================================================================
// FramePacingTelemetry
// ======================================================================

FramePacingTelemetry::FramePacingTelemetry()
	: m_head(0)
	, m_count(0)
	, m_totalFramesRecorded(0)
	, m_rejectedSamples(0)
	, m_enabled(true)
{
	std::memset(m_samplesMs, 0, sizeof(m_samplesMs));
}

FramePacingTelemetry::FramePacingTelemetry(bool enabled)
	: m_head(0)
	, m_count(0)
	, m_totalFramesRecorded(0)
	, m_rejectedSamples(0)
	, m_enabled(enabled)
{
	std::memset(m_samplesMs, 0, sizeof(m_samplesMs));
}

void FramePacingTelemetry::setEnabled(bool enabled)
{
	m_enabled = enabled;
}

void FramePacingTelemetry::reset()
{
	std::memset(m_samplesMs, 0, sizeof(m_samplesMs));
	m_head                = 0;
	m_count               = 0;
	m_totalFramesRecorded = 0;
	m_rejectedSamples     = 0;
}

bool FramePacingTelemetry::recordFrameMs(double frameMs)
{
	if (!m_enabled)
		return false;

	if (!isValidPositiveFinite(frameMs))
	{
		++m_rejectedSamples;
		return false;
	}

	m_samplesMs[m_head] = frameMs;
	m_head = (m_head + 1) % kCapacity;
	if (m_count < kCapacity)
		++m_count;
	++m_totalFramesRecorded;
	return true;
}

bool FramePacingTelemetry::recordFrameNs(double frameNs)
{
	if (!m_enabled)
		return false;

	if (!isValidPositiveFinite(frameNs))
	{
		++m_rejectedSamples;
		return false;
	}

	return recordFrameMs(frameNs * 1.0e-6);
}

bool FramePacingTelemetry::recordFrameSeconds(double frameSeconds)
{
	if (!m_enabled)
		return false;

	if (!isValidPositiveFinite(frameSeconds))
	{
		++m_rejectedSamples;
		return false;
	}

	return recordFrameMs(frameSeconds * 1000.0);
}

void FramePacingTelemetry::computeSnapshot(FramePacingSnapshot & out) const
{
	out = FramePacingSnapshot();
	out.sampleCount         = m_count;
	out.totalFramesRecorded = m_totalFramesRecorded;
	out.rejectedSamples     = m_rejectedSamples;
	out.enabled             = m_enabled;

	if (m_count == 0)
		return;

	double scratch[kCapacity];
	std::memcpy(scratch, m_samplesMs, m_count * sizeof(double));
	std::sort(scratch, scratch + m_count);

	out.minMs              = scratch[0];
	out.maxMs              = scratch[m_count - 1];
	out.avgMs              = computeSafeMean(scratch, m_count);
	out.avgFps             = computeSafeFps(out.avgMs);
	out.p50Ms              = computePercentileMs(scratch, m_count, 0.50);
	out.p95Ms              = computePercentileMs(scratch, m_count, 0.95);
	out.p99Ms              = computePercentileMs(scratch, m_count, 0.99);
	out.onePctLowFps       = computeTailLowFps(scratch, m_count, 0.01);
	out.pointOnePctLowFps  = computeTailLowFps(scratch, m_count, 0.001);

	const double medianThreshold = kHitchMedianMultiplier * out.p50Ms;
	const double hitchThreshold =
		(isFiniteD(medianThreshold) && medianThreshold < kHitchAbsoluteMs)
			? medianThreshold
			: kHitchAbsoluteMs;

	size_t hitches = 0;
	for (size_t i = 0; i < m_count; ++i)
	{
		if (scratch[i] > hitchThreshold)
			++hitches;
	}
	out.hitchCount = hitches;
}

FramePacingSnapshot FramePacingTelemetry::computeSnapshot() const
{
	FramePacingSnapshot snap;
	computeSnapshot(snap);
	return snap;
}

uint64_t FramePacingTelemetry::computeLimiterWaitNs(double elapsedNs, int targetFpsLimit)
{
	if (targetFpsLimit <= 0)
		return 0;

	if (!isFiniteD(elapsedNs) || elapsedNs < 0.0)
		return 0;

	const double targetNs = 1000000000.0 / static_cast<double>(targetFpsLimit);
	const double waitNs   = targetNs - elapsedNs;
	if (!isFiniteD(waitNs) || waitNs <= 0.0)
		return 0;

	const double maxWaitNs = 1000000000.0;
	const double clampedWaitNs = (waitNs > maxWaitNs) ? maxWaitNs : waitNs;
	return static_cast<uint64_t>(clampedWaitNs);
}

} // namespace pacing
} // namespace nextgen
} // namespace swg
