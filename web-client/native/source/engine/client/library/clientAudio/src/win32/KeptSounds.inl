// ============================================================================
//
// KeptSounds.inl: included by Audio.cpp
//
// ============================================================================

#include "KeptSounds.h"

#ifdef SWG_MINIAUDIO

#include "sharedFile/SmallFiles.h"
#include "sharedFile/TreeFile.h"
#include "sharedSynchronization/Mutex.h"

#include <ctype.h>
#include <list>
#include <map>
#include <set>
#include <string>
#include <string.h>

#include <emscripten.h>

// ============================================================================

namespace KeptSoundsNamespace
{
	struct KeptFile
	{
		unsigned char *data;
		int            bytes;
		int            used;    // the highest was used last
	};

	typedef std::map<std::string, KeptFile> KeptFiles;

	int const              s_keptLargestFile = 512 * 1024;
	int const              s_keptMostNames = 1024;

	int                    s_keptLimit = 0;
	Mutex *                s_keptMutex = NULL;      // for all that follows
	KeptFiles              s_keptFiles;
	int                    s_keptBytes = 0;
	int                    s_keptUsed = 0;
	std::list<std::string> s_keptNames;             // to do
	std::set<std::string>  s_keptSeen;              // since there was last nothing to do
	int                    s_keptReads = 0;
	int                    s_keptReadBytes = 0;
	int                    s_keptServed = 0;

	std::string normalize(char const *name, size_t length);
	bool        endsWith(std::string const &name, char const *ending);
	bool        isSample(std::string const &name);
	void        findNames(unsigned char const *data, int bytes, std::list<std::string> &names);
	void        keep(std::string const &name, unsigned char *data, int bytes);
}

using namespace KeptSoundsNamespace;

// ----------------------------------------------------------------------------

std::string KeptSoundsNamespace::normalize(char const * const name, size_t const length)
{
	std::string result(name, length);
	for (size_t i = 0; i < length; ++i)
		result[i] = (result[i] == '\\') ? '/' : static_cast<char>(tolower(static_cast<unsigned char>(result[i])));
	return result;
}

// ----------------------------------------------------------------------------

bool KeptSoundsNamespace::endsWith(std::string const &name, char const * const ending)
{
	size_t const length = strlen(ending);
	return name.size() > length && name.compare(name.size() - length, length, ending) == 0;
}

// ----------------------------------------------------------------------------

bool KeptSoundsNamespace::isSample(std::string const &name)
{
	return endsWith(name, ".wav") || endsWith(name, ".mp3");
}

// ----------------------------------------------------------------------------
// The names stand in the files as zero-terminated text with their folder. Particles (.prt) are left out.

void KeptSoundsNamespace::findNames(unsigned char const * const data, int const bytes, std::list<std::string> &names)
{
	int begin = 0;
	for (int i = 0; i <= bytes; ++i)
	{
		bool const part = (i < bytes) && (isalnum(data[i]) || data[i] == '_' || data[i] == '-' || data[i] == '.' || data[i] == '/' || data[i] == '\\');
		if (part)
			continue;

		if (i < bytes && data[i] == 0 && i - begin > 8 && i - begin < 200)
		{
			std::string const name = normalize(reinterpret_cast<char const *>(data + begin), static_cast<size_t>(i - begin));

			// A tag or number before the text may look like a part of it

			static char const * const folders[] = { "clienteffect/", "sound/", "sample/", "voice/" };
			size_t start = std::string::npos;
			for (size_t f = 0; f < sizeof(folders) / sizeof(folders[0]); ++f)
			{
				size_t const at = name.find(folders[f]);
				if (at < start)
					start = at;
			}

			if (start != std::string::npos && (isSample(name) || endsWith(name, ".snd") || endsWith(name, ".cef")))
				names.push_back(name.substr(start));
		}

		begin = i + 1;
	}
}

// ----------------------------------------------------------------------------
// The mutex is held.

void KeptSoundsNamespace::keep(std::string const &name, unsigned char * const data, int const bytes)
{
	while (!s_keptFiles.empty() && s_keptBytes + bytes > s_keptLimit)
	{
		KeptFiles::iterator oldest = s_keptFiles.begin();
		for (KeptFiles::iterator it = s_keptFiles.begin(); it != s_keptFiles.end(); ++it)
			if (it->second.used < oldest->second.used)
				oldest = it;
		s_keptBytes -= oldest->second.bytes;
		delete [] oldest->second.data;
		s_keptFiles.erase(oldest);
	}

	KeptFile file;
	file.data = data;
	file.bytes = bytes;
	file.used = ++s_keptUsed;
	s_keptFiles[name] = file;
	s_keptBytes += bytes;
}

