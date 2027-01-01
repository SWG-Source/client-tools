// HelperPool.h
// A few helper threads that take pieces of one job together with the game thread. The game thread stays inside run() until
// every piece is done, so nothing runs beside the game's own code. For pure arithmetic only: a piece must not touch the
// random numbers, the engine's allocator, reference counts, events, logs, clocks, or anything another piece writes.
//
// run() never returns before every piece it started has ended, and it always comes back, in every build. Faults go to the fault
// handler, once per job and with its name; the game writes the crash report there and ends: a piece that throws, a piece that
// reaches a forbidden place, a helper that stops (trap, dead worker), a helper that does not come back.

#ifndef INCLUDED_HelperPool_H
#define INCLUDED_HelperPool_H

#include <stddef.h>
#include <stdint.h>

class HelperPool
{
public:

	typedef void (*Piece)(void *context, int index);
	typedef unsigned (*Counter)();
	typedef void (*FaultHandler)(char const *what);

	enum { cms_storage = 12, cms_maximumPieces = (1 << 20) - 1, cms_sites = 16, cms_stack = 2 << 20 };

	// The budget comes from sharedFoundation/ThreadBudget.h, the one table for all kinds of threads.
	// Not "allowed", as it was once called: a call written for that one, with the number of processors, must not compile.
	static int  helpersFor(int budget, int wanted);

	static void setFaultHandler(FaultHandler handler);
	static void setForeignCallStops(bool stops);                                // for test runs: run() on another thread than the game's ends the program
	static void install(int helpers, void (*begin)() = 0, void (*end)() = 0);    // begin, end: called by each helper for the engine's own thread data
	static bool remove();                                                        // waits for the helpers, at most a second. False: one is still running, take nothing apart; no new helpers after that
	static int  getNumberOfHelpers();                                            // 0 also when a helper stopped and the pool is off
	static unsigned getPiecesByHelpers();                                        // done by helpers since the start, for the display: 0 means nothing is shared
	static unsigned getForeignCalls();                                           // run() called by another thread than the one that installed. A release needs 0

	// Does pieces 0 to count - 1 and returns when all are done. Inside a piece, without helpers, with more
	// than cms_maximumPieces, or on any other thread: a loop. A trap in a piece the game thread does itself ends the game as anywhere else.
	// false: a fault, already reported; do not use the output.
	static bool run(Piece piece, void *context, int count, char const *name);

	// Everything the job writes, and every input that holds a lazy cache. Put back before each run, compared after it.
	struct Block
	{
		void        *data;
		size_t       bytes;
	};

	struct Job
	{
		Piece        piece;
		void        *context;
		int          count;
		Block const *blocks;
		int          numberOfBlocks;
		int          sites;                  // the piece reports its writes with wrote(0) to wrote(sites - 1)
		void       (*original)(void *);      // the untouched old code, doing the whole job on the same memory; without it nothing is proven
		Counter      randomNumbers;
		Block const *frozen;                 // what the pieces read and nobody may write until the join
		int          numberOfFrozen;
	};

	enum Way { W_none, W_original, W_alone, W_shared };

	struct Proof
	{
		Way         differs;                 // the first way whose result was not that of the new code alone
		int         round, block;            // when, in which block and at which byte of it
		size_t      offset;
		bool        original;
		int         forbiddenCalls;
		bool        frozenWrites;
		bool        nullWrites;              // browser only: somebody wrote below address 1024
		unsigned    randomNumbers;
		int         silentSite;              // a write that did not run in every shared round as often as alone; -1 = none
		unsigned    alone[cms_sites];        // how often each write ran: once alone, and in all shared rounds together
		unsigned    shared[cms_sites];
		unsigned    piecesOnHelpers;         // 0 = nothing was shared, so nothing is proven
		bool        fault;
		uint64_t    answer;

		bool        proven() const;
	};

	// One input proves little. A series counts only when every proof held and at least three different answers came out.
	struct Series
	{
		int         failed, different;
		uint64_t    answers[cms_sites];

		Series() : failed(0), different(0) {}
		void        add(Proof const &proof);
		bool        proven() const { return !failed && different > 2; }
	};

	// Three ways: the old code, the new code alone, the new code shared, each from the same cold state; the shared one in
	// changing order of the pieces and with random delays.
	static Proof prove(Job const &job, int rounds);

	static void wrote(int site);        // called right after a write that prove() must have seen; costs one test otherwise

	static bool inPiece();
	static void forbidden(char const *where)    // stands in every shared place that a piece must not reach; one test while no helpers exist
	{
		if (__atomic_load_n(&ms_watch, __ATOMIC_RELAXED))    // other threads look while the game thread installs
			reached(where);
	}

private:

	static bool ms_proving;
	static bool ms_watch;
	static void count(int site);
	static void reached(char const *where);
};

// ----------------------------------------------------------------------

inline void HelperPool::wrote(int const site)
{
	if (__atomic_load_n(&ms_proving, __ATOMIC_RELAXED))
		count(site);
}

#endif
