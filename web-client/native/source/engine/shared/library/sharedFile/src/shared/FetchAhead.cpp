// ======================================================================
//
// FetchAhead.cpp
//
// ======================================================================

#include "sharedFile/FirstSharedFile.h"
#include "sharedFile/FetchAhead.h"

#ifdef __EMSCRIPTEN__

#include "sharedFile/TreeFile.h"
#include "sharedFoundation/ConfigFile.h"
#include "sharedFoundation/Os.h"
#include "sharedSynchronization/Mutex.h"

#include <set>
#include <stdio.h>
#include <string.h>
#include <string>
#include <vector>

#include "sharedFile/SmallFiles.h"

// ======================================================================

namespace FetchAheadNamespace
{
	int const                cms_blockBytes = 64 * 1024;       // the archive cache holds whole blocks
	int const                cms_maximumFiles = 8192;
	int const                cms_filesPerFrame = 64;
	int const                cms_maximumRefusals = 120;        // frames: then the file is left to its read
	int const                cms_passes = 2;                   // the second fetches what failed; the rest is there already

	bool                     ms_on = false;
	int64                    ms_limit = 0;

	std::string              ms_fetchName;
	std::vector<std::string> ms_files;
	size_t                   ms_next = 0;
	int                      ms_pass = 0;
	int                      ms_refusals = 0;

	Mutex                    ms_mutex;                         // for the rest
	std::string              ms_recordName;
	struct Recorded
	{
		std::string entry;
		int64       bytes;
	};
	std::vector<Recorded>    ms_recorded[2];                   // opened by the game thread, by the loader
	std::set<std::string>    ms_known;

	char const * const       cms_startName = "start.fetch";   // in the folder of the player's own files
	void                     read(char const *listName);
	void                     write();
}
using namespace FetchAheadNamespace;

bool volatile FetchAhead::ms_recording = false;
bool volatile FetchAhead::ms_starting = false;

// ======================================================================

void FetchAhead::install()
{
	// more than two thirds of the 96 MB cache would push out what it holds already
	int const megabytes = ConfigFile::getKeyInt("SharedFile", "fetchAheadMB", 48);
	ms_limit = static_cast<int64>(megabytes < 0 ? 0 : megabytes > 64 ? 64 : megabytes) * 1024 * 1024;
	ms_on = ms_limit > 0 && TreeFile::isPrefetching() && ConfigFile::getKeyBool("SharedFile", "fetchAhead", true);
	SmallFiles::install();

	if (ms_on && ConfigFile::getKeyBool("SharedFile", "fetchAheadStart", true))
	{
		read(cms_startName);
		beginRecording(cms_startName);
		ms_starting = true;
	}
}

// ----------------------------------------------------------------------

void FetchAhead::fetch(char const * const listName)
{
	if (!ms_on || ms_fetchName == listName)
		return;

	endStart();
	cancel();
	read(listName);
}

// ----------------------------------------------------------------------

void FetchAheadNamespace::read(char const * const listName)
{
	ms_fetchName = listName;
	FILE * const file = fopen(listName, "rb");
	if (!file)
		return;
	char line[1024];
	while (static_cast<int>(ms_files.size()) < cms_maximumFiles && fgets(line, sizeof(line), file))
	{
		size_t const length = strcspn(line, "\r\n");
		bool const whole = line[length] != '\0';
		line[length] = '\0';
		// Older startup lists prefix each name with a numeric record marker.
		if (whole && length > 1 && length < 256 && (line[0] == '0' || line[0] == '1'))
			ms_files.push_back(line + 1);
	}
	fclose(file);
}

// ----------------------------------------------------------------------
// The start is over: its list is written, and what is left of the old one is not fetched any more.

void FetchAhead::endStart()
{
	if (!ms_starting)
		return;
	ms_starting = false;
	ms_recording = false;
	cancel();
	write();
}

// ----------------------------------------------------------------------
// While the client starts there are no frames: every file the game thread opens asks for the next ones.

void FetchAhead::updateStart()
{
	if (Os::isMainThread())
		update();
}

// ----------------------------------------------------------------------

void FetchAhead::cancel()
{
	ms_fetchName.clear();
	ms_files.clear();
	ms_next = 0;
	ms_pass = 0;
	ms_refusals = 0;
}

// ----------------------------------------------------------------------

void FetchAhead::update()
{
	for (int i = 0; i < cms_filesPerFrame && !ms_files.empty(); ++i)
	{
		if (ms_next == ms_files.size())
		{
			ms_next = 0;
			if (++ms_pass == cms_passes)
			{
				ms_files.clear();
				return;
			}
			return; // what is on its way may arrive first
		}

		std::string const &entry = ms_files[ms_next];
		if (TreeFile::prefetch(entry.c_str()) < 0 && ++ms_refusals < cms_maximumRefusals)
			return; // enough is on its way
		ms_refusals = 0;
		++ms_next;
	}
}

// ----------------------------------------------------------------------

void FetchAhead::beginRecording(char const * const listName)
{
	if (!ms_on)
		return;

	endStart();
	ms_mutex.enter();
		ms_recordName = listName;
		ms_recorded[0].clear();
		ms_recorded[1].clear();
		ms_known.clear();
	ms_mutex.leave();
	ms_recording = true;
}

// ----------------------------------------------------------------------

void FetchAhead::note(char const * const fileName, int const storedBytes)
{
	Recorded recorded;
	recorded.entry = fileName;
	// a larger file reaches into two blocks that hold nothing else of use; small neighbours share theirs
	recorded.bytes = static_cast<int64>(storedBytes) + (storedBytes >= cms_blockBytes ? cms_blockBytes : 0);
	int const reader = Os::isMainThread() ? 0 : 1;

	ms_mutex.enter();
		if (static_cast<int>(ms_recorded[reader].size()) < cms_maximumFiles && ms_known.insert(recorded.entry).second)
			ms_recorded[reader].push_back(recorded);
	ms_mutex.leave();
}

// ----------------------------------------------------------------------
// What the game thread reads itself comes first, since the picture stands still for it; then the loader's, in its order.

void FetchAhead::endRecording()
{
	SmallFiles::start();
	ms_starting = false;
	ms_recording = false;
	cancel();
	write();
}

// ----------------------------------------------------------------------

void FetchAheadNamespace::write()
{
	ms_mutex.enter();
		std::string name;
		name.swap(ms_recordName);
		std::vector<Recorded> recorded[2];
		recorded[0].swap(ms_recorded[0]);
		recorded[1].swap(ms_recorded[1]);
		ms_known.clear();
	ms_mutex.leave();

	if (name.empty() || (recorded[0].empty() && recorded[1].empty()))
		return;
	FILE * const file = fopen(name.c_str(), "wb");
	if (!file)
		return;
	int64 bytes = 0;
	int files = 0;
	for (int reader = 0; reader < 2; ++reader)
	{
		for (size_t i = 0; i < recorded[reader].size() && files < cms_maximumFiles; ++i)
		{
			if (bytes + recorded[reader][i].bytes > ms_limit)
				continue; // a smaller one may still fit
			bytes += recorded[reader][i].bytes;
			++files;
			fprintf(file, "0%s\n", recorded[reader][i].entry.c_str());
		}
	}
	fclose(file);
}

#endif
// ======================================================================
