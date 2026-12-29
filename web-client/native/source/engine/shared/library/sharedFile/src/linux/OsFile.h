// ======================================================================
//
// OsFile.h
// Copyright 2002, Sony Online Entertainment Inc.
// All Rights Reserved.
//
// ======================================================================

#ifndef INCLUDED_OsFile_H
#define INCLUDED_OsFile_H

// ======================================================================

class OsFile
{
public:

	static void install();

	static bool    exists(const char *fileName);
	static int     getFileSize(const char *fileName);
	static OsFile *open(const char *fileName, bool randomAccess=false);

public:

	~OsFile();

	int  length() const;
	int  tell() const;
	void seek(int newFilePosition);
	int  read(void *destinationBuffer, int numberOfBytes);
	void willRead(int numberOfBytes);   // the caller reads this much from here on, in pieces: fetch it ahead
	bool prefetch(int offset, int numberOfBytes) const;   // somebody reads this soon; false: not taken, nothing is lost
	int  getArchive() const;                                // its row in the catalog, -1: a loose file

	// [SharedFile] readPastQueue: a read of an archive by any thread, beside the ones that run now. It neither uses nor
	// moves the file pointer and returns what seek() and read() would. -1: not an archive, use those.
	static void setReadPastQueue(bool readPastQueue);
	int  readAt(int offset, void *destinationBuffer, int numberOfBytes, void (*service)() = 0) const;
	// -1: not fetched, use the queue. Only the helpers ask for bytes; the calling thread waits, and calls service every 50 ms.
	static void startReader();                            // [SharedFile] archiveReader: one thread asks for all archive bytes
	static void setPlaying();                             // the loading picture is about to go

	// Pieces of archives that stay in memory for good (SmallFiles.cpp). A list is sorted by archive and offset and is
	// not changed or freed after it was handed over. Its pieces are missing until keepPieces has fetched them, some
	// neighbours with one request. One thread does all of this.
	struct Piece
	{
		int            archive;
		int            offset;
		int            length;
		unsigned char *bytes;
	};
	static bool addKeptPieces(Piece *pieces, int numberOfPieces);   // false: too many lists
	static bool isKept(int archive, int offset);                    // or listed
	static bool isInMemory(int archive, int offset, int numberOfBytes);   // reading it takes no request
	static int  readArchive(int archive, int offset, void *destinationBuffer, int numberOfBytes);   // as readAt
	static bool keepPieces(Piece *pieces, int numberOfPieces);      // of one archive; waits for the answer
	// A fetching thread calls this whenever it has nothing else to do. It returns the milliseconds until it wants to
	// be called again, or -1 when it is finished. Setting it again wakes it early. NULL waits until it has returned.
	static bool setIdleWork(int (*idleWork)());

private:

	OsFile(int handle, bool randomAccess);

	OsFile();
	OsFile(const OsFile &);
	OsFile &operator =(const OsFile &);

private:

	int    m_handle;
	int    m_length;
	int    m_offset;      // native m_offset (what seek compares against)
	int    m_position;    // the file pointer reads use (differs from m_offset only after a failed negative seek)
	struct Block;
	Block *m_block;
};

// ======================================================================

#endif
