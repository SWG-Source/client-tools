// ======================================================================
//
// FrameBudget.h  (browser build only, off by default: SharedFoundation/frameBudget=1)
//
// One time budget per frame for work that may finish a few frames later without changing behaviour. Every kind still
// runs where the native client runs it, in its own order; it asks before each item. With the switch off, every
// question is answered yes and the client works exactly as without this file.
//
// - 4 ms per frame for all kinds together (SharedFoundation/frameBudgetMs), 100 ms on the load screen.
// - As the waiting limit of a kind comes closer, it may use more time, spread over the frames left, up to
//   SharedFoundation/frameBudgetCatchUpMs (8) per frame. More work than fits then waits longer instead of making one
//   long frame. Age never decides what goes first: the nearest and in view does (urgency()). 0 = no cap.
// - Nothing within 32 m of the player waits at all.
// - A kind that has been refused for some frames gets one item outside the budget; one such item per frame, in turn.
//
// The clock can't stop an item that is already running: a single item over the budget still costs its full time.
// Waiting is counted on clock(): real time, but one frame counts for 100 ms at most. Otherwise a single long frame would
// put everything over its limit at once and cause the next long frame. Game thread only, except clock().
//
// ======================================================================

#ifndef INCLUDED_FrameBudget_H
#define INCLUDED_FrameBudget_H

#include <math.h>
#include <time.h>

class FrameBudget
{
public:

	enum Kind { K_finishedLoad, K_expiredTemplate, K_snapshotDelete, K_snapshotCreate, K_exchange, K_count };

	struct Report          // since the last call of takeReport
	{
		int    refused;      // questions answered no
		int    overLimit;    // items that had waited longer than their limit
		int    cappedFrames; // overload: frames that stopped at the cap with late items left
		double longestWaitMs;
		int    items[K_count];
		double totalMs[K_count];
		double worstMs[K_count];
		int    over4Ms[K_count];
	};

	static void configure(bool on, double budgetMs, double loadingMs, double catchUpMs = 8.0) { State &s = state(); s.on = on; s.catchUpMs = catchUpMs; s.budgetMs = budgetMs; s.loadingMs = loadingMs; }
	static bool isOn() { return state().on; }
	// for a while, whatever the configuration says
	static void setOn(bool const on) { State &s = state(); if (on && !s.on) s.frameStart = 0.0; s.on = on; }
	// what is left for all kinds in this frame, in milliseconds
	static double getLeft() { State const &s = state(); return s.on ? s.allowedMs - s.spentMs : 1.0e9; }

	static void beginFrame(bool loading) { beginFrame(loading, now()); }
	static void beginFrame(bool const loading, double const time)
	{
		State &s = state();
		if (!s.on)
			return;
		if (s.frameStart > 0.0)
		{
			double const ms = time - s.frameStart;
			s.frameMs += (ms - s.frameMs) * 0.1;
			__atomic_store_n(&s.clockUs, s.clockUs + static_cast<long long>((ms < 100.0 ? ms : 100.0) * 1000.0), __ATOMIC_RELAXED);
		}
		s.frameStart = time;
		s.allowedMs = loading ? s.loadingMs : s.budgetMs;
		s.spentMs = 0.0;
		for (int i = 0; i < K_count; ++i)
		{
			s.framesRefused[i] = s.refusedNow[i] ? s.framesRefused[i] + 1 : 0;
			s.refusedNow[i] = false;
			s.kindMs[i] = 0.0;
		}
		s.cappedNow = false;
		s.freeKind = -1;
		for (int i = 1; i <= K_count && s.freeKind < 0; ++i)
		{
			int const k = (s.lastFree + i) % K_count;
			if (s.framesRefused[k] >= cms_framesBeforeFree)
				s.freeKind = k;
		}
	}

	// waiting: items of this kind still to do. oldestMs: how long the oldest of them has waited. The caller then picks
	// the item that matters most (nearest, in view), not the oldest.
	static bool allow(Kind const kind, int const waiting, double const oldestMs, double const limitMs)
	{
		State &s = state();
		if (!s.on)
			return true;
		if (s.spentMs <= 0.0 || s.spentMs + s.averageMs[kind] <= s.allowedMs)
			return true;
		if (s.freeKind == kind)
		{
			s.lastFree = kind;
			s.freeKind = -1;
			return true;
		}
		bool const late = oldestMs >= limitMs;
		double const cap = s.catchUpMs > s.allowedMs ? s.catchUpMs : s.allowedMs;
		if (s.catchUpMs > 0.0 && s.spentMs + s.averageMs[kind] > cap && !mustRun(oldestMs, limitMs))
		{
			if (late && !s.cappedNow)
			{
				s.cappedNow = true;
				++s.report.cappedFrames;
			}
			return refuse(kind);
		}
		if (late)
			return true;

		// enough of this kind each frame that the last one is done before the limit (one frame kept in hand)
		double const frame = s.frameMs > 1.0 ? s.frameMs : 1.0;
		double framesLeft = (limitMs - oldestMs) / frame - 1.0;
		if (framesLeft < 1.0)
			framesLeft = 1.0;
		double const share = waiting * s.averageMs[kind] / framesLeft;
		if (share > s.allowedMs && s.kindMs[kind] < share - s.averageMs[kind] * 0.5)
			return true;
		return refuse(kind);
	}

