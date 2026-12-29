// HelperPool.cpp
// Builds alone too (no engine includes outside the browser build), so that the proof tools can test it natively.

#ifdef __EMSCRIPTEN__
#include "sharedThread/FirstSharedThread.h"
#endif
#include "HelperPool.h"

#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#include <emscripten/threading.h>
#include <emscripten/stack.h>
#elif !defined(HELPER_POOL_HARNESS)
#include <errno.h>
#include <linux/futex.h>
#include <sys/syscall.h>
#include <time.h>
#include <unistd.h>
#endif

#ifndef HELPER_POOL_HARNESS    // the harness brings its own threads, waits and clock
#define HELPER_POOL_SPINS 2000
#define HELPER_POOL_LIMIT 10000.0
#endif

bool HelperPool::ms_proving;
bool HelperPool::ms_watch;

namespace HelperPoolNamespace
{
	// The job in one word: its number (24 bits), how many pieces it has (20) and the next one to take (20). A helper that
	// wakes up late can therefore never take a piece of a newer job by mistake, nor one past the end.
	uint64_t            ms_ticket;
	uint64_t const      cms_twenty = (1u << 20) - 1;

	// Written before the ticket, read after a piece was taken. They stay valid until that piece is counted as done.
	HelperPool::Piece   ms_piece;
	void               *ms_context;

	uint32_t            ms_done;       // pieces done; cms_died is added when a helper stops, so that a sleeping join notices
	uint32_t const      cms_died = 1u << 24;
	uint32_t            ms_joinSleeps;
	uint32_t            ms_sequence;   // helpers sleep on it; goes up with every job
	uint32_t            ms_stop;

	enum State { S_idle, S_busy, S_dead, S_left };
	struct Helper
	{
		pthread_t       thread;
		uint32_t        state;
		uint32_t        pieces;        // done since the start, for the display
		char            alone[64 - sizeof(pthread_t) - 2 * sizeof(uint32_t)];    // no two helpers write the same cache line
	};
	Helper              ms_helper[HelperPool::cms_storage];
	int                 ms_helpers;

	enum Fault { F_none, F_threw = 1, F_died = 2, F_forbidden = 4, F_stack = 8 };
	uint32_t            ms_fault;
	uint32_t            ms_first;      // the first fault: its kind << 24 | its piece + 1 (0: in no piece). A stopped helper goes before all others
	char const         *ms_where;      // the first forbidden place a piece reached
	uint32_t            ms_foreign;    // calls of run() by other threads
	bool                ms_broken;     // game thread only: a helper stopped, the pool stays off
	bool                ms_lost;       // a helper did not even answer remove(): it may still run, so no new ones
	bool                ms_foreignStops;
	bool                ms_owned;      // both are read by any thread at any time
	pthread_t           ms_owner;

	HelperPool::FaultHandler ms_handler;
	void              (*ms_begin)();
	void              (*ms_end)();

	int                 ms_violations;
	uint32_t            ms_wrote[HelperPool::cms_sites];
	uint32_t            ms_onHelpers;
	unsigned            ms_round;
	bool                ms_delays;     // prove() only: written between two sections

	__thread bool       ms_inPiece;
	__thread bool       ms_isHelper;
	__thread int        ms_index;
	__thread unsigned   ms_delaySeed;

#ifdef __EMSCRIPTEN__
	void   waitOn(uint32_t *word, uint32_t value, double milliseconds) { emscripten_futex_wait(word, value, milliseconds); }
	void   wakeUp(uint32_t *word, int number)                          { emscripten_futex_wake(word, number); }
	double now()                                                       { return emscripten_get_now(); }
#elif !defined(HELPER_POOL_HARNESS)
	void   waitOn(uint32_t *word, uint32_t value, double milliseconds)
	{
		timespec t;
		t.tv_sec = static_cast<time_t>(milliseconds / 1000);
		t.tv_nsec = static_cast<long>((milliseconds - t.tv_sec * 1000.0) * 1e6);
		syscall(SYS_futex, word, FUTEX_WAIT_PRIVATE, value, &t, 0, 0);
	}
	void   wakeUp(uint32_t *word, int number) { syscall(SYS_futex, word, FUTEX_WAKE_PRIVATE, number, 0, 0, 0); }
	double now()                              { timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e3 + t.tv_nsec * 1e-6; }
#endif

