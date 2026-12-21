#pragma once
#include "VisibilityProbe.h"

namespace VisibilityProbe
{
	// The v28 marker set remains parent-only until combined testing is requested.
	constexpr bool liveStaticTrial(bool requested, bool parentFirst, bool combined)
	{
		return requested && (!parentFirst || combined);
	}
	static_assert(!liveStaticTrial(false, false, false), "diagnostic");
	static_assert(!liveStaticTrial(false, false, true), "combined marker alone");
	static_assert(!liveStaticTrial(false, true, true), "static marker required");
	static_assert(!liveStaticTrial(false, true, false), "parent only");
	static_assert(!liveStaticTrial(true, true, false), "v28 fallback");
	static_assert(liveStaticTrial(true, true, true), "combined trial");
	static_assert(liveStaticTrial(true, false, false), "original static trial");
	static_assert(liveStaticTrial(true, false, true), "original order restored");

	constexpr unsigned sampleIntervalMs(bool live)
	{
		return live ? 500u : 1000u;
	}

	// Independent of sampling frequency. Same render thread as begin().
	constexpr bool skipReady(bool previous, unsigned elapsed)
	{
		return !previous || elapsed >= 1000u;
	}

	static_assert(sampleIntervalMs(false) == 1000 && sampleIntervalMs(true) == 500, "trial cadence");
	static_assert(skipReady(false, 0), "first eligible draw");
	static_assert(!skipReady(true, 500) && !skipReady(true, 999), "cooldown");
	static_assert(skipReady(true, 1000), "one second");
	static_assert(!skipReady(true, 400u - 4294966796u), "tick wrap");

	// A visit starts on a camera cell change, including between samples.
	struct RoomVisit
	{
		unsigned id = 0, next = 1;
		unsigned previous = 0, mask = 0;
		unsigned lastFrame = 0;
		bool sampled = false;

		static constexpr unsigned longBurst = 9;
		unsigned length = 3; // Includes the control.
		bool continuous = false;

		// Duplicate views cannot advance a burst.
		constexpr bool due(unsigned frame, unsigned elapsed, unsigned interval)
		{
			if (sampled && frame == lastFrame)
				return false;
			if (next > 1 && (!sampled || frame - lastFrame != 1u || elapsed >= interval))
				next = 1;
			if (!continuous && sampled && next == 1 && elapsed < length * interval)
				return false;
			sampled = true;
			lastFrame = frame;
			return true;
		}
		struct Identity { unsigned long long owner, child; };
		Identity slots[roomBatchLimit] = {};

		// Bits retain their control positions even if traversal order changes.
		constexpr bool accept(unsigned step, unsigned long long owner, unsigned long long child)
		{
			if (!owner || !child)
				return false;
			for (unsigned i = 0; i < roomBatchLimit; ++i)
			{
				unsigned const bit = 1u << i;
				if (mask & bit)
					continue;
				if (step == 1)
					slots[i] = Identity{owner, child};
				else if (!(previous & bit) || slots[i].owner != owner || slots[i].child != child)
					continue;
				mask |= bit;
				return true;
			}
			return false;
		}

		constexpr void enter()
		{
			++id;
			next = 1;
		}

		constexpr unsigned beginSample()
		{
			unsigned const step = next;
			previous = step == 1 ? 0 : mask;
			mask = 0;
			next = 1; // No selection breaks the sequence.
			return step;
		}

		constexpr bool select(unsigned step, bool failed)
		{
			next = failed || step >= length ? 1 : step + 1;
			return !failed && step > 1;
		}
	};

	// Only eligible samples advance the schedule. The first is always a control.
	struct RoomSchedule
	{
		bool armed = false, previous = false, failed = false;
		unsigned last = 0;

		// All members of one query share a decision and consume one schedule slot.
		constexpr bool selectMember(unsigned index, bool live, unsigned now)
		{
			return index ? live : select(now);
		}

		constexpr bool select(unsigned now)
		{
			bool const live = armed && !failed && skipReady(previous, now - last);
			armed = !live;
			if (live)
			{
				last = now;
				previous = true;
			}
			return live;
		}
	};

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

	// Diagnostic bands use the nearest face of the projected bounds.
	enum class DistanceBand { Under32, Under64, Distant };
	constexpr DistanceBand distanceBand(float nearest)
	{
		return nearest < 32.f ? DistanceBand::Under32 :
			nearest < 64.f ? DistanceBand::Under64 : DistanceBand::Distant;
	}
	static_assert(distanceBand(31.99f) == DistanceBand::Under32, "near");
	static_assert(distanceBand(32.f) == DistanceBand::Under64, "middle starts at 32");
	static_assert(distanceBand(63.99f) == DistanceBand::Under64, "middle ends below 64");
	static_assert(distanceBand(64.f) == DistanceBand::Distant, "live threshold");

	constexpr bool canTestStatic(unsigned skipped, unsigned retries, unsigned terrain, unsigned submitted)
	{
		return skipped == 0 && retries < 2 && terrain > 0 && terrain == submitted;
	}

	// The original five positions are already checked before this pass.
	constexpr bool extraGridPoint(unsigned x, unsigned y)
	{
		return !((x == 2 && y == 2) || ((x == 0 || x == 4) && (y == 0 || y == 4)));
	}

	constexpr double gridPosition(double low, double high, unsigned index)
	{
		return low + (high - low) * (index * .25);
	}

	constexpr unsigned extraPointCount()
	{
		unsigned count = 0;
		for (unsigned i = 0; i < 25; ++i)
			if (extraGridPoint(i % 5, i / 5))
				++count;
		return count;
	}

	static_assert(extraPointCount() == 20, "complete 5x5 grid");

	constexpr bool allowStaticSkip(bool enabled, unsigned hits, unsigned extra, float nearest)
	{
		return enabled && hits == 5 && extra == extraPointCount() && nearest >= 64.f;
	}

	static_assert(canTestStatic(0, 0, 1, 1), "terrain only");
	static_assert(!canTestStatic(1, 1, 1, 1), "one submission per sample");
	static_assert(!canTestStatic(0, 2, 1, 1), "bounded ray work");
	static_assert(!canTestStatic(0, 0, 0, 0), "no terrain");
	static_assert(!canTestStatic(0, 0, 1, 2), "mixed occluders");
	static_assert(!allowStaticSkip(false, 5, 20, 80.f), "marker disabled");
	static_assert(!allowStaticSkip(true, 4, 20, 80.f), "partial coverage");
	static_assert(!allowStaticSkip(true, 5, 20, 63.f), "nearby mesh");
	static_assert(!allowStaticSkip(true, 5, 19, 80.f), "one clear grid point");
	static_assert(allowStaticSkip(true, 5, 20, 64.f), "distant covered mesh");
}
