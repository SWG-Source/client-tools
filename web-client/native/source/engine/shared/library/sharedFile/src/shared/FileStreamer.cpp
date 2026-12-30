// ======================================================================
//
// FileStreamer.cpp
// Portions copyright 1998 Bootprint Entertainment
// Portions copyright 2002 Sony Online Entertainment
// All Rights Reserved
//
// ======================================================================

#include "sharedFile/FirstSharedFile.h"
#include "sharedFile/FileStreamer.h"

#include "sharedFile/FileStreamerThread.h"
#include "sharedFile/OsFile.h"
#include "sharedFoundation/CrashReportInformation.h"
#include "sharedFoundation/ExitChain.h"
#include "sharedFoundation/Production.h"
#include "sharedFoundation/PerThreadData.h"
#include "sharedFoundation/MemoryBlockManager.h"
#include "sharedSynchronization/Gate.h"

#include <string>

#ifdef __EMSCRIPTEN__
#include "sharedFoundation/ConfigFile.h"
#include "sharedFoundation/Os.h"
#include <emscripten.h>
#include <pthread.h>
#include <stdlib.h>
#endif

// ======================================================================

bool FileStreamer::ms_installed;
bool FileStreamer::ms_useThread;	

// ======================================================================

namespace FileStreamerNamespace
{
	bool reportModDirectory(char const * const fileName ,char const * const directory, char const * const description);
}

using namespace FileStreamerNamespace;

#ifdef __EMSCRIPTEN__

namespace FileStreamerNamespace
{
	// The first call comes late enough to leave ordinary frames alone. In a long wait the calls have to follow quickly:
	// the server sends on only when it gets acknowledgements (at 250 ms it could send 39 KB/s, at 50 ms 207 KB/s).
	int const     cms_firstWaitServiceMilliseconds = 250;
	int const     cms_waitServiceMilliseconds = 50;
	void        (*ms_waitService)();
	pthread_t     ms_waitServiceThread;
	bool          ms_inWaitService;
	double        ms_nextWaitService;

	int const     cms_spanBytes = 512 * 1024;
	bool          ms_readPastQueue;

	int const                 cms_loggedReads = 256 * 1024;   // 8 MB, taken when the log is switched on
	pthread_mutex_t           ms_logMutex = PTHREAD_MUTEX_INITIALIZER;
	FileStreamer::LoggedRead *ms_log;
	int                       ms_logCount;
	int                       ms_logLost;
	int                       ms_logOn;

	void logRead(double const start, int const archive, int const offset, int const bytes)
	{
		FileStreamer::LoggedRead entry = { start, static_cast<float>(emscripten_get_now() - start), archive, offset, bytes, Os::isMainThread() ? 1 : 0, 0 };
		pthread_mutex_lock(&ms_logMutex);
			if (ms_logOn && ms_logCount < cms_loggedReads)
				ms_log[ms_logCount++] = entry;
			else
				++ms_logLost;
		pthread_mutex_unlock(&ms_logMutex);
	}

	// The function is published last and read first, so other threads see its thread. The rest belongs to that thread alone.
	bool hasWaitService()
	{
		return __atomic_load_n(&ms_waitService, __ATOMIC_ACQUIRE) && pthread_equal(ms_waitServiceThread, pthread_self()) && !ms_inWaitService;
	}
}

// ----------------------------------------------------------------------
/**
 * May be set once, and taken away with NULL by the same thread.
 */

void FileStreamer::setWaitService(void (*waitService)())
{
	if (waitService)
	{
		ms_waitServiceThread = pthread_self();
		waitServiced();
	}
	__atomic_store_n(&ms_waitService, waitService, __ATOMIC_RELEASE);
}

// ----------------------------------------------------------------------
// 1 starts a new log, 0 stops it, anything else asks. Returns the number of reads in it.

extern "C" EMSCRIPTEN_KEEPALIVE int swg_read_log(int const on)
{
	pthread_mutex_lock(&ms_logMutex);
		if (on == 1)
		{
			if (!ms_log)
				ms_log = static_cast<FileStreamer::LoggedRead *>(malloc(sizeof(FileStreamer::LoggedRead) * cms_loggedReads));
			ms_logCount = 0;
			ms_logLost = 0;
		}
		if (on == 0 || on == 1)
			__atomic_store_n(&ms_logOn, on && ms_log ? 1 : 0, __ATOMIC_RELAXED);
		int const count = ms_logCount;
	pthread_mutex_unlock(&ms_logMutex);
	return count;
}

// The reads, 32 bytes each. Entries below the count that swg_read_log returned do not change any more until the next start.
extern "C" EMSCRIPTEN_KEEPALIVE void const *swg_read_log_entries() { return ms_log; }
extern "C" EMSCRIPTEN_KEEPALIVE int swg_read_log_lost() { return ms_logLost; }

// ----------------------------------------------------------------------