	// Counts only time in which the game thread itself was running. A suspended page, a sleeping laptop or a stopped process
	// shows up as one long step and counts as a short one.
	struct Patience
	{
		double last, used, limit;

		Patience(double const l) : last(now()), used(0), limit(l) {}

		bool over()
		{
			double const t = now();
			double const step = t - last;
			last = t;
			used += step < 0 ? 0 : step < 100.0 ? step : 100.0;
			return used > limit;
		}
	};

	// The game's handler writes the crash report and does not come back. Without one, or when it does: `end` stops here.
	void report(char const * const name, char const * const what, char const * const where, int const piece, bool const end)
	{
		char text[200];
		int const length = snprintf(text, sizeof(text), "job %s: %s%s", name, what, where);
		if (piece >= 0 && length < static_cast<int>(sizeof(text)))
			snprintf(text + length, sizeof(text) - length, " (piece %d, %d helpers)", piece, ms_helpers);
		if (ms_handler)
			(*ms_handler)(text);
		else
			fprintf(stderr, "HelperPool: %s\n", text);
		if (end || !ms_handler)
			abort();
	}

	// Kind, piece and place of the report belong together: only the first one writes them. piece -1: in no piece.
	void raise(Fault const fault, int const piece, char const * const where = 0)
	{
		uint32_t none = 0;
		uint32_t const first = static_cast<uint32_t>(fault) << 24 | static_cast<uint32_t>(piece + 1);
		if (fault == F_died)
			__atomic_store_n(&ms_first, first, __ATOMIC_RELEASE);
		else if (__atomic_compare_exchange_n(&ms_first, &none, first, false, __ATOMIC_ACQ_REL, __ATOMIC_ACQUIRE) && where)
			__atomic_store_n(&ms_where, where, __ATOMIC_RELEASE);
		__atomic_fetch_or(&ms_fault, static_cast<uint32_t>(fault), __ATOMIC_SEQ_CST);
	}

	// The lowest part of a helper's stack is filled with a mark. In the browser a stack that runs over writes into its
	// neighbour without a word; a damaged mark says so before that. It cannot see one large jump across it.
	struct StackMark
	{
		enum { words = 128 };
		uint32_t volatile *low;

		StackMark();
		bool whole() const
		{
			for (int i = 0; low && i < words; ++i)
				if (low[i] != 0x5ac4ed00u)
					return false;
			return true;
		}
	};

	StackMark::StackMark() : low(0)
	{
#ifdef __EMSCRIPTEN__
		low = reinterpret_cast<uint32_t volatile *>(emscripten_stack_get_end() + 64);    // Emscripten may keep a mark of its own below
#elif !defined(HELPER_POOL_HARNESS)
		pthread_attr_t attributes;
		void *start = 0;
		size_t size = 0;
		if (pthread_getattr_np(pthread_self(), &attributes) == 0)
		{
			pthread_attr_getstack(&attributes, &start, &size);
			pthread_attr_destroy(&attributes);
			low = static_cast<uint32_t volatile *>(start);
		}
#endif
		for (int i = 0; low && i < words; ++i)
			low[i] = 0x5ac4ed00u;
	}

	void delay()
	{
		if (!ms_delaySeed)
			ms_delaySeed = static_cast<unsigned>(reinterpret_cast<uintptr_t>(&ms_delaySeed) >> 4) | 1;
		ms_delaySeed = ms_delaySeed * 1664525u + 1013904223u;
		if (ms_delaySeed >> 30)
			for (unsigned volatile i = (ms_delaySeed >> 12) & 4095; i; i = i - 1) {}
	}

	// false: the piece threw. An exception never leaves the pool.
	bool perform(HelperPool::Piece const piece, void * const context, int const index)
	{
		bool const nested = ms_inPiece;
		if (!nested)
			ms_index = index;
		bool whole = true;
		ms_inPiece = true;
		try
		{
			(*piece)(context, index);
		}
		catch (...)
		{
			whole = false;
		}
		ms_inPiece = nested;
		return whole;
	}

