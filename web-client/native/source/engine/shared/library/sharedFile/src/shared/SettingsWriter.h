// ======================================================================
//
// SettingsWriter.h
//
// One writer for the small files that hold what the player set (window
// settings, chat history, options). Game thread only.
//
// The callers hand over the finished bytes. They are written a second after
// the last change, one file per frame, and never later than three seconds
// after the first; bytes the file already holds are not written at all. The
// folders of a file are made once. Leaving the game, loading one of these
// files and the browser's save on leaving the page write what still waits.
//
// Two tabs share the stored files, and each only sees its own copy. As with
// two native clients the one that is left last wins: on leaving, every file
// this run has written goes out once more, changed or not.
//
// [SharedFile] saveLater=0: every changed file is written at once.
//
// ======================================================================

#ifndef INCLUDED_SettingsWriter_H
#define INCLUDED_SettingsWriter_H

class SettingsWriter
{
public:

	// makeFolders: create the folders of the file before its first write. False only when a write was tried and failed.
	static bool write (char const * fileName, void const * data, int length, bool makeFolders);

	static void update (float elapsedTime);       // once a frame
	static void flush ();                         // write everything that waits, now
	static void flushLeaving ();                  // the same, and once more every file this run has written
	static void forget (char const * fileName);   // somebody else is about to write this file

	static int  getWriteCount ();                 // files really written since the start

private:

	SettingsWriter ();
	SettingsWriter (SettingsWriter const &);
	SettingsWriter & operator= (SettingsWriter const &);
};

#endif