void FileStreamer::serviceWait()
{
	if (!hasWaitService() || emscripten_get_now() < ms_nextWaitService)
		return;

	ms_inWaitService = true;
	(*ms_waitService)();
	ms_inWaitService = false;
	ms_nextWaitService = emscripten_get_now() + cms_waitServiceMilliseconds;
}

// ----------------------------------------------------------------------

void FileStreamer::waitServiced()
{
	ms_nextWaitService = emscripten_get_now() + cms_firstWaitServiceMilliseconds;
}

#endif

// ======================================================================
// Install the FileStreamer

void FileStreamer::install(bool useThread)
{
	DEBUG_FATAL(ms_installed, ("FileStreamer::install already installed"));
	ms_installed = true;
	ms_useThread = useThread;
#ifdef __EMSCRIPTEN__
	ms_readPastQueue = ConfigFile::getKeyBool("SharedFile", "readPastQueue", true);
	OsFile::setReadPastQueue(ms_readPastQueue);
	if (ConfigFile::getKeyBool("SharedFile", "archiveReader", true))
		OsFile::startReader();
	if (ConfigFile::getKeyBool("SharedFile", "readLog", false))
		swg_read_log(1);
#endif
	File::install(ms_useThread);

	if (ms_useThread)
		FileStreamerThread::install();

	ExitChain::add(FileStreamer::remove, "FileStreamer::remove", 0, true);
}

// ----------------------------------------------------------------------
/**
 * Remove the FileStreamer subsystem.
 * 
 * This function will fatal if it has to wait more than MaxTimeToWait
 * for the file streamer thread to shut down.
 */

void FileStreamer::remove(void)
{
	DEBUG_FATAL(!ms_installed, ("FileStreamer::remove not installed"));
	ms_installed = false;
}

// ----------------------------------------------------------------------
/**
 * Check if a file exists.
 * 
 * This routine does not indicate that the file is actually readable by
 * the process.
 * 
 * @param fileName  File name to check existence of
 * @return True if the file exists, otherwise false.
 */

bool FileStreamer::exists(const char *fileName)
{
	return OsFile::exists(fileName);
}

// ----------------------------------------------------------------------
/**
 * Check if a file exists.
 * 
 * This routine does not indicate that the file is actually readable by
 * the process.
 * 
 * @param fileName  File name to check existence of
 * @return True if the file exists, otherwise false.
 */

int FileStreamer::getFileSize(const char *fileName)
{
	return OsFile::getFileSize(fileName);
}

// ----------------------------------------------------------------------
/**
 * Open a file.
 * 
 * @param fileName  [In]  File name to open
 * @param handle  [Out] Handle to the opened file
 * @return True if the file was successfully opened, otherwise false.
 */

FileStreamer::File *FileStreamer::open(const char *fileName, bool randomAccess)
{
	DEBUG_FATAL(!ms_installed, ("not installed"));
	DEBUG_FATAL(!fileName, ("file name null"));

	OsFile *osFile = OsFile::open(fileName, randomAccess);
	if (!osFile)
		return NULL;

#if PRODUCTION
	// Stop checking the fileName if one of these returns true
	reportModDirectory(fileName, "ui/", "UI") ||
	reportModDirectory(fileName, "texture/", "Texture") ||
	reportModDirectory(fileName, "effect/", "Effect") ||
	reportModDirectory(fileName, "appearance/", "Appearance") ||
	reportModDirectory(fileName, "music/", "Music") ||
	reportModDirectory(fileName, "sound/", "Sound") ||
	reportModDirectory(fileName, "camera/", "Camera") ||
	reportModDirectory(fileName, "shader/", "Shader");
#endif

	// return the opened file
	return new FileStreamer::File(osFile);
}

// ======================================================================

MemoryBlockManager  *FileStreamer::File::ms_memoryBlockManager;
bool                              FileStreamer::File::ms_useThread;

// ======================================================================

void FileStreamer::File::install(bool useThread)
{
	ms_memoryBlockManager = new MemoryBlockManager("FileStreamer::File::memoryBlockManager", true, sizeof(FileStreamer::File), 0, 0, 0);
	ExitChain::add(&remove, "FileStreamer::File");
	ms_useThread = useThread;
}

// ----------------------------------------------------------------------

void FileStreamer::File::remove()
{
	delete ms_memoryBlockManager;
	ms_memoryBlockManager = NULL;
}

// ----------------------------------------------------------------------

void *FileStreamer::File::operator new(size_t size)
{
	UNREF(size);
	NOT_NULL (ms_memoryBlockManager);
	DEBUG_FATAL(size != sizeof(FileStreamer::File), ("incorrect File size"));
	DEBUG_FATAL(size != static_cast<size_t> (ms_memoryBlockManager->getElementSize()), ("installed with bad size"));
	return ms_memoryBlockManager->allocate();
}

// ----------------------------------------------------------------------

void FileStreamer::File::operator delete(void *pointer)
{
	NOT_NULL (ms_memoryBlockManager);
	ms_memoryBlockManager->free(pointer);
}