	uint32_t takePieces(StackMark const * const mark)
	{
		uint32_t mine = 0;
		uint64_t ticket = __atomic_load_n(&ms_ticket, __ATOMIC_ACQUIRE);
		for (;;)
		{
			uint64_t const next = ticket & cms_twenty;
			uint64_t const count = (ticket >> 20) & cms_twenty;
			if (next >= count)
				return mine;
			if (!__atomic_compare_exchange_n(&ms_ticket, &ticket, ticket + 1, false, __ATOMIC_ACQ_REL, __ATOMIC_ACQUIRE))
				continue;
			if (!perform(ms_piece, ms_context, static_cast<int>(next)))
				raise(F_threw, static_cast<int>(next));
			if (mark && !mark->whole())    // before the piece counts as done, so that the report names the right job
				raise(F_stack, static_cast<int>(next));
			++mine;
			// Either the join sees this piece, or this thread sees that the join sleeps: both sides are sequentially consistent.
			uint32_t const before = __atomic_fetch_add(&ms_done, 1u, __ATOMIC_SEQ_CST);
			if (before + 1 == count && __atomic_load_n(&ms_joinSleeps, __ATOMIC_SEQ_CST))
				wakeUp(&ms_done, 1);
			ticket = __atomic_load_n(&ms_ticket, __ATOMIC_ACQUIRE);
		}
	}

	void helperLoop(int const which)
	{
		uint32_t * const state = &ms_helper[which].state;
		ms_isHelper = true;
		StackMark const mark;
		for (;;)
		{
			uint32_t const seen = __atomic_load_n(&ms_sequence, __ATOMIC_ACQUIRE);
			if (__atomic_load_n(&ms_stop, __ATOMIC_ACQUIRE))
				return;
			__atomic_store_n(state, static_cast<uint32_t>(S_busy), __ATOMIC_SEQ_CST);
			uint32_t const mine = takePieces(&mark);
			__atomic_fetch_add(&ms_helper[which].pieces, mine, __ATOMIC_RELAXED);
			__atomic_store_n(state, static_cast<uint32_t>(S_idle), __ATOMIC_RELEASE);
			for (int i = 0; i < HELPER_POOL_SPINS && __atomic_load_n(&ms_sequence, __ATOMIC_ACQUIRE) == seen; ++i) {}
			while (__atomic_load_n(&ms_sequence, __ATOMIC_ACQUIRE) == seen)
				waitOn(&ms_sequence, seen, 1000.0);
		}
	}

	// A helper stops for good. It took at most one piece with it; that piece will never be counted. When no job is running, the
	// next one finds the state.
	void helperDied(int const which)
	{
		__atomic_store_n(&ms_helper[which].state, static_cast<uint32_t>(S_dead), __ATOMIC_SEQ_CST);
		raise(F_died, ms_inPiece ? ms_index : -1);
		__atomic_fetch_add(&ms_done, cms_died, __ATOMIC_SEQ_CST);
		wakeUp(&ms_done, 1);
	}

	// The engine's own begin and end are part of it: a helper that stops there must be noticed too.
	void helperLife(int const which)
	{
		if (ms_begin)
			(*ms_begin)();
		helperLoop(which);
		if (ms_end)
			(*ms_end)();
	}

#ifndef __EMSCRIPTEN__
	// A thread that ends itself; in the browser the JavaScript guard sees that and the traps.
	struct Ended
	{
		int const which;
		bool      expected;

		Ended(int const w) : which(w), expected(false) {}
		~Ended() { if (!expected) helperDied(which); }
	};
#endif
}

using namespace HelperPoolNamespace;

#ifdef __EMSCRIPTEN__

// A trap ends all C++ of the thread at once and only JavaScript can see it. So the helper's whole life runs inside one
// JavaScript try; a piece costs nothing extra. The trap goes on to the page's own report afterwards.
extern "C" EMSCRIPTEN_KEEPALIVE void swg_helper_loop(int which) { helperLife(which); }
extern "C" EMSCRIPTEN_KEEPALIVE void swg_helper_died(int which) { helperDied(which); }