// ============================================================================

void KeptSounds::install(int const megabytes)
{
	s_keptLimit = megabytes * 1024 * 1024;
	if (s_keptLimit > 0 && s_keptMutex == NULL)
		s_keptMutex = new Mutex;
}

// ----------------------------------------------------------------------------

void KeptSounds::remove()
{
	s_keptLimit = 0;
	for (KeptFiles::iterator it = s_keptFiles.begin(); it != s_keptFiles.end(); ++it)
		delete [] it->second.data;
	s_keptFiles.clear();
	s_keptNames.clear();
	s_keptSeen.clear();
	s_keptBytes = 0;
	delete s_keptMutex;
	s_keptMutex = NULL;
}

// ----------------------------------------------------------------------------

bool KeptSounds::add(char const * const fileName, bool const first)
{
	if (s_keptLimit <= 0 || fileName == NULL || *fileName == '\0')
		return false;

	std::string const name = normalize(fileName, strlen(fileName));
	s_keptMutex->enter();
	if (first)
		s_keptNames.push_front(name);
	else
		s_keptNames.push_back(name);
	s_keptSeen.erase(name);
	s_keptMutex->leave();
	return true;
}

// ----------------------------------------------------------------------------

bool KeptSounds::readNext()
{
	if (s_keptMutex == NULL)
		return false;

	std::string name;
	bool kept = false;
	std::list<std::string> names;

	s_keptMutex->enter();
	while (name.empty() && !s_keptNames.empty())
	{
		name = s_keptNames.front();
		s_keptNames.pop_front();
		if (!s_keptSeen.insert(name).second)
			name.erase();
	}
	if (name.empty())
	{
		s_keptSeen.clear();
	}
	else
	{
		KeptFiles::iterator const it = s_keptFiles.find(name);
		if (it != s_keptFiles.end())
		{
			kept = true;
			it->second.used = ++s_keptUsed;
			if (!isSample(name))
				findNames(it->second.data, it->second.bytes, names);
		}
	}
	s_keptMutex->leave();

	if (name.empty())
		return false;

	// A sample that is in memory anyway takes no request

	if (!kept && !(isSample(name) && SmallFiles::isInMemory(name.c_str())))
	{
		unsigned char *data = NULL;
		int bytes = 0;
		int const size = TreeFile::getFileSize(name.c_str());

		if (size > 0 && size <= s_keptLargestFile && size <= s_keptLimit && !SmallFiles::readFile(name.c_str(), data, bytes))
		{
			AbstractFile * const file = TreeFile::open(name.c_str(), AbstractFile::PriorityLow, true);
			if (file != NULL)
			{
				bytes = file->length();
				data = file->readEntireFileAndClose();
				delete file;
			}
		}

		if (data != NULL)
		{
			if (!isSample(name))
				findNames(data, bytes, names);

			s_keptMutex->enter();
			++s_keptReads;
			s_keptReadBytes += bytes;
			keep(name, data, bytes);
			s_keptMutex->leave();
		}
	}

	if (!names.empty())
	{
		// Before the others, in their order

		s_keptMutex->enter();
		if (static_cast<int>(s_keptNames.size() + names.size()) <= s_keptMostNames)
			s_keptNames.splice(s_keptNames.begin(), names);
		s_keptMutex->leave();
	}

	return true;
}

// ----------------------------------------------------------------------------

bool KeptSounds::get(char const * const fileName, unsigned char *&data, int &bytes)
{
	if (s_keptMutex == NULL)
		return false;

	std::string const name = normalize(fileName, strlen(fileName));
	s_keptMutex->enter();
	KeptFiles::iterator const it = s_keptFiles.find(name);
	bool const found = (it != s_keptFiles.end());
	if (found)
	{
		bytes = it->second.bytes;
		data = new unsigned char[static_cast<size_t>(bytes)];
		memcpy(data, it->second.data, static_cast<size_t>(bytes));
		it->second.used = ++s_keptUsed;
		++s_keptServed;
	}
	s_keptMutex->leave();
	return found;
}

// ----------------------------------------------------------------------------
// Files read, their bytes, bytes kept, reads they answered.

extern "C" EMSCRIPTEN_KEEPALIVE void swg_kept_sounds_stats(double *out)
{
	out[0] = s_keptReads;
	out[1] = s_keptReadBytes;
	out[2] = s_keptBytes;
	out[3] = s_keptServed;
}

#endif
// ============================================================================
