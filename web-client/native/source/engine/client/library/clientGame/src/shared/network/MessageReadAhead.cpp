// ======================================================================
//
// MessageReadAhead.cpp
//
// ======================================================================

#include "clientGame/FirstClientGame.h"
#include "MessageReadAhead.h"

#ifdef __EMSCRIPTEN__

#include "fileInterface/AbstractFile.h"
#include "sharedFile/TreeFile.h"
#include "sharedFoundation/ConfigFile.h"
#include "sharedFoundation/ConstCharCrcString.h"
#include "sharedFoundation/Crc.h"
#include "sharedFoundation/ExitChain.h"
#include "sharedFoundation/Os.h"
#include "sharedObject/ObjectTemplateList.h"
#include "sharedSynchronization/Mutex.h"
#include "sharedSynchronization/Semaphore.h"
#include "sharedThread/RunThread.h"
#include "sharedThread/ThreadHandle.h"

#include <emscripten/emscripten.h>

#include <ctype.h>
#include <deque>
#include <set>
#include <string.h>

// ======================================================================

namespace MessageReadAheadNamespace
{
	struct Item
	{
		std::string name;
		int         turn;    // number of the create message that needs it
		int         depth;
	};
	typedef std::deque<Item> Items;

	struct Ahead
	{
		int turn;
		int bytes;
	};

	int const cms_maximumDepth       = 8;                 // template, client data, appearance, detail levels, mesh, shader, texture
	int const cms_maximumWaiting     = 4096;              // templates
	int const cms_maximumBytes       = 24 * 1024 * 1024;  // fetched for messages whose turn has not come; the block cache holds 96 MiB
	int const cms_maximumFollowed    = 4 * 1024 * 1024;   // unpacked
	int const cms_readsBehind        = 8;                 // fetches started before the first of them is read
	size_t const cms_maximumSeen     = 16384;

	bool                  ms_installed = false;
	bool                  ms_enabled = false;
	ThreadHandle          ms_threadHandle;
	Semaphore             ms_pending;
	Mutex                 ms_mutex;

	Items                 ms_waiting;                    // ms_mutex
	int                   ms_generation = 0;             // ms_mutex: counted up by caughtUp()
	bool                  ms_quit = false;               // ms_mutex
	int                   ms_turnHandled = 0;            // ms_mutex: create messages up to this one have begun

	int                   ms_turnQueued = 0;             // game thread
	int                   ms_turnHandling = 0;           // game thread

	int                   ms_files = 0;                  // for swg_message_read_ahead_stats
	int                   ms_bytes = 0;
	int                   ms_followed = 0;
	int                   ms_dropped = 0;

	unsigned int const    cms_createByCrc  = Crc::calculate("SceneCreateObjectByCrc");
	unsigned int const    cms_createByName = Crc::calculate("SceneCreateObjectByName");

	// GameNetworkMessage: number of members (16 bit), kind (32 bit), then the members one after another
	int const cms_kindAt     = 2;
	int const cms_membersAt  = cms_kindAt + 4;
	int const cms_templateAt = cms_membersAt + 8 + 7 * 4;    // after the network id and the transform (quaternion, position)

	unsigned int getKind(unsigned char const *data, int size);
	bool         isCreate(unsigned char const *data, int size);
}

using namespace MessageReadAheadNamespace;

// ======================================================================

unsigned int MessageReadAheadNamespace::getKind(unsigned char const * const data, int const size)
{
	unsigned int kind = 0;
	if (size >= cms_membersAt)
		memcpy(&kind, data + cms_kindAt, 4);
	return kind;
}

// ----------------------------------------------------------------------

bool MessageReadAheadNamespace::isCreate(unsigned char const * const data, int const size)
{
	unsigned int const kind = getKind(data, size);
	return kind && (kind == cms_createByCrc || kind == cms_createByName);
}

// ======================================================================

void MessageReadAhead::install()
{
	if (ms_installed)
		return;

	// Without prefetchFiles there is nobody to fetch beside the running reads
	if (!ConfigFile::getKeyBool("ClientGame", "messageReadAhead", true) || !TreeFile::isPrefetching())
		return;

	ms_installed = true;
	ms_enabled = true;
	ms_quit = false;
	ms_threadHandle = runNamedThread("MessageReadAhead", threadRoutine);
	ExitChain::add(remove, "MessageReadAhead::remove");
}

// ----------------------------------------------------------------------

void MessageReadAhead::remove()
{
	ms_enabled = false;
	ms_installed = false;

	ms_mutex.enter();
		ms_quit = true;
		ms_waiting.clear();
	ms_mutex.leave();
	ms_pending.signal();
	ms_threadHandle->wait();
}

// ----------------------------------------------------------------------
/**
 * The object template a create message names: a crc, or the name itself.
 *
 * @return False if this is not a create message, or not one of the length it must have.
 */

