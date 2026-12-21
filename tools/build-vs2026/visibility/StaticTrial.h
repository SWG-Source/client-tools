#pragma once
#include "VisibilityProbe.h"

namespace VisibilityProbe
{
	constexpr MeshKind historyGate(bool sameInstanceAndOwner, unsigned ageMs, bool changed)
	{
		return !sameInstanceAndOwner ? MeshKind::MissingHistory :
			ageMs < 1000 ? MeshKind::RecentWrite :
			changed ? MeshKind::PoseChanged : MeshKind::Direct;
	}
	static_assert(historyGate(false, 5000, false) == MeshKind::MissingHistory, "wrong owner or evicted");
	static_assert(historyGate(true, 999, false) == MeshKind::RecentWrite, "too recent");
	static_assert(historyGate(true, 1000, true) == MeshKind::PoseChanged, "stale pose");
	static_assert(historyGate(true, 1000, false) == MeshKind::Direct, "stationary");

	// An uncached object must also have a matching observation in a
	// preceding sample of this registration. Times are unsigned tick deltas.
	constexpr bool confirmedStatic(bool cached, bool observed, unsigned elapsed)
	{
		return cached || (observed && elapsed >= 1000 && elapsed <= 3000);
	}
	static_assert(confirmedStatic(true, false, 0), "cached path");
	static_assert(!confirmedStatic(false, false, 1000), "first observation");
	static_assert(!confirmedStatic(false, true, 0), "same frame");
	static_assert(!confirmedStatic(false, true, 999), "too soon");
	static_assert(confirmedStatic(false, true, 1000), "next sample");
	static_assert(!confirmedStatic(false, true, 3001), "stale observation");
	static_assert(confirmedStatic(false, true, 500u - 4294966796u), "tick wrap");

	constexpr bool acceptsMesh(MeshKind kind, bool parent)
	{
		return parent ? kind == MeshKind::CurrentDetail : kind == MeshKind::Direct;
	}
	static_assert(acceptsMesh(MeshKind::Direct, false), "direct mesh");
	static_assert(!acceptsMesh(MeshKind::Direct, true), "unexpected parent");
	static_assert(acceptsMesh(MeshKind::CurrentDetail, true), "verified active detail");
	static_assert(!acceptsMesh(MeshKind::CurrentDetail, false), "detached detail");
	static_assert(!acceptsMesh(MeshKind::OtherDetail, true), "unverified detail");
	static_assert(!acceptsMesh(MeshKind::Fade, true), "fading");
	static_assert(!acceptsMesh(MeshKind::Moving, false), "dynamic");
	static_assert(!acceptsMesh(MeshKind::Portal, false), "portal");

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
