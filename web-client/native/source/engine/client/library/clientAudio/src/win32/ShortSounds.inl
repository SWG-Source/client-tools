// ============================================================================
//
// ShortSounds.inl: included by Audio.cpp
//
// ============================================================================

#include "KeptSounds.h"
#include "ShortSounds.h"

#ifdef SWG_MINIAUDIO

#include "sharedFile/SmallFiles.h"
#include "sharedFile/TreeFile.h"
#include "sharedSynchronization/Mutex.h"
#include "sharedSynchronization/Semaphore.h"
#include "sharedThread/RunThread.h"
#include "sharedThread/ThreadHandle.h"

#include <emscripten.h>

// ============================================================================

namespace ShortSoundsNamespace
{
	enum ShortState
	{
		SS_queued,
		SS_reading,
		SS_ready
	};

	struct ShortEntry
	{
		std::string    path;
		ShortState          state;
		unsigned char *data;
		int            bytes;
	};

	typedef std::list<ShortEntry *> ShortEntries;

	bool                       s_shortEnabled = false;
	bool                       s_shortAnyFile = false;
	bool                       s_shortStop = false;
	ShortEntries                  s_shortEntries;        // the first queued one is read next
	Mutex *                    s_shortMutex = NULL;
	Semaphore *                s_shortWork = NULL;
	FuncPtrThreadZero::Handle *s_shortThread = NULL;
	int                        s_shortCounts[ShortSounds::C_count];

	void                readShortSounds();
	ShortEntries::iterator findShort(char const *path);
}

using namespace ShortSoundsNamespace;

// ----------------------------------------------------------------------------

void ShortSoundsNamespace::readShortSounds()
{
	for (;;)
	{
		s_shortWork->wait();

		ShortEntry *entry = NULL;
		s_shortMutex->enter();
		bool const stop = s_shortStop;
		for (ShortEntries::iterator it = s_shortEntries.begin(); entry == NULL && !stop && it != s_shortEntries.end(); ++it)
		{
			if ((*it)->state == SS_queued)
			{
				entry = *it;
				entry->state = SS_reading;
			}
		}
		s_shortMutex->leave();

		if (stop)
			return;
		if (entry == NULL)
			continue;

		// An entry that is being read stays in the list and keeps its path

		unsigned char *data = NULL;
		int bytes = 0;

		if (!KeptSounds::get(entry->path.c_str(), data, bytes) && !SmallFiles::readFile(entry->path.c_str(), data, bytes))
		{
			AbstractFile *file = TreeFile::open(entry->path.c_str(), AbstractFile::PriorityAudioVideo, true);

			if (file != NULL)
			{
				bytes = file->length();
				data = file->readEntireFileAndClose();
				delete file;
			}
		}

		s_shortMutex->enter();
		entry->data = data;
		entry->bytes = bytes;
		entry->state = SS_ready;
		s_shortMutex->leave();
	}
}

// ----------------------------------------------------------------------------

ShortEntries::iterator ShortSoundsNamespace::findShort(char const *path)
{
	ShortEntries::iterator it = s_shortEntries.begin();
	while (it != s_shortEntries.end() && (*it)->path != path)
		++it;
	return it;
}

// ============================================================================

void ShortSounds::install(bool const enabled, bool const anyFile)
{
	s_shortEnabled = enabled;
	s_shortAnyFile = anyFile;
}

// ----------------------------------------------------------------------------

void ShortSounds::remove()
{
	s_shortEnabled = false;

	if (s_shortMutex == NULL)
		return;

	s_shortMutex->enter();
	s_shortStop = true;
	s_shortMutex->leave();
	s_shortWork->signal();
	(*s_shortThread)->wait();
	delete s_shortThread;
	s_shortThread = NULL;

	for (ShortEntries::iterator it = s_shortEntries.begin(); it != s_shortEntries.end(); ++it)
	{
		delete [] (*it)->data;
		delete *it;
	}
	s_shortEntries.clear();

	delete s_shortWork;
	s_shortWork = NULL;
	delete s_shortMutex;
	s_shortMutex = NULL;
	s_shortStop = false;
}

// ----------------------------------------------------------------------------

bool ShortSounds::request(char const * const path)
{
	if (!s_shortEnabled)
		return false;

	if (s_shortMutex != NULL)
	{
		s_shortMutex->enter();
		bool const known = (findShort(path) != s_shortEntries.end());
		s_shortMutex->leave();
		if (known)
			return true;
	}

	if ((!s_shortAnyFile && !SmallFiles::isInArchive(path)) || SmallFiles::isInMemory(path))
		return false;

	if (s_shortMutex == NULL)
	{
		// The thread starts with the first sound that is not in memory

		s_shortMutex = new Mutex;
		s_shortWork = new Semaphore;
		s_shortThread = new FuncPtrThreadZero::Handle(runNamedThread("ShortSounds", readShortSounds));
	}

	ShortEntry * const entry = new ShortEntry;
	entry->path = path;
	entry->state = SS_queued;
	entry->data = NULL;
	entry->bytes = 0;

	s_shortMutex->enter();
	s_shortEntries.push_back(entry);
	s_shortMutex->leave();
	s_shortWork->signal();
	count(C_asked);
	return true;
}

// ----------------------------------------------------------------------------

bool ShortSounds::isPending(char const * const path, bool const first)
{
	if (s_shortMutex == NULL)
		return false;

	s_shortMutex->enter();
	ShortEntries::iterator const it = findShort(path);
	bool const result = (it != s_shortEntries.end());
	if (result && first && (*it)->state == SS_queued)
		s_shortEntries.splice(s_shortEntries.begin(), s_shortEntries, it);
	s_shortMutex->leave();
	return result;
}

// ----------------------------------------------------------------------------

bool ShortSounds::take(std::string &path, unsigned char *&data, int &bytes)
{
	if (s_shortMutex == NULL)
		return false;

	ShortEntry *entry = NULL;
	s_shortMutex->enter();
	for (ShortEntries::iterator it = s_shortEntries.begin(); it != s_shortEntries.end(); ++it)
	{
		if ((*it)->state == SS_ready)
		{
			entry = *it;
			s_shortEntries.erase(it);
			break;
		}
	}
	s_shortMutex->leave();

	if (entry == NULL)
		return false;

	path = entry->path;
	data = entry->data;
	bytes = entry->bytes;
	delete entry;
	return true;
}

// ----------------------------------------------------------------------------
// Game thread

void ShortSounds::count(Count const what, int const value)
{
	if (what != C_longest)
		s_shortCounts[what] += value;
	else if (value > s_shortCounts[what])
		s_shortCounts[what] = value;
}

// ----------------------------------------------------------------------------
// The numbers in the order of ShortSounds::Count.

extern "C" EMSCRIPTEN_KEEPALIVE void swg_short_sounds_stats(double *out)
{
	for (int i = 0; i < ShortSounds::C_count; ++i)
		out[i] = s_shortCounts[i];
}

#endif
// ============================================================================