bool MessageReadAhead::getTemplate(unsigned char const * const data, int const size, unsigned int &crc, std::string &name)
{
	crc = 0;
	name.clear();

	unsigned int const kind = getKind(data, size);
	if (!kind)
		return false;

	if (kind == cms_createByCrc)
	{
		if (size != cms_templateAt + 4 + 1)
			return false;
		memcpy(&crc, data + cms_templateAt, 4);
		return crc != 0;
	}

	if (kind == cms_createByName)
	{
		unsigned short length = 0;
		if (size < cms_templateAt + 2)
			return false;
		memcpy(&length, data + cms_templateAt, 2);
		if (length == 0 || length >= Os::MAX_PATH_LENGTH || size != cms_templateAt + 2 + length + 1)
			return false;
		name.assign(reinterpret_cast<char const *>(data + cms_templateAt + 2), length);
		return true;
	}

	return false;
}

// ----------------------------------------------------------------------

void MessageReadAhead::queued(unsigned char const * const data, int const size)
{
	if (!ms_enabled || !isCreate(data, size))
		return;

	Item item;
	item.turn = ++ms_turnQueued;
	item.depth = 0;

	unsigned int crc = 0;
	if (!getTemplate(data, size, crc, item.name))
		return;

	if (crc)
	{
		ConstCharCrcString const known = ObjectTemplateList::lookUp(crc);
		if (known.isEmpty())
			return;
		item.name = known.getString();
	}

	// A template in use has its files in memory
	if (ObjectTemplateList::isLoaded(item.name))
		return;

	ms_mutex.enter();
		bool const room = static_cast<int>(ms_waiting.size()) < cms_maximumWaiting;
		if (room)
			ms_waiting.push_back(item);
		else
			++ms_dropped;
	ms_mutex.leave();
	if (room)
		ms_pending.signal();
}

// ----------------------------------------------------------------------

void MessageReadAhead::handling(unsigned char const * const data, int const size)
{
	if (!ms_enabled || !isCreate(data, size))
		return;

	++ms_turnHandling;
	ms_mutex.enter();
		ms_turnHandled = ms_turnHandling;
	ms_mutex.leave();
	ms_pending.signal();    // its bytes make room for later ones
}

// ----------------------------------------------------------------------
/**
 * The input queue is empty. Messages of a connection that closed were never handled, so the two counts meet here again.
 */

void MessageReadAhead::caughtUp()
{
	if (!ms_enabled || (ms_turnHandling == ms_turnQueued && ms_turnQueued == 0))
		return;

	ms_turnQueued = 0;
	ms_turnHandling = 0;

	ms_mutex.enter();
		ms_turnHandled = 0;
		ms_waiting.clear();
		++ms_generation;
	ms_mutex.leave();
	ms_pending.signal();
}

// ======================================================================
// Kinds whose names lead to files that creating the object opens. Left out: animation tables and sounds. They name
// hundreds of files of which few are ever played.

bool MessageReadAhead::isFollowed(std::string const &name)
{
	static char const * const extensions[] = { "iff", "apt", "sat", "lmg", "lod", "msh", "mgn", "cmp", "cdf", "sht", "pob", "prt" };

	std::string::size_type const dot = name.rfind('.');
	if (dot == std::string::npos)
		return false;
	char const * const extension = name.c_str() + dot + 1;
	for (size_t i = 0; i < sizeof(extensions) / sizeof(extensions[0]); ++i)
		if (strcmp(extension, extensions[i]) == 0)
			return true;
	return false;
}

// ----------------------------------------------------------------------
/**
 * Names stand in the files as zero-terminated text. Appearance files leave their folder out: "mesh/x.msh" is
 * "appearance/mesh/x.msh". The byte before a name can look like a letter, so a name starts at its folder.
 */

void MessageReadAhead::findNames(unsigned char const * const data, int const size, std::vector<std::string> &names)
{
	static char const * const folders[] =
	{
		"appearance/", "object/", "clientdata/", "shader/", "texture/", "effect/", "palette/", "interiorlayout/",
		"mesh/", "lod/", "component/", "skeleton/", "collision/", "footprint/"
	};
	int const first_partial = 8;    // from here on inside appearance/
	static char const * const wanted[] = { "iff", "apt", "sat", "lmg", "lod", "msh", "mgn", "cmp", "cdf", "sht", "pob", "prt", "skt", "flr", "ilf", "eft", "dds", "pal", "trt" };

	for (int end = 5; end < size; ++end)
	{
		if (data[end] != '\0' || data[end - 4] != '.')
			continue;

		int begin = end;
		while (begin > 0 && data[begin - 1] > ' ' && data[begin - 1] < 127 && end - begin < Os::MAX_PATH_LENGTH - 16)
			--begin;

		std::string text(reinterpret_cast<char const *>(data + begin), end - begin);
		for (std::string::iterator i = text.begin(); i != text.end(); ++i)
			*i = (*i == '\\') ? '/' : static_cast<char>(tolower(static_cast<unsigned char>(*i)));

		char const * const extension = text.c_str() + text.length() - 3;
		bool isWanted = false;
		for (size_t i = 0; !isWanted && i < sizeof(wanted) / sizeof(wanted[0]); ++i)
			isWanted = strcmp(extension, wanted[i]) == 0;
		if (!isWanted)
			continue;

		// the folder that starts first
		std::string::size_type best = std::string::npos;
		int folder = -1;
		for (int i = 0; i < static_cast<int>(sizeof(folders) / sizeof(folders[0])); ++i)
		{
			std::string::size_type const at = text.find(folders[i]);
			if (at != std::string::npos && (at == 0 || text[at - 1] != '/') && (best == std::string::npos || at < best))
			{
				best = at;
				folder = i;
			}
		}
		if (folder < 0)
			continue;

		text.erase(0, best);
		names.push_back(folder >= first_partial ? "appearance/" + text : text);
	}
}

