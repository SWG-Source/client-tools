// ======================================================================
//
// DetailChoice.h
//
// What to show while the finest detail level is still being read, with high detail forced.
//
// ======================================================================

#ifndef INCLUDED_DetailChoice_H
#define INCLUDED_DetailChoice_H

namespace DetailChoice
{
	// The finest level that is there, but never one rougher than what is on screen. isLoaded(level) must not start a load.
	template <class IsLoaded>
	int bestLoaded(int const numberOfLevels, int const current, IsLoaded const &isLoaded)
	{
		for (int level = numberOfLevels - 1; level > current; --level)
			if (isLoaded(level))
				return level;
		return current;
	}

	// Ask for the level that fits the distance only when the finest one takes long and nothing but the roughest is there.
	inline bool wantsFittingLevel(int const shown, int const fitting, int const numberOfLevels, unsigned long const missingMs, unsigned long const patienceMs)
	{
		return shown == 0 && fitting > 0 && fitting < numberOfLevels - 1 && missingMs >= patienceMs;
	}
}

#endif
