#pragma once

#include "PortalVisibility.h"
#include "VisibilityProbe.h"

namespace VisibilityProbe
{
	// The inputs describe a camera-space sphere and an off-axis frustum.
	// Touching a plane is visible. Compare signed distances without normalizing.
	constexpr bool outsidePlane(double signedDistance, double a, double b, double radius)
	{
		return signedDistance < 0 && signedDistance * signedDistance > radius * radius * (a*a + b*b);
	}

	constexpr bool worldCandidate(Point c, double radius, Projection v, double farZ)
	{
		double const n = v.nearZ, z = c.z;
		double const dx = 2.0 * (v.right - v.left) / v.viewportWidth;
		double const dy = 2.0 * (v.top - v.bottom) / v.viewportHeight;
		double const l = v.left - dx, r = v.right + dx, b = v.bottom - dy, t = v.top + dy;
		return z + radius >= n && z - radius <= farZ &&
			!outsidePlane(n*c.x - l*z, n, l, radius) && !outsidePlane(r*z - n*c.x, n, r, radius) &&
			!outsidePlane(n*c.y - b*z, n, b, radius) && !outsidePlane(t*z - n*c.y, n, t, radius);
	}

	// Record a prediction before dPVS reports any objects. This never gates drawing.
	enum class PropDecision { Keep, Fallback, PortalOnly, Outside, Count };

	constexpr PropDecision decideProp(bool truncated, bool unreliable, bool reached, bool inView)
	{
		if (truncated || unreliable)
			return PropDecision::Fallback;
		if (reached)
			return PropDecision::Keep;
		return inView ? PropDecision::PortalOnly : PropDecision::Outside;
	}

	// Both boxes must clear the same side of the screen by more than eight
	// pixels. A near/far sentinel alone is never evidence for a side rejection.
	constexpr bool sameOutsideEdge(Visibility::Rect a, Visibility::Rect b, int width, int height)
	{
		if (width <= 0 || height <= 0)
			return false;
		float const x = 1.f + 16.f / width, y = 1.f + 16.f / height;
		return (a.left > x && b.left > x) || (a.right < -x && b.right < -x) ||
			(a.bottom > y && b.bottom > y) || (a.top < -y && b.top < -y);
	}

	constexpr bool roomTrialAllows(bool enabled, PropDecision decision, bool eligible, bool commonEdge,
		bool previousSkip, bool cooldownReady)
	{
		return enabled && decision == PropDecision::Outside && eligible && commonEdge && !previousSkip && cooldownReady;
	}

	// First failed check per owner. Keep the order aligned with the CSV header.
	enum class RoomBlock { Secondary, Children, Scan, Bounds, Context, Parent, Unbounded, Write, Skeletal, Behind, Pose, Ready };

	constexpr RoomBlock roomCheck(bool primary, bool children, bool complete, bool bounds,
		bool context, bool parent, RoomBlock source)
	{
		return !primary ? RoomBlock::Secondary : children ? RoomBlock::Children :
			!complete ? RoomBlock::Scan : !bounds ? RoomBlock::Bounds :
			source != RoomBlock::Ready ? source : !context ? RoomBlock::Context :
			parent ? RoomBlock::Parent : RoomBlock::Ready;
	}

	struct RoomCounts
	{
		unsigned owners = 0, candidates = 0, matched = 0, rejectedSeen = 0;

		constexpr void report(bool sameCell, bool candidate, bool &seen, unsigned &mismatch)
		{
			if (seen)
				return;
			if (!sameCell)
			{
				++mismatch;
				return;
			}
			seen = true;
			if (candidate)
				++matched;
			else
				++rejectedSeen;
		}
	};

	// Only retry a finite camera-cell rejection. The near-plane sentinel
	// never represents a screen edge. A corner must pass on both axes.
	enum class ScreenResult { BehindNear, Margin, Outside };

	constexpr ScreenResult retryScreen(Visibility::Rect r, bool behindNear, int w, int h)
	{
		if (behindNear)
			return ScreenResult::BehindNear;
		if (w <= 0 || h <= 0)
			return ScreenResult::Outside;
		float const x = 1.f + 4.f / w;
		float const y = 1.f + 4.f / h;
		return r.left <= x && r.right >= -x && r.bottom <= y && r.top >= -y
			? ScreenResult::Margin : ScreenResult::Outside;
	}

	// Diagnose only rejected neighboring objects from a depth-free query.
	enum class NeighborMiss { Unreachable, Near, Edge, Outside, Window, Count };

	constexpr NeighborMiss classifyNeighbor(bool reached, Visibility::Rect r, bool behindNear, int w, int h)
	{
		if (!reached)
			return NeighborMiss::Unreachable;
		if (behindNear)
			return NeighborMiss::Near;
		if (r.left < 1 && r.right > -1 && r.bottom < 1 && r.top > -1)
			return NeighborMiss::Window;
		return retryScreen(r, false, w, h) == ScreenResult::Margin
			? NeighborMiss::Edge : NeighborMiss::Outside;
	}

	// Classify only reliable bounds rejected by expandForDepth. Check the
	// original footprint first so padding cannot bring an offscreen mesh back.
	enum class EdgeCase { NearPlane, Outside, Close, Partial, Padding, Count };

	constexpr EdgeCase classifyEdge(Visibility::Rect r, bool behindNear, float nearest, float biased, float nearZ)
	{
		if (behindNear || !(biased > nearZ))
			return EdgeCase::NearPlane;
		if (r.left >= 1 || r.right <= -1 || r.bottom >= 1 || r.top <= -1)
			return EdgeCase::Outside;
		if (nearest < 64.f)
			return EdgeCase::Close;
		return r.left < -1 || r.right > 1 || r.bottom < -1 || r.top > 1
			? EdgeCase::Partial : EdgeCase::Padding;
	}

	// NDC spans two units across each dimension of the viewport.
	constexpr Visibility::Rect widenPortal(Visibility::Rect r, int pixels, int w, int h)
	{
		if (w <= 0 || h <= 0 || pixels <= 0)
			return r;
		float const x = 2.f * pixels / w, y = 2.f * pixels / h;
		return {r.left - x, r.bottom - y, r.right + x, r.top + y};
	}

	// A portal between the eye and near plane can reveal geometry beyond it.
	constexpr bool keepNearOpening(float farthest, float nearZ)
	{
		return farthest >= -nearZ && farthest < nearZ;
	}

	constexpr bool overlapsPaddedViewport(Visibility::Rect r, int width, int height)
	{
		Visibility::Rect clipped = {};
		return Visibility::intersect({-1,-1,1,1}, widenPortal(r, 2, width, height), clipped);
	}
}
