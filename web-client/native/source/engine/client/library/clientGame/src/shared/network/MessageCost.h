// ======================================================================
//
// MessageCost.h
//
// Browser build, for measuring: how long the game takes over each kind of server message.
// [ClientGame] messageCost, off. Keeps kinds, sizes and times only, never the contents of a message.
//
// ======================================================================

#ifndef INCLUDED_MessageCost_H
#define INCLUDED_MessageCost_H

#ifdef __EMSCRIPTEN__

// ======================================================================

class MessageCost
{
public:

	static void   install   ();
	static bool   isEnabled () { return ms_enabled; }

	// game thread, around the handling of one message; may be nested
	static double begin     ();
	static void   end       (double begun, unsigned int kind, char const *name, int size);

	// around one turn of NetworkHandler::dispatch
	static void   endTurn   (double begun, int waitingBefore, int waitingAfter);

private:

	static bool   ms_enabled;
};

// ======================================================================

#endif
#endif
