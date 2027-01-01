// ======================================================================
//
// SmallFiles.h
//
// Browser client: the small files that only name other files (object templates, shaders, detail levels, effects, sound
// lists, tables) stay in memory, as stored in the archives. Natively the disk answers such a read at once. Here each is
// a request of its own, and a model takes several of them one after the other while the picture stands still.
//
// ======================================================================

#ifndef INCLUDED_SmallFiles_H
#define INCLUDED_SmallFiles_H

// ======================================================================

class SmallFiles
{
public:

	static void install();
	static void startEarly();   // the archives are open: the small files and floors come beside the start, not only after it
	static void start();   // the loading picture is about to go. Only the first call counts
	static void stop();    // before the archives are closed

	// Any thread: a character with this animation table (.lat) has come near. Its animations are fetched beside the
	// game and stay. That changes when a file is read, never what is played or when.
	static void addAnimationTable(char const *fileName);

	// Any thread, for every file that is opened from an archive. Some name others that a later object of the same kind
	// needs on the game thread: a face its wrinkles and tattoos, armor its patterns. A small list of kinds is followed.
	// Those files are fetched beside the game and stay, as with animations.
	static void opened(char const *fileName);

	// Any thread. False for a file that is not in an archive.
	static bool isInArchive(char const *fileName);
	static bool isInMemory(char const *fileName);                            // reading it takes no request
	static bool readFile(char const *fileName, byte *&data, int &length);    // past the queue; data is new[]

private:

	SmallFiles();
	SmallFiles(SmallFiles const &);
	SmallFiles &operator =(SmallFiles const &);
};

// ======================================================================

#endif
