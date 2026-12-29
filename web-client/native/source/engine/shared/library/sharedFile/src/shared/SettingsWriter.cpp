// ======================================================================
//
// SettingsWriter.cpp
//
// ======================================================================

#include "sharedFile/FirstSharedFile.h"
#include "sharedFile/SettingsWriter.h"

#include "sharedFoundation/ConfigFile.h"
#include "sharedFoundation/ExitChain.h"
#include "sharedFoundation/Os.h"

#include <map>
#include <set>
#include <stdio.h>
#include <string>

// ======================================================================

namespace SettingsWriterNamespace
{
	float const cms_quietTime   = 1.0f;   // written this long after the last change
	float const cms_longestWait = 3.0f;   // and at the latest this long after the first
	int const   cms_tries       = 3;

	struct File
	{
		File () : stored (), waiting (), storedKnown (false), written (false), isWaiting (false), makeFolders (false), sinceLast (0.0f), sinceFirst (0.0f), order (0), failures (0) {}

		std::string stored;     // what the file holds
		std::string waiting;    // what it shall hold
		bool        storedKnown;
		bool        written;    // by this run
		bool        isWaiting;
		bool        makeFolders;
		float       sinceLast;
		float       sinceFirst;
		int         order;      // oldest first
		int         failures;
	};

	typedef std::map<std::string, File> Files;

	Files *                 s_files;     // both stay until the end of the process: saves can still come from the exit chain
	std::set<std::string> * s_folders;
	int                     s_waitingCount;
	int                     s_writeCount;
	int                     s_order;
	bool                    s_leaving;

	bool isLater ()
	{
#if defined(__EMSCRIPTEN__)
		static bool const later = ConfigFile::getKeyBool ("SharedFile", "saveLater", true);
#else
		static bool const later = ConfigFile::getKeyBool ("SharedFile", "saveLater", false);
#endif
		return later;
	}

	std::string folderOf (std::string const & fileName)
	{
		std::string::size_type const slash = fileName.rfind ('/');
		return slash == std::string::npos ? std::string () : fileName.substr (0, slash);
	}

	void setWaiting (File & file, bool const waiting)
	{
		if (file.isWaiting != waiting)
			s_waitingCount += waiting ? 1 : -1;
		file.isWaiting = waiting;
	}

	// The first save of a file in this run compares with the file itself.
	void readStored (std::string const & fileName, File & file)
	{
		file.stored.erase ();
		file.storedKnown = false;

		FILE * const in = fopen (fileName.c_str (), "rb");
		if (!in)
			return;

		char buffer [8192];
		size_t got;
		while ((got = fread (buffer, 1, sizeof (buffer), in)) > 0)
			file.stored.append (buffer, got);
		file.storedKnown = !ferror (in);
		IGNORE_RETURN (fclose (in));
	}

	bool store (std::string const & fileName, File & file, bool const evenIfEqual = false)
	{
		setWaiting (file, false);

		if (!file.storedKnown)
			readStored (fileName, file);

		if (!evenIfEqual && file.storedKnown && file.stored == file.waiting)
			return true;

		std::string const folder (folderOf (fileName));
		if (file.makeFolders && !folder.empty () && s_folders->insert (folder).second)
			IGNORE_RETURN (Os::createDirectories (folder.c_str ()));

		++s_writeCount;
		if (!Os::writeFile (fileName.c_str (), file.waiting.data (), static_cast<int> (file.waiting.size ())))
		{
			WARNING (true, ("SettingsWriter: could not write %s", fileName.c_str ()));
			file.storedKnown = false;
			IGNORE_RETURN (s_folders->erase (folder));
			return false;
		}

		file.stored = file.waiting;
		file.storedKnown = true;
		file.written = true;
		file.failures = 0;
		return true;
	}

	void leave ()
	{
		SettingsWriter::flushLeaving ();
		s_leaving = true;   // what other parts save while they are removed is written at once
	}
}

using namespace SettingsWriterNamespace;

// ======================================================================

bool SettingsWriter::write (char const * const fileName, void const * const data, int const length, bool const makeFolders)
{
	NOT_NULL (fileName);

#if !defined(__EMSCRIPTEN__)
	if (!isLater ())   // the native client: as it always was
	{
		if (makeFolders)
			IGNORE_RETURN (Os::createDirectories (folderOf (fileName).c_str ()));
		++s_writeCount;
		return Os::writeFile (fileName, data, length);
	}
#endif

	if (!s_files)
	{
		s_files = new Files;
		s_folders = new std::set<std::string>;
		ExitChain::add (leave, "SettingsWriter::leave");
	}

	File & file = (*s_files) [fileName];
	std::string const bytes (static_cast<char const *> (data), static_cast<size_t> (length));

	if (file.isWaiting ? file.waiting == bytes : (file.storedKnown && file.stored == bytes))
		return true;

	file.waiting = bytes;
	file.makeFolders = makeFolders;
	file.sinceLast = 0.0f;
	file.failures = 0;
	if (!file.isWaiting)
	{
		file.sinceFirst = 0.0f;
		file.order = ++s_order;
		setWaiting (file, true);
	}

	return s_leaving || !isLater () ? store (fileName, file) : true;
}

// ----------------------------------------------------------------------

void SettingsWriter::update (float const elapsedTime)
{
	if (!s_waitingCount)
		return;

	Files::iterator next = s_files->end ();
	for (Files::iterator it = s_files->begin (); it != s_files->end (); ++it)
	{
		File & file = it->second;
		if (!file.isWaiting)
			continue;
		file.sinceLast += elapsedTime;
		file.sinceFirst += elapsedTime;
		if ((file.sinceLast >= cms_quietTime || file.sinceFirst >= cms_longestWait) &&
		    (next == s_files->end () || file.order < next->second.order))
			next = it;
	}

	if (next != s_files->end () && !store (next->first, next->second) && ++next->second.failures < cms_tries)
	{
		next->second.sinceLast = next->second.sinceFirst = 0.0f;
		setWaiting (next->second, true);
	}
}

// ----------------------------------------------------------------------

void SettingsWriter::flush ()
{
	while (s_waitingCount > 0)
	{
		Files::iterator next = s_files->end ();
		for (Files::iterator it = s_files->begin (); it != s_files->end (); ++it)
			if (it->second.isWaiting && (next == s_files->end () || it->second.order < next->second.order))
				next = it;
		IGNORE_RETURN (store (next->first, next->second));
	}
}

// ----------------------------------------------------------------------

void SettingsWriter::flushLeaving ()
{
	flush ();
	if (!s_files)
		return;
	for (Files::iterator it = s_files->begin (); it != s_files->end (); ++it)
		if (it->second.written && it->second.storedKnown)
		{
			it->second.waiting = it->second.stored;
			IGNORE_RETURN (store (it->first, it->second, true));
		}
}

// ----------------------------------------------------------------------

void SettingsWriter::forget (char const * const fileName)
{
	if (!s_files)
		return;
	Files::iterator const it = s_files->find (fileName);
	if (it == s_files->end ())
		return;
	setWaiting (it->second, false);
	s_files->erase (it);
}

// ----------------------------------------------------------------------

int SettingsWriter::getWriteCount ()
{
	return s_writeCount;
}

// ======================================================================
