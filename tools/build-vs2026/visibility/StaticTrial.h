#pragma once

namespace VisibilityProbe
{
	constexpr bool canTestStatic(unsigned skipped, unsigned retries, unsigned terrain, unsigned submitted)
	{
		return skipped == 0 && retries < 2 && terrain > 0 && terrain == submitted;
	}

	constexpr bool allowStaticSkip(bool enabled, unsigned hits, float nearest)
	{
		return enabled && hits == 5 && nearest >= 64.f;
	}

	static_assert(canTestStatic(0, 0, 1, 1), "terrain only");
	static_assert(!canTestStatic(1, 1, 1, 1), "one submission per sample");
	static_assert(!canTestStatic(0, 2, 1, 1), "bounded ray work");
	static_assert(!canTestStatic(0, 0, 0, 0), "no terrain");
	static_assert(!canTestStatic(0, 0, 1, 2), "mixed occluders");
	static_assert(!allowStaticSkip(false, 5, 80.f), "marker disabled");
	static_assert(!allowStaticSkip(true, 4, 80.f), "partial coverage");
	static_assert(!allowStaticSkip(true, 5, 63.f), "nearby mesh");
	static_assert(allowStaticSkip(true, 5, 64.f), "distant covered mesh");
}
