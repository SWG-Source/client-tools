// SnapshotPrefetch.cpp

#include "clientGame/FirstClientGame.h"

#ifdef __EMSCRIPTEN__

#include "SnapshotPrefetch.h"
#include "SnapshotPrefetchNames.h"

#include "sharedFile/AsynchronousLoader.h"
#include "sharedFile/TreeFile.h"
#include "sharedFoundation/ConfigFile.h"
#include "sharedFoundation/Os.h"
#include "sharedSynchronization/Mutex.h"
#include "sharedSynchronization/Semaphore.h"
#include "sharedThread/RunThread.h"
#include "sharedThread/ThreadHandle.h"

#include <set>

namespace SnapshotPrefetchNamespace
{
	typedef std::set<std::string> Done;

	size_t const    cms_filesPerObject = 96;
	size_t const    cms_namesKept = 8192;
	int const       cms_politeWaitMs = 500;     // for one object

	size_t const    cms_filesPerBuilding = 512;  // with what stands in its rooms

	float                   ms_margin = 0.0f;
	bool                    ms_rooms = false;
	bool                    ms_byDirection = false;
	bool                    ms_running = false;
	ThreadHandle            ms_thread;
	Semaphore               ms_work;
	Mutex                   ms_mutex;
	SnapshotPrefetch::Names ms_wanted;          // ms_mutex; the nearest one is last
	bool                    ms_forget = false;  // ms_mutex
	bool                    ms_stop = false;    // ms_mutex
	Done                    ms_done;            // the thread only

	bool stopping()
	{
		ms_mutex.enter();
			bool const stop = ms_stop;
		ms_mutex.leave();
		return stop;
	}

	// Also when the scene has changed: the rest of this object is of no use then.
	bool abandoned()
	{
		ms_mutex.enter();
			bool const over = ms_stop || ms_forget;
		ms_mutex.leave();
		return over;
	}

	// The asynchronous loader unpacks these itself, so they are only fetched, still packed. Nothing is read from them.
	bool isMesh(std::string const &name)
	{
		size_t const length = name.size();
		return length > 4 && (strcasecmp(name.c_str() + length - 4, ".msh") == 0 || strcasecmp(name.c_str() + length - 4, ".sat") == 0);
	}

	bool take(std::string &name)
	{
		ms_mutex.enter();
			bool const stop = ms_stop;
			if (ms_forget)
			{
				ms_done.clear();
				ms_forget = false;
			}
			bool const some = !stop && !ms_wanted.empty();
			if (some)
			{
				name = ms_wanted.back();
				ms_wanted.pop_back();
			}
		ms_mutex.leave();
		return some;
	}

	void readObject(std::string const &objectTemplate)
	{
		// what the loader has to do is for things in view already
		for (int waited = 0; !AsynchronousLoader::isIdle() && waited < cms_politeWaitMs && !abandoned(); waited += 10)
			Os::sleep(10);

		SnapshotPrefetch::Names names(1, objectTemplate);
		size_t files = 0;
		for (size_t i = 0; i < names.size() && files < (ms_rooms ? cms_filesPerBuilding : cms_filesPerObject) && !abandoned(); ++i)
		{
			std::string const name(names[i]);
			if (!ms_done.insert(name).second)
				continue;
			if (isMesh(name))
			{
				// refused while too much is on its way
				for (int waited = 0; TreeFile::prefetch(name.c_str()) < 0 && waited < cms_politeWaitMs && !abandoned(); waited += 10)
					Os::sleep(10);
				++files;
				continue;
			}
			AbstractFile * const file = TreeFile::open(name.c_str(), AbstractFile::PriorityLow, true);
			if (!file)
				continue;
			++files;
			int const length = file->length();
			byte * const data = file->readEntireFileAndClose();
			delete file;
			if (data)
				SnapshotPrefetchNames::find(data, length, names, ms_rooms);
			delete [] data;
		}
	}

	void threadRoutine()
	{
		std::string name;
		do
		{
			ms_work.wait();
			while (take(name))
			{
				if (ms_done.size() > cms_namesKept)
					ms_done.clear();
				readObject(name);
			}
		}
		while (!stopping());
	}
}

using namespace SnapshotPrefetchNamespace;

// ======================================================================

void SnapshotPrefetch::install()
{
	ms_margin = static_cast<float>(ConfigFile::getKeyInt("ClientGame", "snapshotPrefetchMeters", 0));
	if (ms_margin <= 0.0f)
	{
		ms_margin = 0.0f;
		return;
	}
	ms_rooms = ConfigFile::getKeyBool("ClientGame", "snapshotPrefetchRooms", false);
	ms_byDirection = ConfigFile::getKeyBool("ClientGame", "snapshotPrefetchByDirection", false);
	ms_stop = false;
	ms_thread = runNamedThread("SnapshotPrefetch", threadRoutine);
	ms_thread->setPriority(Thread::kLow);
	ms_running = true;
}

// ----------------------------------------------------------------------

void SnapshotPrefetch::remove()
{
	if (!ms_running)
		return;
	ms_mutex.enter();
		ms_stop = true;
	ms_mutex.leave();
	ms_work.signal();
	ms_thread->wait();
	ms_running = false;
	ms_margin = 0.0f;
	ms_wanted.clear();
	ms_done.clear();
}

// ----------------------------------------------------------------------

float SnapshotPrefetch::getMargin()
{
	return ms_margin;
}

// ----------------------------------------------------------------------

bool SnapshotPrefetch::isByDirection()
{
	return ms_byDirection;
}

// ----------------------------------------------------------------------

void SnapshotPrefetch::setWanted(Names &names)
{
	if (!ms_running)
		return;
	Names turned(names.rbegin(), names.rend());
	names.clear();
	bool const some = !turned.empty();
	ms_mutex.enter();
		ms_wanted.swap(turned);
	ms_mutex.leave();
	if (some)
		ms_work.signal();
}

// ----------------------------------------------------------------------

void SnapshotPrefetch::forget()
{
	if (!ms_running)
		return;
	ms_mutex.enter();
		ms_wanted.clear();
		ms_forget = true;
	ms_mutex.leave();
}

#endif
