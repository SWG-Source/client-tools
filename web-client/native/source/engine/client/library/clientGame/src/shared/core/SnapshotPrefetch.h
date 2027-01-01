// SnapshotPrefetch.h
// Browser build: reads the files of placed objects (houses, lamps, walls) a little before the player comes into their
// range, on a thread of its own, so that making them does not wait for the disk or the network. It only warms the file
// cache: which objects are made, when and in which order stays as it is.

#ifndef INCLUDED_SnapshotPrefetch_H
#define INCLUDED_SnapshotPrefetch_H

#include <string>
#include <vector>

class SnapshotPrefetch
{
public:

	typedef std::vector<std::string> Names;

	static void  install();     // reads [ClientGame] snapshotPrefetchMeters (default 0: off, no thread; 64 is meant)
	static void  remove();
	static float getMargin();   // metres beyond an object's own range; 0: off
	static bool  isByDirection();   // what lies in the direction of travel first

	// The object templates that are near now, nearest first. Replaces the previous list, so what the player has turned
	// away from is dropped. Empties names. Never waits.
	static void  setWanted(Names &names);
	static void  forget();      // another scene
};

#endif