	// An item this old runs whatever it costs, so a loop that waits for the work always ends.
	static bool mustRun(double const waitedMs, double const limitMs) { return waitedMs >= 20.0 * limitMs; }

	static void done(Kind const kind, double const ms, double const waitedMs, double const limitMs)
	{
		State &s = state();
		if (!s.on)
			return;
		s.spentMs += ms;
		s.kindMs[kind] += ms;
		s.averageMs[kind] = s.averageMs[kind] > 0.0 ? s.averageMs[kind] + (ms - s.averageMs[kind]) * 0.1 : ms;
		++s.report.items[kind];
		s.report.totalMs[kind] += ms;
		if (ms > s.report.worstMs[kind])
			s.report.worstMs[kind] = ms;
		if (ms > 4.0)
			++s.report.over4Ms[kind];
		if (waitedMs > s.report.longestWaitMs)
			s.report.longestWaitMs = waitedMs;
		if (waitedMs > limitMs)
			++s.report.overLimit;
	}

	// Where the player is and which way the camera looks: decides what goes first.
	static void setViewer(float x, float y, float z, float lookX, float lookY, float lookZ) { State &s = state(); s.hasViewer = true; s.eye[0] = x; s.eye[1] = y; s.eye[2] = z; s.look[0] = lookX; s.look[1] = lookY; s.look[2] = lookZ; }
	static void clearViewer() { state().hasViewer = false; }
	// Metres to the edge of something at a place that reaches that far around it; three times that when it is out of view
	// (its centre more than 60 degrees off). 0 when the player isn't known.
	static float urgency(float const x, float const y, float const z, float const reach = 0.0f)
	{
		State const &s = state();
		if (!s.hasViewer)
			return 0.0f;
		float const dx = x - s.eye[0], dy = y - s.eye[1], dz = z - s.eye[2];
		float const d = sqrtf(dx * dx + dy * dy + dz * dz);
		float const edge = d > reach ? d - reach : 0.0f;
		return edge <= cms_nearMetres || dx * s.look[0] + dy * s.look[1] + dz * s.look[2] >= 0.5f * d ? edge : 3.0f * edge;
	}
	// Objects that never wait at any distance: target, group, what the player stands in. Set again each frame; the pointers
	// are only compared, never used.
	static void clearImportant() { state().importantCount = 0; }
	static void addImportant(void const *rootObject) { State &s = state(); if (rootObject && s.importantCount < cms_maximumImportant) s.important[s.importantCount++] = rootObject; }
	static bool isImportant(void const *rootObject) { State const &s = state(); for (int i = 0; i < s.importantCount; ++i) if (s.important[i] == rootObject) return true; return false; }
	static bool isNear(float const urgency) { return urgency <= cms_nearMetres; }

	// any thread: stamp an item with this when it starts to wait
	static double clock() { return __atomic_load_n(&state().clockUs, __ATOMIC_RELAXED) * 0.001; }
	static double now() { timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1000.0 + t.tv_nsec * 1e-6; }
	static Report takeReport() { State &s = state(); Report const r = s.report; s.report = Report(); return r; }
	static void reset() { state() = State(); }

private:

	enum { cms_framesBeforeFree = 5, cms_nearMetres = 32, cms_maximumImportant = 64 };

	static bool refuse(Kind const kind) { State &s = state(); s.refusedNow[kind] = s.kindMs[kind] <= 0.0; ++s.report.refused; return false; }

	struct State
	{
		bool   on = false, hasViewer = false, cappedNow = false;
		float  eye[3] = {}, look[3] = {};
		void const *important[cms_maximumImportant] = {};
		int    importantCount = 0;
		long long clockUs = 0;   // read by the loader thread
		double budgetMs = 4.0, loadingMs = 100.0, catchUpMs = 0.0, allowedMs = 4.0, frameStart = 0.0, frameMs = 16.7, spentMs = 0.0;
		double kindMs[K_count] = {}, averageMs[K_count] = {};
		int    framesRefused[K_count] = {}, freeKind = -1, lastFree = 0;
		bool   refusedNow[K_count] = {};
		Report report = Report();
	};

	static State &state() { static State s; return s; }
};

#endif
