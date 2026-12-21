#pragma once

#include "VisibilityProbe.h"
#include <cmath>

namespace VisibilityProbe
{
	inline bool differentTransform(Matrix const &a, Matrix const &b)
	{
		for (int row = 0; row < 3; ++row)
			for (int col = 0; col < 4; ++col)
				if (!(std::fabs(a.m[row][col] - b.m[row][col]) <= (col == 3 ? .02f : .001f)))
					return true;
		return false;
	}

	// Evaluate triangle coverage on a single NDC ray without the rasterizer.
	// Vertices have positive W. Barycentric weights in the sheared plane
	// (X - xW, Y - yW) interpolate camera depth directly.
	inline bool blocksRay(float const *a, float const *b, float const *c, double x, double y, double limit)
	{
		auto edge = [=](float const *u, float const *v) {
			return (u[0]-x*u[3])*(v[1]-y*v[3]) - (u[1]-y*u[3])*(v[0]-x*v[3]);
		};
		double const wa = edge(b,c), wb = edge(c,a), wc = edge(a,b);
		if (!((wa >= 0 && wb >= 0 && wc >= 0) || (wa <= 0 && wb <= 0 && wc <= 0)))
			return false;
		double const sum = wa + wb + wc;
		return sum != 0 && (wa*a[3] + wb*b[3] + wc*c[3])/sum < limit;
	}
}