// ----------------------------------------------------------------------

FileStreamer::File::File(OsFile *osFile)
:
	m_osFile(osFile),
	m_offset(0)
{
}

// ----------------------------------------------------------------------

FileStreamer::File::~File()
{
	close();
}

// ----------------------------------------------------------------------

bool FileStreamer::File::isOpen() const
{
	return m_osFile != NULL;
}

// ----------------------------------------------------------------------

int FileStreamer::File::length() const
{
	DEBUG_FATAL(!isOpen(), ("file is not open"));
	return m_osFile->length();
}

// ----------------------------------------------------------------------

int FileStreamer::File::read(int offset, void *destinationBuffer, int numberOfBytes, AbstractFile::PriorityType priority)
{
	DEBUG_FATAL(!isOpen(), ("file is not open"));

#ifdef __EMSCRIPTEN__
	double const start = __atomic_load_n(&ms_logOn, __ATOMIC_RELAXED) ? emscripten_get_now() : 0.0;
	int bytesRead = -1;

	// The picture stands still while the game thread waits. The queue would let it wait for the loader's reads as well:
	// one of up to 512 KB is under way there, and other threads' requests may stand before this one.
	if (ms_readPastQueue && Os::isMainThread())
	{
		if (numberOfBytes > cms_spanBytes)
			IGNORE_RETURN(m_osFile->prefetch(offset, numberOfBytes));
		int done = 0;
		do
		{
			int const wanted = std::min(numberOfBytes - done, cms_spanBytes);
			bytesRead = m_osFile->readAt(offset + done, static_cast<byte *>(destinationBuffer) + done, wanted, &serviceWait);
			if (bytesRead < 0)
				break;
			done += bytesRead;
			serviceWait();
			if (bytesRead < wanted)
				break;
		}
		while (done < numberOfBytes);
		if (bytesRead >= 0)
			bytesRead = done;
	}
	if (bytesRead < 0)
		bytesRead = readQueued(offset, destinationBuffer, numberOfBytes, priority);

	if (start > 0.0 && getArchive() >= 0)
		logRead(start, getArchive(), offset, bytesRead);
	return bytesRead;
}

// ----------------------------------------------------------------------

int FileStreamer::File::readQueued(int offset, void *destinationBuffer, int numberOfBytes, AbstractFile::PriorityType priority)
{
#endif

	if (!ms_useThread)
	{
		m_osFile->seek(offset);
		return m_osFile->read(destinationBuffer, numberOfBytes);
	}

	int returnValue = -1;

	Gate *gate = PerThreadData::getFileStreamerReadGate();

	// build the request
	FileStreamerThread::Request *newRequest = new FileStreamerThread::Request;
	newRequest->type           = FileStreamerThread::Request::Read;
	newRequest->osFile         = m_osFile;
	newRequest->buffer         = destinationBuffer;
	newRequest->offset         = offset;
	newRequest->bytesToBeRead  = numberOfBytes;
	newRequest->bytesRead      = 0;
	newRequest->gate           = gate;
	newRequest->priority       = priority;
	newRequest->returnValue    = &returnValue;

	// submit the request
	FileStreamerThread::submitRequest(newRequest);

	// wait for the request to complete
#ifdef __EMSCRIPTEN__
	if (hasWaitService())
	{
		while (!gate->wait(cms_waitServiceMilliseconds))
			serviceWait();
	}
	else
#endif
	gate->wait();
	gate->close();
#ifdef __EMSCRIPTEN__
	serviceWait(); // many short reads in a row
#endif

	DEBUG_FATAL(returnValue < 0, ("failed to set the return value"));
	return returnValue;
}

// ----------------------------------------------------------------------

#ifdef __EMSCRIPTEN__
/**
 * Somebody will read these bytes soon: have them fetched beside the reads that run now.
 *
 * @return False if too much is on its way already. Nothing is lost then: read as usual, or offer it again later.
 */

bool FileStreamer::File::prefetch(int offset, int numberOfBytes) const
{
	return isOpen() && m_osFile->prefetch(offset, numberOfBytes);
}

// ----------------------------------------------------------------------

int FileStreamer::File::getArchive() const
{
	return isOpen() ? m_osFile->getArchive() : -1;
}

// ----------------------------------------------------------------------

#endif
void FileStreamer::File::close()
{
	if (isOpen())
	{
		delete m_osFile;
		m_osFile = NULL;
	}
}

// ======================================================================

bool FileStreamerNamespace::reportModDirectory(char const * const fileName ,char const * const directory, char const * const description) 
{
	if (strstr(fileName, directory))
	{
		DEBUG_REPORT_LOG(true, ("Loaded %s off filesystem: %s\n", description, fileName)); 
		CrashReportInformation::addStaticText("%s file: %s\n", description, fileName); 
		return true;
	}
	return false;
}

// ======================================================================