EM_JS_DEPS(swg_helper, "$stackSave,$stackRestore");
EM_JS(void, swg_helper_guard, (int which), {
	var stack = stackSave();
	try { _swg_helper_loop(which); }
	catch (e) { stackRestore(stack); _swg_helper_died(which); throw e; }
});

#endif

namespace HelperPoolNamespace
{
	void *helperRoutine(void * const which)
	{
		int const number = static_cast<int>(reinterpret_cast<intptr_t>(which));
#ifdef __EMSCRIPTEN__
		swg_helper_guard(number);
#else
		Ended ended(number);
		helperLife(number);
		ended.expected = true;
#endif
		__atomic_store_n(&ms_helper[number].state, static_cast<uint32_t>(S_left), __ATOMIC_RELEASE);
		return 0;
	}

	// Nobody takes another piece of the running job.
	void closeJob()
	{
		uint64_t ticket = __atomic_load_n(&ms_ticket, __ATOMIC_ACQUIRE);
		while (!__atomic_compare_exchange_n(&ms_ticket, &ticket, ticket | cms_twenty, false, __ATOMIC_SEQ_CST, __ATOMIC_ACQUIRE)) {}
	}

	bool aHelperIsDead()
	{
		for (int i = 0; i < ms_helpers; ++i)
			if (__atomic_load_n(&ms_helper[i].state, __ATOMIC_SEQ_CST) == S_dead)
				return true;
		return false;
	}

	// After a fault: nobody may start another piece, and whoever is still inside one must leave it, because its context
	// lies in the caller's frame. false: somebody does not come back.
	bool settle()
	{
		closeJob();
		Patience patience(HELPER_POOL_LIMIT);
		for (int i = 0; i < ms_helpers; ++i)
			for (uint32_t state; (state = __atomic_load_n(&ms_helper[i].state, __ATOMIC_SEQ_CST)) == S_busy; )
			{
				waitOn(&ms_helper[i].state, state, 1.0);
				if (patience.over())
					return false;
			}
		return true;
	}

	// Whose pool is it? Nobody's, this thread's, or another's. Answered by one look at ms_owned.
	enum Owner { O_nobody, O_self, O_other };

	Owner owner()
	{
		if (!__atomic_load_n(&ms_owned, __ATOMIC_ACQUIRE))
			return O_nobody;
		return pthread_equal(pthread_self(), __atomic_load_n(&ms_owner, __ATOMIC_RELAXED)) ? O_self : O_other;
	}

	// Returns the first piece that threw, or -1. Touches nothing of the pool, so any thread may do it at any time.
	int loop(HelperPool::Piece const piece, void * const context, int const count)
	{
		int threw = -1;
		for (int i = 0; i < count; ++i)
			if (!perform(piece, context, i) && threw < 0)
				threw = i;
		return threw;
	}
}

// ======================================================================

namespace HelperPoolNamespace
{
	// Returns when every piece has ended, or when a helper has stopped.
	void share(HelperPool::Piece const piece, void * const context, int const count, char const * const name)
	{
		ms_piece = piece;
		ms_context = context;
		__atomic_store_n(&ms_done, 0u, __ATOMIC_RELAXED);
		uint64_t const job = (__atomic_load_n(&ms_ticket, __ATOMIC_RELAXED) >> 40) + 1;
		__atomic_store_n(&ms_ticket, (job << 40) | (static_cast<uint64_t>(count) << 20), __ATOMIC_RELEASE);
		__atomic_fetch_add(&ms_sequence, 1u, __ATOMIC_SEQ_CST);
		wakeUp(&ms_sequence, ms_helpers < count - 1 ? ms_helpers : count - 1);

		takePieces(0);
		if (__atomic_load_n(&ms_stop, __ATOMIC_ACQUIRE))    // one of these pieces ended the pool: nobody is left to wait for
			return;

		// Every piece has been taken. Wait for those the helpers are working on: look for a moment, then sleep.
		uint32_t const all = static_cast<uint32_t>(count);
		for (int i = 0; i < HELPER_POOL_SPINS; ++i)
			if (__atomic_load_n(&ms_done, __ATOMIC_ACQUIRE) == all)
				return;
		Patience patience(HELPER_POOL_LIMIT);
		__atomic_store_n(&ms_joinSleeps, 1u, __ATOMIC_SEQ_CST);
		for (;;)
		{
			uint32_t const done = __atomic_load_n(&ms_done, __ATOMIC_SEQ_CST);
			if (done == all || (__atomic_load_n(&ms_fault, __ATOMIC_SEQ_CST) & F_died))
				break;
			waitOn(&ms_done, done, 50.0);
			if (patience.over())
				report(name, "a helper does not come back", "", -1, true);
		}
		__atomic_store_n(&ms_joinSleeps, 0u, __ATOMIC_RELAXED);
	}
}

