// ============================================================================
//
// LongSounds.h
//
// Reads long 2d sounds (above ClientAudio/maxCached2dSampleSize) on a thread of its own, ahead of their start.
//
// ============================================================================

#ifndef INCLUDED_LongSounds_H
#define INCLUDED_LongSounds_H

#ifdef SWG_MINIAUDIO

#include "GameAudio.h"

//-----------------------------------------------------------------------------
// Game thread only. With request() and take() alone a sound whose file is not ready in time is read by the caller, so
// nothing starts late or in another order because of this. A sound that asks with ask() waits instead.
class LongSounds
{
public:

	static void    install(bool enabled);
	static void    remove();

	enum State
	{
		S_ready,     // take() has it
		S_pending,
		S_failed     // could not be read. It is tried again after some seconds
	};

	static void    request(char const *path, int bytes);

	// Called every frame by a sound that is due. Its file goes before those that were only asked for early, and it
	// stays as long as it is asked for.
	static State   ask(char const *path, int bytes);
	static State   look(char const *path);      // the same without asking
	static bool    isPending(char const *path);
	static void    wake();                      // KeptSounds has something to read

	// The prepared stream, now owned by the caller, or NULL: not asked for, not ready or not a sound.
	// keep: a copy, and the file stays for the next one.
	static HSTREAM take(char const *path, bool keep = false);

	// A loop lost its voice and may get one again: a copy of its file waits here like one that was asked for early.
	static void    giveBack(char const *path, int bytes, HSTREAM stream);
	static bool    has(char const *path);       // read, being read or in the queue

	// Drops what nobody took.
	static void    alter(float deltaTime);

private:

	static State   wants(char const *path, int bytes, bool due);
	static void    start();
};

#endif
#endif // INCLUDED_LongSounds_H
