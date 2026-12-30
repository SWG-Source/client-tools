// ============================================================================
//
// LongSounds.inl: included by Audio.cpp
//
// ============================================================================

#include "LongSounds.h"

#ifdef SWG_MINIAUDIO

#include "sharedFile/TreeFile.h"
#include "sharedSynchronization/Mutex.h"
#include "sharedSynchronization/Semaphore.h"
#include "sharedThread/RunThread.h"
#include "sharedThread/ThreadHandle.h"

#include <list>
#include <string>

// ============================================================================

namespace LongSoundsNamespace
{
	enum EntryState
	{
		ES_queued,
		ES_reading,
		ES_ready
	};

	struct Entry
	{
		std::string path;
		int         bytes;
		EntryState  state;
		bool        dropped;   // nobody wants it any more; the thread deletes it
		HSTREAM     stream;
		float       age;
		int         unasked;   // frames since a sound that is due asked for it
		int         unused;    // frames it was asked for although it is ready
	};

	typedef std::list<Entry *> EntryList;

	int const   s_maxEntries = 8;
	int const   s_maxBytes = 32 * 1024 * 1024;
	float const s_maxAge = 120.0f;

	// For sounds that are due and wait

	int const   s_maxWaitingEntries = 32;
	int const   s_maxWaitingBytes = 64 * 1024 * 1024;
	int const   s_waitingFrames = 30;      // not asked for longer than that: its sound is gone
	int const   s_unusedFrames = 60;       // ready so long and not taken: its sound finds no voice
	float const s_retrySeconds = 5.0f;     // a file that could not be read

	bool                       s_enabled = false;
	bool                       s_stop = false;
	int                        s_bytes = 0;      // of the entries in s_entries
	int                        s_reads = 0;
	int                        s_givenBack = 0;
	EntryList                  s_entries;        // oldest first
	EntryList                  s_queue;          // for the thread
	Mutex *                    s_mutex = NULL;
	Semaphore *                s_work = NULL;
	FuncPtrThreadZero::Handle *s_thread = NULL;

	void                threadRoutine();
	EntryList::iterator find(char const *path);
	void                drop(EntryList::iterator it);
	bool                isWaitedFor(Entry const *entry);
	LongSounds::State   getState(Entry const *entry);
	bool                add(char const *path, int bytes, bool due);
}

using namespace LongSoundsNamespace;

// ----------------------------------------------------------------------------

void LongSoundsNamespace::threadRoutine()
{
	for (;;)
	{
		s_work->wait();

		Entry *entry = NULL;
		bool due = false;
		{
			s_mutex->enter();
			if (s_stop)
			{
				s_mutex->leave();
				return;
			}
			if (!s_queue.empty())
			{
				EntryList::iterator next = s_queue.begin();
				while (next != s_queue.end() && !isWaitedFor(*next))
					++next;
				due = (next != s_queue.end());
				if (!due)
					next = s_queue.begin();
				entry = *next;
				s_queue.erase(next);
				entry->state = ES_reading;
			}
			s_mutex->leave();
		}

		if (entry == NULL)
		{
			// No sound waits. One file, then it looks again

			if (KeptSounds::readNext())
				s_work->signal();
			continue;
		}

		HSTREAM stream = NULL;
		unsigned char *image = NULL;
		int imageBytes = 0;
		bool const isKept = KeptSounds::get(entry->path.c_str(), image, imageBytes);

		if (isKept)
			stream = GameAudio::prepareStream(image, static_cast<unsigned int>(imageBytes));

		AbstractFile *file = isKept ? NULL : TreeFile::open(entry->path.c_str(), due ? AbstractFile::PriorityAudioVideo : AbstractFile::PriorityLow, true);

		if (file != NULL)
		{
			++s_reads;
			int const bytes = file->length();
			byte *data = file->readEntireFileAndClose();
			delete file;
			stream = GameAudio::prepareStream(data, static_cast<unsigned int>(bytes));
		}

		s_mutex->enter();
		entry->stream = stream;
		entry->state = ES_ready;
		bool const dropped = entry->dropped;
		s_mutex->leave();

		if (dropped)
		{
			GameAudio::discardStream(stream);
			delete entry;
		}
	}
}

