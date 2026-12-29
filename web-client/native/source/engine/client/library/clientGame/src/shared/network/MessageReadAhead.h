// ======================================================================
//
// MessageReadAhead.h
//
// Browser build: the files of an object are read before the message that creates it is handled.
//
// The server names an object some time before its turn comes: the message waits in the input queue. Handling it opens the
// object template, then the appearance that names, then its meshes, shaders and textures, and waits for each one. This
// follows the same names on a thread of its own and has their stored bytes fetched into the archive block cache.
//
// Only that cache changes. No object, template or message is touched, nothing is handled earlier or in another order,
// and nothing is sent. A wrong or late guess costs a read.
//
// ======================================================================

#ifndef INCLUDED_MessageReadAhead_H
#define INCLUDED_MessageReadAhead_H

#ifdef __EMSCRIPTEN__

#include <string>
#include <vector>

// ======================================================================

class MessageReadAhead
{
public:

	static void install ();                                      // [ClientGame] messageReadAhead, needs [SharedFile] prefetchFiles

	// game thread
	static void queued   (unsigned char const *data, int size);  // a message was put into the input queue
	static void handling (unsigned char const *data, int size);  // a message is being handled now
	static void caughtUp ();                                     // nothing is waiting any more: drop what is left

	// The file names inside a file, lower case, from their known folder on. Public for the test.
	static void findNames      (unsigned char const *data, int size, std::vector<std::string> &names);
	static bool isFollowed     (std::string const &name);        // names inside this kind of file are read too
	static bool getTemplate    (unsigned char const *data, int size, unsigned int &crc, std::string &name);

private:

	static void remove        ();
	static void threadRoutine ();
};

// ======================================================================

#endif
#endif