// ----------------------------------------------------------------------

int HelperPool::helpersFor(int const budget, int const wanted)
{
	int const most = budget < cms_storage ? budget : static_cast<int>(cms_storage);
	int const helpers = wanted < most ? wanted : most;
	return helpers < 0 ? 0 : helpers;
}

// ----------------------------------------------------------------------

void HelperPool::setFaultHandler(FaultHandler const handler)
{
	ms_handler = handler;
}

// ----------------------------------------------------------------------

void HelperPool::setForeignCallStops(bool const stops)
{
	__atomic_store_n(&ms_foreignStops, stops, __ATOMIC_RELAXED);
}

// ----------------------------------------------------------------------

void HelperPool::install(int const helpers, void (*begin)(), void (*end)())
{
	if (ms_helpers || ms_lost || ms_inPiece)
		return;
	ms_broken = false;
	ms_begin = begin;
	ms_end = end;
	ms_where = 0;
	__atomic_store_n(&ms_owner, pthread_self(), __ATOMIC_RELAXED);
	__atomic_store_n(&ms_owned, helpers > 0, __ATOMIC_RELEASE);
	__atomic_store_n(&ms_watch, helpers > 0, __ATOMIC_RELAXED);
	__atomic_store_n(&ms_fault, 0u, __ATOMIC_RELAXED);
	__atomic_store_n(&ms_stop, 0u, __ATOMIC_RELAXED);
	pthread_attr_t attributes;    // twice the engine's usual stack: the deepest piece is not known beforehand
	pthread_attr_init(&attributes);
	pthread_attr_setstacksize(&attributes, cms_stack);
	while (ms_helpers < helpers && ms_helpers < cms_storage)
	{
		Helper &helper = ms_helper[ms_helpers];
		__atomic_store_n(&helper.state, static_cast<uint32_t>(S_idle), __ATOMIC_RELAXED);
		if (pthread_create(&helper.thread, &attributes, helperRoutine, reinterpret_cast<void *>(static_cast<intptr_t>(ms_helpers))) != 0)
			break;
		++ms_helpers;
	}
	pthread_attr_destroy(&attributes);
}

// ----------------------------------------------------------------------

// false: a helper did not come back and may still run. Then nothing may be taken apart that a piece could use.
// It may be called inside a piece of the game thread (the game ends there, by an error for example): the job is closed, each
// helper ends the piece it is in, and no other piece begins. A helper or another thread cannot end the pool.

bool HelperPool::remove()
{
	if (ms_isHelper || owner() == O_other)
		return false;
	__atomic_store_n(&ms_stop, 1u, __ATOMIC_RELEASE);
	closeJob();
	__atomic_fetch_add(&ms_sequence, 1u, __ATOMIC_SEQ_CST);
	wakeUp(&ms_sequence, cms_storage);
	Patience patience(1000.0);    // the program ends: better leave a helper behind than wait for it
	while (ms_helpers)
	{
		Helper &helper = ms_helper[--ms_helpers];
		uint32_t state;
		while ((state = __atomic_load_n(&helper.state, __ATOMIC_ACQUIRE)) < S_dead && !patience.over())
			waitOn(&helper.state, state, 1.0);
		if (state == S_left)
			pthread_join(helper.thread, 0);
		else
			pthread_detach(helper.thread);
		if (state < S_dead)
			ms_lost = true;
	}
	__atomic_store_n(&ms_owned, false, __ATOMIC_RELEASE);
	__atomic_store_n(&ms_watch, false, __ATOMIC_RELAXED);
	return !ms_lost;
}

// ----------------------------------------------------------------------

