// ======================================================================
//
// ThreadBudget.h  (browser build only)
//
// How many threads each kind of background work may have, so that all kinds together fit the player's processor. The game,
// the browser's graphics process, sound and network need theirs beside these. A configured number replaces the table.
//
// ======================================================================

#ifndef INCLUDED_ThreadBudget_H
#define INCLUDED_ThreadBudget_H

#include <unistd.h>

class ThreadBudget
{
public:

	enum Kind
	{
		K_unpack,    // helpers of the file loader, which unpacks too
		K_ground,    // workers that build the ground
		K_helpers    // at most: helpers of the game thread (sharedThread/HelperPool.h). 0 at 8 processors, where the others already have 5
	};

	static int getProcessors() { long const n = sysconf(_SC_NPROCESSORS_ONLN); return n > 0 ? static_cast<int>(n) : 1; }

	static int getThreads(Kind const kind) { return getThreads(kind, getProcessors()); }
	static int getThreads(Kind const kind, int const processors)
	{
		if (kind == K_helpers)
		{
			int const left = processors - 3 - getThreads(K_unpack, processors) - getThreads(K_ground, processors);    // 3: game, page, graphics process
			int const quarter = processors / 4 - 1;
			int const most = left < quarter ? left : quarter;
			return most > 0 ? most : 0;
		}
		if (kind == K_unpack)
			return processors >= 8 ? 2 : processors >= 4 ? 1 : 0;
		return processors >= 8 ? 3 : processors >= 6 ? 2 : 1;
	}
};

#endif
