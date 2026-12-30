// ======================================================================
//
// FetchAhead.h  (browser build only)
//
// The files that brought a character into the world the last time are fetched while the player is still at the character
// list. Only their stored bytes, only into the archive block cache, whose size stays as it is: nothing is opened, unpacked
// or created, and a read that finds nothing there works as before. So a wrong guess costs reading and nothing else, and a
// fetch that failed is made good by the read itself.
//
// Game thread only, except note().
//
// ======================================================================

#ifndef INCLUDED_FetchAhead_H
#define INCLUDED_FetchAhead_H

class FetchAhead
{
public:

	// [SharedFile] fetchAhead: off = nothing is written down and nothing fetched. fetchAheadMB: at most this much.
	static void install();

	// The list of another character ends the one that is being fetched. Without such a list nothing is fetched.
	static void fetch(char const *listName);
	static void cancel();
	// From the start of the client to the first list of a character: the same with a list of its own.
	static void updateStart();
	static void endStart();
	static bool isStarting() { return ms_starting; }
	// Call each frame until the world begins.
	static void update();

	// From entering to the end of the load screen the files are written down.
	static void beginRecording(char const *listName);
	static void endRecording();

	static bool isRecording() { return ms_recording; }
	// TreeFile: opened from an archive. Any thread.
	static void note(char const *fileName, int storedBytes);

private:

	static bool volatile ms_recording;
	static bool volatile ms_starting;
};

#endif