int HelperPool::getNumberOfHelpers()
{
	return ms_broken || aHelperIsDead() ? 0 : ms_helpers;
}

// ----------------------------------------------------------------------

unsigned HelperPool::getPiecesByHelpers()
{
	unsigned all = 0;
	for (int i = 0; i < cms_storage; ++i)
		all += __atomic_load_n(&ms_helper[i].pieces, __ATOMIC_RELAXED);
	return all;
}

// ----------------------------------------------------------------------

unsigned HelperPool::getForeignCalls()
{
	return __atomic_load_n(&ms_foreign, __ATOMIC_RELAXED);
}

// ----------------------------------------------------------------------

bool HelperPool::run(Piece const piece, void * const context, int const count, char const * const name)
{
	if (ms_inPiece)
	{
		if (loop(piece, context, count) >= 0)
			throw 0;    // the section around it reports
		return true;
	}
	Owner const whose = owner();    // asked once: install() may be running on the game thread
	if (whose != O_self)    // the pool belongs to the game thread: everybody else does his pieces himself
	{
		if (whose == O_other)
		{
			__atomic_fetch_add(&ms_foreign, 1u, __ATOMIC_RELAXED);
			if (__atomic_load_n(&ms_foreignStops, __ATOMIC_RELAXED))
				report(name, "run() on another thread than the game's", "", -1, true);
		}
		int const threw = loop(piece, context, count);
		if (threw >= 0)
			report(name, "a piece threw an exception", "", threw, false);
		return threw < 0;
	}

	bool const shared = !ms_broken && ms_helpers && count > 1 && count <= cms_maximumPieces;
	__atomic_store_n(&ms_fault, 0u, __ATOMIC_SEQ_CST);
	__atomic_store_n(&ms_first, 0u, __ATOMIC_RELAXED);
	__atomic_store_n(&ms_where, static_cast<char const *>(0), __ATOMIC_RELAXED);
	// Looked at after the fault was cleared: a helper that stopped before shows here, one that stops later sets the fault again.
	if (!ms_broken && aHelperIsDead())
		raise(F_died, -1);
	else if (shared)
		share(piece, context, count, name);
	else
	{
		int const threw = loop(piece, context, count);
		if (threw >= 0)
			raise(F_threw, threw);
	}

	if (__atomic_load_n(&ms_stop, __ATOMIC_ACQUIRE))
	{
		report(name, "the pool was ended inside a piece", "", -1, ms_lost);
		return false;
	}
	uint32_t const fault = __atomic_load_n(&ms_fault, __ATOMIC_ACQUIRE);
	if (!fault)
		return true;
	uint32_t const first = __atomic_load_n(&ms_first, __ATOMIC_ACQUIRE);
	int const where = static_cast<int>(first & 0xffffff) - 1;
	if (fault & F_died)
	{
		bool const settled = settle();
		ms_broken = true;
		report(name, "a helper stopped", "", where, !settled);
	}
	else if (first >> 24 == F_stack)
		report(name, "a helper's stack is full", "", where, false);
	else if (first >> 24 == F_forbidden)
		report(name, "a piece reached a forbidden place: ", __atomic_load_n(&ms_where, __ATOMIC_ACQUIRE), where, false);
	else
		report(name, "a piece threw an exception", "", where, false);
	return false;
}

// ----------------------------------------------------------------------

namespace HelperPoolNamespace
{
	// What prove() runs instead of the piece: the same pieces in another order, and a note of who does them.
	struct Shuffled
	{
		HelperPool::Piece piece;
		void             *context;
		int const        *order;
	};

	void shuffledPiece(void * const context, int const index)
	{
		Shuffled const &s = *static_cast<Shuffled const *>(context);
		if (ms_isHelper)
			__atomic_fetch_add(&ms_onHelpers, 1u, __ATOMIC_RELAXED);
		if (ms_delays)
			delay();
		(*s.piece)(s.context, s.order[index]);
	}
}

bool HelperPool::Proof::proven() const
{
	return original && !differs && !forbiddenCalls && !frozenWrites && !nullWrites && !randomNumbers && silentSite < 0 && piecesOnHelpers && !fault;
}

// ----------------------------------------------------------------------

