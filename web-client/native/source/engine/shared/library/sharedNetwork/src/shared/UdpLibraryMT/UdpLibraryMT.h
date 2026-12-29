// ======================================================================
//
// UdpLibraryMT.h
//
// Copyright 2003 Sony Online Entertainment
//
// ======================================================================

#ifndef _UdpLibraryMT_H_
#define _UdpLibraryMT_H_

// ======================================================================

#include "UdpLibrary.h"

#include "UdpConnectionMT.h"
#include "UdpManagerMT.h"
#include "UdpMiscMT.h"

// ======================================================================

class EventBase;
class RecursiveMutex;

// ======================================================================

class UdpLibraryMT
{
public:
	static void install();
	static void remove();

	static RecursiveMutex &getMutex();
	static bool getUseNetworkThread();
#if defined(__EMSCRIPTEN__)
	// R2-NET-10 (browser build): while NetworkHandler::pumpTransport runs, connect-complete and terminated
	// callbacks go through the incoming event queue, exactly as with the network thread, and reach the game in
	// the next dispatch. Received data is not affected (it already waits in NetworkHandler's input queue).
	static bool getDeferCallbacks();
	static void setDeferCallbacks(bool defer);
#endif
	static void registerUdpManager(UdpManager *udpManager);
	static void unregisterUdpManager(UdpManager *udpManager);
	static void pushOutgoingEvent(EventBase *event);
	static void pushIncomingEvent(EventBase *event);

	static void mainThreadUpdate();
	static void networkThreadUpdate();

private:
	UdpLibraryMT();
	UdpLibraryMT(UdpLibraryMT const &);
	UdpLibraryMT& operator=(UdpLibraryMT const &);

	static bool ms_useNetworkThread;
#if defined(__EMSCRIPTEN__)
	static bool ms_deferCallbacks;
#endif
};

// ----------------------------------------------------------------------

inline bool UdpLibraryMT::getUseNetworkThread()
{
	return ms_useNetworkThread;
}

#if defined(__EMSCRIPTEN__)
inline bool UdpLibraryMT::getDeferCallbacks()
{
	return ms_deferCallbacks;
}

inline void UdpLibraryMT::setDeferCallbacks(bool defer)
{
	ms_deferCallbacks = defer;
}
#endif

// ======================================================================

#endif // _UdpLibraryMT_H_

