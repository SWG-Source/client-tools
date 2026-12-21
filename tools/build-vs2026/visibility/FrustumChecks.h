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
}