namespace HelperPoolNamespace
{
	// The blocks of a job, copied out and in as one piece of memory.
	struct Memory
	{
		HelperPool::Job const &job;
		size_t                 total;

		Memory(HelperPool::Job const &j) : job(j), total(0)
		{
			for (int b = 0; b < job.numberOfBlocks; ++b)
				total += job.blocks[b].bytes;
		}
		static uint64_t mix(uint64_t h, void const * const data, size_t const bytes)
		{
			unsigned char const *p = static_cast<unsigned char const *>(data);
			for (size_t i = 0; i < bytes; ++i)
				h = (h ^ p[i]) * 1099511628211ULL;
			return h;
		}
		uint64_t frozen() const
		{
			uint64_t h = 1469598103934665603ULL;
			for (int b = 0; b < job.numberOfFrozen; ++b)
				h = mix(h, job.frozen[b].data, job.frozen[b].bytes);
			return h;
		}
		// In the browser address 0 is ordinary memory: a write through a null pointer goes on silently. Nothing lives below 1024.
		static uint64_t nothing()
		{
#ifdef __EMSCRIPTEN__
			char const * volatile lowest = 0;
			return mix(0, lowest, 1024);
#else
			return 0;
#endif
		}
		char *copy() const { return static_cast<char *>(malloc(total + 1)); }
		void  save(char *to) const
		{
			for (int b = 0; b < job.numberOfBlocks; to += job.blocks[b++].bytes)
				memcpy(to, job.blocks[b].data, job.blocks[b].bytes);
		}
		void  restore(char const *from) const
		{
			for (int b = 0; b < job.numberOfBlocks; from += job.blocks[b++].bytes)
				memcpy(job.blocks[b].data, from, job.blocks[b].bytes);
		}
	};

	void compare(HelperPool::Proof &proof, Memory const &memory, char const *is, char const *wanted, HelperPool::Way const way, int const round)
	{
		if (proof.differs || memcmp(is, wanted, memory.total) == 0)
			return;
		size_t at = 0;
		while (is[at] == wanted[at])
			++at;
		proof.differs = way;
		proof.round = round;
		while (at >= memory.job.blocks[proof.block].bytes)
			at -= memory.job.blocks[proof.block++].bytes;
		proof.offset = at;
	}

	void takeSites(unsigned * const to)
	{
		for (int s = 0; s < HelperPool::cms_sites; ++s)
			to[s] += __atomic_exchange_n(&ms_wrote[s], 0u, __ATOMIC_RELAXED);
	}
}

// ----------------------------------------------------------------------
// Every run starts from the cold state. Every second call, and every second round, does it shared before it is done alone:
// a cache that nobody listed is cold only once, and it must not always be the lone run that fills it.

