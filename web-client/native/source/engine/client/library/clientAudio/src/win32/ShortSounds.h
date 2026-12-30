// ============================================================================
//
// ShortSounds.h
//
// Browser client: a short sound that is not in memory is read beside the game, and the picture does not stop for it.
// The original starts it at once because its disk is fast; here the sound may start a little late. Sound2d decides what
// happens to a sound whose file is late, Audio puts the file into the sample cache.
//
// ============================================================================

#ifndef INCLUDED_ShortSounds_H
#define INCLUDED_ShortSounds_H

#ifdef SWG_MINIAUDIO

#include <string>

class ShortSounds
{
public:

	enum Count
	{
		C_asked,          // files read beside the game
		C_late,           // one-off sounds that started late
		C_dropped,        // one-off sounds that came too late
		C_joined,         // loops that joined in
		C_interface,      // interface sounds the picture did stop for (never with soundsWaitForFiles)
		C_longest,        // milliseconds a sound that was played was late

		C_count
	};

	static void install(bool enabled, bool anyFile);        // anyFile: also one that is not in an archive
	static void remove();

	// True: it is being read or will be. False: read it now; it takes no request, or this is off.
	static bool request(char const *path);
	static bool isPending(char const *path, bool first);    // first: before the others that wait

	// One file that has come, or false. data is new[] and now the caller's, NULL if there is no such file.
	static bool take(std::string &path, unsigned char *&data, int &bytes);

	static void count(Count what, int value = 1);
};

#endif
#endif // INCLUDED_ShortSounds_H
