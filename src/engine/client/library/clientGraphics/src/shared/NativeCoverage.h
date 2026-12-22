#pragma once
#include "SceneVisibility.h"
#include <cfloat>
#include <cmath>

namespace SceneVisibility
{
	// Bound the projected sphere with its enclosing box, using the nearer
	// depth for the larger absolute extent. Both dimensions must be small.
	inline bool belowCoverage(View const &v, double x, double y, double z, double r,
		float minWidth, float minHeight)
	{
		if (!v.viewport.frustum || v.viewport.width <= 0 || v.viewport.height <= 0 ||
			!(r > 0 && z-r > v.nearZ && z+r < v.farZ && v.nearZ > 0) ||
			!(v.right > v.left && v.top > v.bottom) ||
			!(minWidth > 0 && minHeight > 0) ||
			minWidth > FLT_MAX || minHeight > FLT_MAX) return false;
		double const scale = 2*r*v.nearZ/(z-r);
		double const width = scale*(1+std::fabs(x)/z)*v.viewport.width/(v.right-v.left);
		double const height = scale*(1+std::fabs(y)/z)*v.viewport.height/(v.top-v.bottom);
		return width < minWidth && height < minHeight;
	}
}
