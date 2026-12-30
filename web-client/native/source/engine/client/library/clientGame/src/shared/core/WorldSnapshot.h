//===================================================================
//
// WorldSnapshot.h
// asommers
//
// copyright 2001, sony online entertainment
//
//===================================================================

#ifndef INCLUDED_WorldSnapshot_H
#define INCLUDED_WorldSnapshot_H

//===================================================================

#include <string>

class CellProperty;
class CrcString;
class NetworkId;
class Transform;
class Vector;
class Object;

//===================================================================

class WorldSnapshot
{
public:

	static void install ();


	static Object* addObject(
		int64 networkIdInt,
		int64 containerIdInt,
		CrcString const &sharedTemplate,
		Transform const &transform_p,
		float radius,
		uint32 portalLayoutCrc,
		int cellCount,
		std::string const &requiredEvent = "");


	static void load               (char const *sceneName);
	static void setExcludeArea     (char const *areaName);
	static void update             (CellProperty const * cellProperty, Vector const & position_w);
	static bool isClientCached     (int64 networkIdInt);
	static void moveObject         (int64 networkIdInt, Transform const &transform_p);
	static void removeObject       ( int64 networkIdInt);
	static void loadIfClientCached (NetworkId const &networkId);

	// While the server is asked for the character: load () for this planet, at most the time given per call. load () then goes on
	// from there. Nothing is put into the world. forgetPrepared drops it, unless load () has taken it over.
	static void prepare            (char const *sceneName, double milliseconds);
	static void forgetPrepared     (bool leavesWorld);
	static void preloadSomeAssets  (float seconds = -1.f); // -1: as long as the settings say
	static int  getLoadingPercent  ();
	static bool donePreloading     ();
	static char const *getNextPreload (int &left); // for the loading screen's report
	static void printPreloadMarks  ();
	static float getDetailLevelBias();
	static void setDetailLevelBias (float detailLevelBias);
	static void detailLevelChanged ();
	static NetworkId findClosestCellIdFromWorldPosition(Vector const & position_w);
	static void removeEventObjects (std::string const & eventName);
	static void addEventObjects    (std::string const & eventName);

private:

	static void remove ();
	static void unload ();
	static bool loadSome (char const *sceneName, double until);

private:

	WorldSnapshot ();
	~WorldSnapshot ();
};


//===================================================================

#endif

