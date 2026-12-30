// ======================================================================
// AppearanceRegister.h
//
// All appearances that exist, whoever owns them: buildings, rooms, doors,
// plants and props.
// Off unless enabled, and then it costs nothing.
//
// Game thread only, and a lock would not change that: who walks through the list looks into the appearances, and one
// that another thread is making or deleting is not whole. So what other threads make is not entered (Appearance::unlisted).
// A call from another thread changes nothing and is told in the console; a test build stops.
// ======================================================================

#ifndef INCLUDED_AppearanceRegister_H
#define INCLUDED_AppearanceRegister_H

class Appearance;

class AppearanceRegister
{
public:

	static void         enable ();

	static bool         add (Appearance * appearance); // false: not entered
	static void         remove (Appearance * appearance);

	// The order changes when an appearance goes away.
	static int          getCount ();
	static Appearance * get (int index);

	// The number differs for each appearance, also for one that reuses the memory of another.
	// 0: this appearance is not in the register (any more).
	static unsigned int getNumber (Appearance const * appearance);
};

#endif
