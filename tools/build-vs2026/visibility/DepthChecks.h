#pragma once

#include "VisibilityProbe.h"
#include <cmath>

namespace VisibilityProbe
{
	struct PoseDelta
	{
		bool position, rotation, scale, invalid;
	};

	inline PoseDelta poseDelta(Matrix const &a, Matrix const &b)
	{
		PoseDelta d = {};
		for (int i = 0; i < 3; ++i)
		{
			float const translation = a.m[i][3] - b.m[i][3];
			if (!std::isfinite(translation))
				d.invalid = true;
			else if (std::fabs(translation) > .02f)
				d.position = true;
			double aa = 0, bb = 0;
			for (int j = 0; j < 3; ++j)
			{
				aa += double(a.m[j][i])*a.m[j][i];
				bb += double(b.m[j][i])*b.m[j][i];
			}
			if (!std::isfinite(aa) || !std::isfinite(bb) || aa < 1.e-12 || bb < 1.e-12)
			{
				d.invalid = true;
				continue;
			}
			double const la = std::sqrt(aa), lb = std::sqrt(bb);
			if (std::fabs(la-lb) > .001)
				d.scale = true;
			for (int j = 0; j < 3; ++j)
				if (std::fabs(a.m[j][i]/la - b.m[j][i]/lb) > .001)
					d.rotation = true;
		}
		return d;
	}

	inline bool differentTransform(Matrix const &a, Matrix const &b)
	{
		for (int row = 0; row < 3; ++row)
			for (int col = 0; col < 4; ++col)
				if (!(std::fabs(a.m[row][col] - b.m[row][col]) <= (col == 3 ? .02f : .001f)))
					return true;
		return false;
	}

	// Mesh indices are zero-based. The target's own submission comes
	// after its report and is also excluded by instance in terrainHits.
	constexpr bool availableAtReport(unsigned meshIndex, unsigned submitted)
	{
		return meshIndex < submitted;
	}

	// Independent of the live draw gate. Called after the first five hits.
	enum class GridResult { Earlier, Later, Gap };
	constexpr GridResult gridResult(bool firstEarly, bool extraEarly, bool complete)
	{
		return !complete ? GridResult::Gap :
			firstEarly && extraEarly ? GridResult::Earlier : GridResult::Later;
	}

	// Evaluate triangle coverage on a single NDC ray without the rasterizer.
	// Vertices have positive W. Barycentric weights in the sheared plane
	// (X - xW, Y - yW) interpolate camera depth directly.
	constexpr double rayEdge(float const *u, float const *v, double x, double y)
	{
		return (u[0]-x*u[3])*(v[1]-y*v[3]) - (u[1]-y*u[3])*(v[0]-x*v[3]);
	}

	constexpr bool blocksRay(float const *a, float const *b, float const *c, double x, double y, double limit)
	{
		double const wa = rayEdge(b,c,x,y), wb = rayEdge(c,a,x,y), wc = rayEdge(a,b,x,y);
		if (!((wa >= 0 && wb >= 0 && wc >= 0) || (wa <= 0 && wb <= 0 && wc <= 0)))
			return false;
		double const sum = wa + wb + wc;
		return sum != 0 && (wa*a[3] + wb*b[3] + wc*c[3])/sum < limit;
	}
}
