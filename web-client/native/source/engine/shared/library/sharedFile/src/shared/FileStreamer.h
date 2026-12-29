// ======================================================================
//
// FileStreamer.h
// Portions copyright 1998 Bootprint Entertainment
// Portions copyright 2002 Sony Online Entertainment
// All Rights Reserveed
//
// ======================================================================

#ifndef INCLUDED_FileStreamer_H
#define INCLUDED_FileStreamer_H

// ======================================================================

class FileStreamerThread;
class MemoryBlockManager;
class OsFile;

#include "fileInterface/AbstractFile.h"

// ======================================================================
/**
 * Low-level disk access routines.
 *
 * This class spawns a thread to take care of all disk access.
 *
 * This class basically wraps the FileStreamerThread class, which no other
 * class should access.
 *
 * Game programmers likely want to use the TreeFile class to access disk
 * files instead of this class.
 */

class FileStreamer 
{
	friend class FileStreamerThread;

public:

	class File;

public:

	static void install(bool useThread);
	static void remove();

	static bool    exists(const char *fileName);
	static int     getFileSize(const char *fileName);
	static File   *open(const char *fileName, bool randomAccess=false);

#ifdef __EMSCRIPTEN__
	// Files can come over a slow connection. While the thread that set this waits for one, or works off finished loads,
	// the function is called after 250 ms without a regular call and then about every 50 ms, never inside itself. It must not read files: a thread has one read gate.
	static void    setWaitService(void (*waitService)());
	static void    serviceWait();
	static void    waitServiced(); // the regular call was just made: start the 250 ms again

	// [SharedFile] readLog, or from the page: every read of an archive with the time its thread waited for it. Places in
	// archives only; test/names.py finds the file names. Loose files (settings, profiles) are never in it.
	struct LoggedRead
	{
		double at;           // milliseconds, the page's clock
		float  waited;
		int    archive;      // swg_archive_name
		int    offset;
		int    bytes;
		int    gameThread;
		int    unused;
	};
#endif

private:

	static bool  ms_installed;
	static bool  ms_useThread;
};

// ======================================================================

class FileStreamer::File
{
	friend class FileStreamerThread;

public:

	static void  install(bool useThread);
	static void *operator new(size_t size);
	static void  operator delete(void *memory);

public:

	File(OsFile *osFile);
	~File();

	bool isOpen() const;
	int  length() const;
	int  read(int offset, void *destinationBuffer, int numberOfBytes, AbstractFile::PriorityType priority);
#ifdef __EMSCRIPTEN__
	bool prefetch(int offset, int numberOfBytes) const; // any thread, returns at once; see OsFile::prefetch
	int  getArchive() const;                            // see OsFile::getArchive
#endif
	void close();

private:

	static void remove();

private:

	File();
	File(const File &);
	File &operator =(const File &);

private:

	static MemoryBlockManager *ms_memoryBlockManager;

private:

	static bool ms_useThread;

private:

#ifdef __EMSCRIPTEN__
	int  readQueued(int offset, void *destinationBuffer, int numberOfBytes, AbstractFile::PriorityType priority);
#endif

private:

	OsFile *m_osFile;
	int     m_offset;
};

// ======================================================================

#endif