HelperPool::Proof HelperPool::prove(Job const &job, int const rounds)
{
	Proof result;
	memset(&result, 0, sizeof(result));
	result.silentSite = -1;
	result.original = job.original != 0;

	Memory const memory(job);
	char * const cold = memory.copy();
	char * const alone = memory.copy();
	char * const now = memory.copy();
	memory.save(cold);
	int * const order = static_cast<int *>(malloc(sizeof(int) * (job.count + 1)));
	for (int i = 0; i < job.count; ++i)
		order[i] = i;
	Shuffled shuffled = { job.piece, job.context, order };
	unsigned seed = ++ms_round * 2654435761u | 1;
	bool const sharedFirst = (ms_round & 1) != 0;
	unsigned unused[cms_sites] = { 0 };

	uint64_t const frozen = memory.frozen();
	uint64_t const nothing = Memory::nothing();
	bool const watched = ms_watch;
	__atomic_store_n(&ms_watch, true, __ATOMIC_RELAXED);
	unsigned const drawn = job.randomNumbers ? (*job.randomNumbers)() : 0;
	__atomic_store_n(&ms_violations, 0, __ATOMIC_RELAXED);
	__atomic_store_n(&ms_onHelpers, 0u, __ATOMIC_RELAXED);
	__atomic_store_n(&ms_proving, true, __ATOMIC_RELAXED);
	takeSites(unused);

	unsigned sharedRounds = 0;
	if (sharedFirst)
	{
		result.fault = !run(shuffledPiece, &shuffled, job.count, "prove");
		memory.save(now);
		takeSites(result.shared);
		++sharedRounds;
		memory.restore(cold);
	}
	result.fault = loop(job.piece, job.context, job.count) >= 0 || result.fault;
	memory.save(alone);
	takeSites(result.alone);
	if (sharedFirst)
		compare(result, memory, now, alone, W_shared, 0);
	if (job.original)
	{
		memory.restore(cold);
		(*job.original)(job.context);
		memory.save(now);
		compare(result, memory, now, alone, W_original, 0);
		takeSites(unused);
	}

	for (int round = 1; round <= rounds && !result.differs && !result.fault; ++round)
	{
		// Every mixture of: natural or shuffled order, with or without delays. Neighbours that run at the same moment find a
		// shared cache best in the natural order without delays, everything else is found by the others.
		ms_delays = (round & 2) != 0;
		for (int i = 0; i < job.count; ++i)
			order[i] = i;
		if (round & 4)
			for (int i = job.count - 1; i > 0; --i)
			{
				seed = seed * 1664525u + 1013904223u;
				int const k = static_cast<int>((seed >> 8) % static_cast<unsigned>(i + 1));
				int const t = order[i];
				order[i] = order[k];
				order[k] = t;
			}
		for (int half = 0; half < 2; ++half)
		{
			bool const shared = ((round + half) & 1) != 0;
			memory.restore(cold);
			result.fault = !(shared ? run(shuffledPiece, &shuffled, job.count, "prove") : loop(job.piece, job.context, job.count) < 0) || result.fault;
			memory.save(now);
			compare(result, memory, now, alone, shared ? W_shared : W_alone, round);
			takeSites(shared ? result.shared : unused);
			sharedRounds += shared;
		}
	}
	__atomic_store_n(&ms_proving, false, __ATOMIC_RELAXED);
	__atomic_store_n(&ms_watch, watched, __ATOMIC_RELAXED);
	result.frozenWrites = memory.frozen() != frozen;
	result.nullWrites = Memory::nothing() != nothing;
	result.answer = Memory::mix(1469598103934665603ULL, alone, memory.total);

	for (int s = 0; s < job.sites && s < cms_sites && result.silentSite < 0; ++s)
		if (!result.alone[s] || result.shared[s] != result.alone[s] * sharedRounds)
			result.silentSite = s;
	result.forbiddenCalls = __atomic_load_n(&ms_violations, __ATOMIC_RELAXED);
	result.randomNumbers = job.randomNumbers ? (*job.randomNumbers)() - drawn : 0;
	result.piecesOnHelpers = __atomic_load_n(&ms_onHelpers, __ATOMIC_RELAXED);

	memory.restore(alone);
	free(cold);
	free(alone);
	free(now);
	free(order);
	return result;
}

// ----------------------------------------------------------------------

void HelperPool::count(int const site)
{
	if (site >= 0 && site < cms_sites)
		__atomic_fetch_add(&ms_wrote[site], 1u, __ATOMIC_RELAXED);
	if (ms_isHelper || ms_delays)
		delay();    // widens the gap between this write and the next one
}

// ----------------------------------------------------------------------

void HelperPool::Series::add(Proof const &proof)
{
	if (!proof.proven())
		++failed;
	for (int i = 0; i < different; ++i)
		if (answers[i] == proof.answer)
			return;
	if (different < cms_sites)
		answers[different++] = proof.answer;
}

// ----------------------------------------------------------------------

bool HelperPool::inPiece()
{
	return ms_inPiece;
}

// ----------------------------------------------------------------------

void HelperPool::reached(char const * const where)
{
	// A job done alone on another thread may do what it likes, also while the pool is starting or ending. prove() counts without a pool too.
	bool const proving = __atomic_load_n(&ms_proving, __ATOMIC_RELAXED);
	if (!ms_inPiece || (!ms_isHelper && owner() != O_self && !(proving && owner() == O_nobody)))
		return;
	if (proving)
		__atomic_fetch_add(&ms_violations, 1, __ATOMIC_RELAXED);
	else
		raise(F_forbidden, ms_index, where);
}
