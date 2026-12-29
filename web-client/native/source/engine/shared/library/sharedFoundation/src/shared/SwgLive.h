// ======================================================================
// SwgLive.h  (browser client, for measuring only)
//
// Lets a test change the value of a config switch while the game runs. Nothing changes unless the page sets bit 2 of
// the recorder's 'request' word (SwgPerfParts.h); when that bit goes away every value goes back to what it was.
//
//   static bool const &on = SwgLive::keep("starsKeepVertices", ConfigFile::getKeyBool(...));   // a value kept at its use
//   s_joinSheets = ConfigFile::getKeyBool(...);  SwgLive::at("joinSheets", s_joinSheets);      // a value kept in a variable
//
// Only for switches where a change between two frames is safe; the list with reasons is tool/live.tsv of lane MEASURING.
// ======================================================================
#ifndef INCLUDED_SwgLive_H
#define INCLUDED_SwgLive_H

#if defined(PLATFORM_WASM)
// SwgPerfParts.cpp. type: 0 bool, 1 int, 2 float, 3 bool kept the other way round. at 0: gives room of its own that holds value.
extern "C" void *swg_live_add(char const *name, void *at, int type, double value);
#endif

namespace SwgLive
{
	inline int type(bool)  { return 0; }
	inline int type(int)   { return 1; }
	inline int type(float) { return 2; }

	template <class T> inline T const &keep(char const *name, T value)
	{
#if defined(PLATFORM_WASM)
		return *static_cast<T const *>(swg_live_add(name, 0, type(value), value));
#else
		(void)name;
		return *new T(value);
#endif
	}
	template <class T> inline void at(char const *name, T &value, bool otherWayRound = false)
	{
#if defined(PLATFORM_WASM)
		swg_live_add(name, &value, otherWayRound ? 3 : type(value), 0);
#else
		(void)name; (void)value; (void)otherWayRound;
#endif
	}
}

#endif