// ----------------------------------------------------------------------------

EntryList::iterator LongSoundsNamespace::find(char const *path)
{
	EntryList::iterator it = s_entries.begin();
	while (it != s_entries.end() && (*it)->path != path)
		++it;
	return it;
}

// ----------------------------------------------------------------------------
// The mutex is held.

bool LongSoundsNamespace::isWaitedFor(Entry const * const entry)
{
	return entry->unasked <= s_waitingFrames;
}

// ----------------------------------------------------------------------------
// The mutex is held.

LongSounds::State LongSoundsNamespace::getState(Entry const * const entry)
{
	if (entry->state != ES_ready)
		return LongSounds::S_pending;

	return (entry->stream != NULL) ? LongSounds::S_ready : LongSounds::S_failed;
}

// ----------------------------------------------------------------------------
// The mutex is held. False: there is no room now.

bool LongSoundsNamespace::add(char const * const path, int const bytes, bool const due)
{
	int const maxEntries = due ? s_maxWaitingEntries : s_maxEntries;
	int const maxBytes = due ? s_maxWaitingBytes : s_maxBytes;

	while (!s_entries.empty() && (static_cast<int>(s_entries.size()) >= maxEntries || s_bytes + bytes > maxBytes))
	{
		// The oldest that nobody waits for. If there is none, one whose sound finds no voice

		EntryList::iterator victim = s_entries.begin();
		while (victim != s_entries.end() && isWaitedFor(*victim))
			++victim;

		if (victim == s_entries.end() && due)
		{
			victim = s_entries.begin();
			while (victim != s_entries.end() && (*victim)->unused <= s_unusedFrames)
				++victim;
		}

		if (victim == s_entries.end())
			return false;

		drop(victim);
	}

	Entry * const entry = new Entry;
	entry->path = path;
	entry->bytes = bytes;
	entry->state = ES_queued;
	entry->dropped = false;
	entry->stream = NULL;
	entry->age = 0.0f;
	entry->unasked = due ? 0 : s_waitingFrames + 1;
	entry->unused = 0;
	s_entries.push_back(entry);
	s_queue.push_back(entry);
	s_bytes += bytes;
	return true;
}

// ----------------------------------------------------------------------------
// The mutex is held.

void LongSoundsNamespace::drop(EntryList::iterator it)
{
	Entry * const entry = *it;
	s_entries.erase(it);
	s_bytes -= entry->bytes;

	if (entry->state == ES_reading)
	{
		entry->dropped = true;
		return;
	}

	if (entry->state == ES_queued)
		s_queue.remove(entry);

	GameAudio::discardStream(entry->stream);
	delete entry;
}

// ============================================================================

void LongSounds::install(bool const enabled)
{
	s_enabled = enabled;
}

// ----------------------------------------------------------------------------

void LongSounds::remove()
{
	s_enabled = false;

	if (s_mutex == NULL)
		return;

	s_mutex->enter();
	s_stop = true;
	s_mutex->leave();
	s_work->signal();
	(*s_thread)->wait();
	delete s_thread;
	s_thread = NULL;

	// The thread has ended: nothing is being read any more

	while (!s_entries.empty())
		drop(s_entries.begin());

	delete s_work;
	s_work = NULL;
	delete s_mutex;
	s_mutex = NULL;
	s_stop = false;
}

// ----------------------------------------------------------------------------

void LongSounds::start()
{
	if (s_mutex == NULL)
	{
		// The thread starts with the first sound that is read beside the game

		s_mutex = new Mutex;
		s_work = new Semaphore;
		s_thread = new FuncPtrThreadZero::Handle(runNamedThread("LongSounds", threadRoutine));
	}
}

// ----------------------------------------------------------------------------

void LongSounds::wake()
{
	start();
	s_work->signal();
}

// ----------------------------------------------------------------------------

void LongSounds::request(char const * const path, int const bytes)
{
	if (s_enabled && bytes <= s_maxBytes)
		IGNORE_RETURN(wants(path, bytes, false));
}

// ----------------------------------------------------------------------------

