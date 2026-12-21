#pragma once

#include "PortalVisibility.h"

namespace VisibilityProbe
{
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

	// NDC spans two units across each dimension of the viewport.
	constexpr Visibility::Rect widenPortal(Visibility::Rect r, int pixels, int w, int h)
	{
		if (w <= 0 || h <= 0 || pixels <= 0)
			return r;
		float const x = 2.f * pixels / w, y = 2.f * pixels / h;
		return {r.left - x, r.bottom - y, r.right + x, r.top + y};
	}
}
