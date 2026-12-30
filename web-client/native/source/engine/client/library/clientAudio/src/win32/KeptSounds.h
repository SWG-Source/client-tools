// ============================================================================
//
// KeptSounds.h
//
// Browser client: the sounds the player makes himself (steps, blows, voice, the weapon in his hand, what hits him) are
// short and belong to a moment; one that waits for the network is not heard. They are read before they are needed and stay
// in memory as stored files. The thread of LongSounds reads them, one file at a time, when no sound waits for it.
//
// ============================================================================

#ifndef INCLUDED_KeptSounds_H
#define INCLUDED_KeptSounds_H

#ifdef SWG_MINIAUDIO

class KeptSounds
{
public:

	static void install(int megabytes);     // 0 = off
	static void remove();                   // after the threads of LongSounds and ShortSounds have ended

	// Game thread. A file that names sounds, directly or through others: .cdf, .cef or .snd. True: there is something to read.
	static bool add(char const *fileName, bool first);

	// The thread. Reads one file; false: nothing is left to read.
	static bool readNext();

	// Any thread. A copy (new[]) of a kept file.
	static bool get(char const *fileName, unsigned char *&data, int &bytes);
};

#endif
#endif // INCLUDED_KeptSounds_H