LongSounds::State LongSounds::ask(char const * const path, int const bytes)
{
	return wants(path, bytes, true);
}

// ----------------------------------------------------------------------------

LongSounds::State LongSounds::look(char const * const path)
{
	if (s_mutex == NULL)
		return S_pending;

	s_mutex->enter();
	EntryList::iterator const it = find(path);
	State const result = (it != s_entries.end()) ? getState(*it) : S_pending;
	s_mutex->leave();
	return result;
}

// ----------------------------------------------------------------------------

LongSounds::State LongSounds::wants(char const * const path, int const bytes, bool const due)
{
	start();

	s_mutex->enter();

	State result = S_pending;
	bool added = false;
	EntryList::iterator const it = find(path);

	if (it == s_entries.end())
	{
		added = add(path, bytes, due);
	}
	else if (due)
	{
		(*it)->unasked = 0;
		result = getState(*it);

		if (result != S_failed)
			(*it)->age = 0.0f;

		if (result == S_ready)
			++(*it)->unused;
	}

	s_mutex->leave();

	if (added)
		s_work->signal();

	return result;
}

// ----------------------------------------------------------------------------

bool LongSounds::isPending(char const * const path)
{
	if (s_mutex == NULL)
		return false;

	s_mutex->enter();
	EntryList::iterator const it = find(path);
	bool const result = (it != s_entries.end()) && ((*it)->state != ES_ready);
	s_mutex->leave();
	return result;
}

// ----------------------------------------------------------------------------

HSTREAM LongSounds::take(char const * const path, bool const keep)
{
	if (s_mutex == NULL)
		return NULL;

	HSTREAM result = NULL;

	s_mutex->enter();
	EntryList::iterator const it = find(path);

	if (it != s_entries.end())
	{
		if (keep && (getState(*it) == S_ready))
		{
			result = GameAudio::copyStream((*it)->stream);
			(*it)->age = 0.0f;
			(*it)->unused = 0;
			s_entries.splice(s_entries.end(), s_entries, it);   // the last to go
		}
		else
		{
			if ((*it)->state == ES_ready)
			{
				result = (*it)->stream;
				(*it)->stream = NULL;
			}

			drop(it);
		}
	}

	s_mutex->leave();
	return result;
}

// ----------------------------------------------------------------------------

bool LongSounds::has(char const * const path)
{
	if (s_mutex == NULL)
		return false;

	s_mutex->enter();
	bool const result = (find(path) != s_entries.end());
	s_mutex->leave();
	return result;
}

// ----------------------------------------------------------------------------

void LongSounds::giveBack(char const * const path, int const bytes, HSTREAM const stream)
{
	start();
	s_mutex->enter();

	if (find(path) == s_entries.end())
	{
		HSTREAM const copy = GameAudio::copyStream(stream);

		if (copy != NULL)
		{
			if (add(path, bytes, false))
			{
				// It is here already, the thread has nothing to do

				Entry * const entry = s_entries.back();
				s_queue.remove(entry);
				entry->stream = copy;
				entry->state = ES_ready;
				++s_givenBack;
			}
			else
			{
				GameAudio::discardStream(copy);
			}
		}
	}

	s_mutex->leave();
}

// ----------------------------------------------------------------------------
// Bytes held, files held, files read, files given back.

extern "C" EMSCRIPTEN_KEEPALIVE void swg_long_sounds_stats(double *out)
{
	out[0] = s_bytes;
	out[1] = static_cast<double>(s_entries.size());
	out[2] = s_reads;
	out[3] = s_givenBack;
}

// ----------------------------------------------------------------------------

void LongSounds::alter(float const deltaTime)
{
	if (s_entries.empty())
		return;

	s_mutex->enter();

	for (EntryList::iterator it = s_entries.begin(); it != s_entries.end();)
	{
		EntryList::iterator const current = it++;
		(*current)->age += deltaTime;
		++(*current)->unasked;
		if ((*current)->age > ((getState(*current) == S_failed) ? s_retrySeconds : s_maxAge))
			drop(current);
	}

	s_mutex->leave();
}

#endif
// ============================================================================