// ======================================================================
// Two steps, some files apart: a fetch is started and does not wait, and a little later the file is read for the names
// in it, by then mostly from the cache. A message's own files go before those of later messages.

void MessageReadAhead::threadRoutine()
{
	Items toFetch;
	Items toRead;
	std::deque<Ahead> ahead;
	std::set<std::string> seen;
	int aheadBytes = 0;
	int generation = 0;
	int refused = 0;    // in a row: too much is on its way, or this file is too large for the cache

	for (;;)
	{
		ms_mutex.enter();
			bool const quit = ms_quit;
			int const handled = ms_turnHandled;
			bool const newGeneration = generation != ms_generation;
			generation = ms_generation;
			Items added;
			added.swap(ms_waiting);
		ms_mutex.leave();

		if (quit)
			return;

		if (newGeneration)
		{
			toFetch.clear();
			toRead.clear();
			ahead.clear();
			aheadBytes = 0;
		}
		toFetch.insert(toFetch.end(), added.begin(), added.end());

		while (!ahead.empty() && ahead.front().turn <= handled)
		{
			aheadBytes -= ahead.front().bytes;
			ahead.pop_front();
		}
		if (seen.size() > cms_maximumSeen)
			seen.clear();

		// step 1
		bool busy = false;
		while (!toFetch.empty() && static_cast<int>(toRead.size()) < cms_readsBehind && aheadBytes < cms_maximumBytes)
		{
			Item const item = toFetch.front();

			// The one being handled still gains from its later files, earlier ones don't
			if (item.turn < handled || seen.count(item.name))
			{
				toFetch.pop_front();
				continue;
			}

			int const bytes = TreeFile::prefetch(item.name.c_str());
			if (bytes < 0 && ++refused < 50)
			{
				busy = true;
				break;
			}

			refused = 0;
			toFetch.pop_front();
			seen.insert(item.name);
			if (bytes <= 0)
				continue;

			++ms_files;
			ms_bytes += bytes;
			aheadBytes += bytes;
			// turns only grow, except for the files of a message that is already followed by others
			Ahead const entry = { ahead.empty() || ahead.back().turn < item.turn ? item.turn : ahead.back().turn, bytes };
			ahead.push_back(entry);

			if (item.depth < cms_maximumDepth && isFollowed(item.name))
				toRead.push_back(item);
		}

		// step 2
		if (!toRead.empty())
		{
			Item const item = toRead.front();
			toRead.pop_front();

			AbstractFile * const file = TreeFile::open(item.name.c_str(), AbstractFile::PriorityLow, true);
			if (file)
			{
				int const length = file->length();
				if (length > 0 && length <= cms_maximumFollowed)
				{
					unsigned char * const data = file->readEntireFileAndClose();
					std::vector<std::string> names;
					findNames(data, length, names);
					delete [] data;
					++ms_followed;

					Items children;
					for (std::vector<std::string>::const_iterator i = names.begin(); i != names.end(); ++i)
						if (!seen.count(*i))
						{
							Item child;
							child.name = *i;
							child.turn = item.turn;
							child.depth = item.depth + 1;
							children.push_back(child);
						}
					Items::iterator position = toFetch.begin();
					while (position != toFetch.end() && position->turn <= item.turn)
						++position;
					toFetch.insert(position, children.begin(), children.end());
				}
				delete file;
			}
			continue;
		}

		if (busy)
		{
			Os::sleep(2);
			continue;
		}

		ms_pending.wait();
	}
}

// ======================================================================
// For probes: files and bytes named ahead, files read for their names, templates that found no room.

extern "C" EMSCRIPTEN_KEEPALIVE void swg_message_read_ahead_stats(double *out)
{
	out[0] = ms_files;
	out[1] = ms_bytes;
	out[2] = ms_followed;
	out[3] = ms_dropped;
}

// ======================================================================

#endif
