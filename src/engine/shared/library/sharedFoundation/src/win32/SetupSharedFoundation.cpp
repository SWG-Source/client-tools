// ======================================================================
//
// SetupSharedFoundation.cpp
// copyright 1998 Bootprint Entertainment
// copyright 2001 Sony Online Entertainment
//
// ======================================================================

#include "sharedFoundation/FirstSharedFoundation.h"
#include "sharedFoundation/SetupSharedFoundation.h"

#include "sharedDebug/DebugMonitor.h"
#include "sharedDebug/InstallTimer.h"
#include "sharedDebug/Profiler.h"

#include "sharedFoundation/ApplicationVersion.h"
#include "sharedFoundation/Clock.h"
#include "sharedFoundation/CommandLine.h"
#include "sharedFoundation/ConfigFile.h"
#include "sharedFoundation/ConfigSharedFoundation.h"
#include "sharedFoundation/CrashReportInformation.h"
#include "sharedFoundation/CrcLowerString.h"
#include "sharedFoundation/ExitChain.h"
#include "sharedFoundation/Os.h"
#include "sharedFoundation/Production.h"
#include "sharedFoundation/RegistryKey.h"
#include "sharedFoundation/StaticCallbackEntry.h"
#include "sharedFoundation/MemoryBlockManager.h"
#include "sharedFoundation/Watcher.h"
#include "sharedLog/TailFileLogObserver.h"

#include <eh.h>
#include <cstdio>
#include "CrashSummary.h"

// ======================================================================

namespace FatalNamespace
{
	extern char ms_buffer[32 * 1024];
}

namespace SetupSharedFoundationNamespace
{
	LONG __stdcall MyUnhandledExceptionFilter(LPEXCEPTION_POINTERS exceptionPointers);

	bool  ms_writeMiniDumps;
}

using namespace SetupSharedFoundationNamespace;

// ======================================================================

// Symbol lookup is optional. Always retain the module offsets if symbols are unavailable.
static void appendCrashFrame(char *report, size_t size, ULONG_PTR pc, int index)
{
	char location[MAX_PATH + 32];
	CrashSummary::location(location, sizeof(location), pc);
	char file[1024] = {};
	char lib[1024] = {};
	int line = 0;
	char source[MAX_PATH + 32] = {};
	if (DebugHelp::lookupAddress(pc, lib, file, sizeof(file) - 1, line) && line > 0)
		_snprintf_s(source, sizeof(source), _TRUNCATE, " (%s:%d)", CrashSummary::baseName(file), line);
	size_t const used = strlen(report);
	_snprintf_s(report + used, size - used, _TRUNCATE, "  #%02d %s%s\n", index, location, source);
}

static void appendCrashStack(char *report, size_t size, LPEXCEPTION_POINTERS pointers)
{
	__try
	{
		appendCrashFrame(report, size, reinterpret_cast<ULONG_PTR>(pointers->ExceptionRecord->ExceptionAddress), 0);
		ULONG_PTR addresses[11];
		int const count = DebugHelp::getExceptionCallStack(pointers, addresses, 11);
		for (int i = 0; i < count; ++i)
			appendCrashFrame(report, size, addresses[i], i + 1);
	}
	__except (EXCEPTION_EXECUTE_HANDLER)
	{
		// A damaged stack or unavailable symbol engine must not lose the original fault.
	}
}

LONG __stdcall SetupSharedFoundationNamespace::MyUnhandledExceptionFilter(LPEXCEPTION_POINTERS exceptionPointers)
{
	static volatile LONG entered = 0;
	if (InterlockedExchange(&entered, 1))
		return EXCEPTION_CONTINUE_SEARCH;

	// Write the dump first. Do not use the game's allocator or its time conversion lock here.
	SYSTEMTIME utc;
	GetSystemTime(&utc);
	static char prefix[480];
	static char fileName[512];
	static char report[16384];
	char const *program = Os::getShortProgramName();
	char const *version = ApplicationVersion::getInternalVersion();
	_snprintf_s(prefix, sizeof(prefix), _TRUNCATE, "%s-%s-%04u%02u%02u%02u%02u%02u",
		program, version, utc.wYear, utc.wMonth, utc.wDay, utc.wHour, utc.wMinute, utc.wSecond);

	char const *dumpStatus = "disabled";
	if (ms_writeMiniDumps)
	{
		_snprintf_s(fileName, sizeof(fileName), _TRUNCATE, "%s.mdmp", prefix);
		dumpStatus = DebugHelp::writeMiniDump(fileName, exceptionPointers) ? fileName : "write failed";
	}

	EXCEPTION_RECORD const &record = *exceptionPointers->ExceptionRecord;
	CrashSummary::format(report, sizeof(report), record, program, version, utc, dumpStatus);
	if (record.ExceptionCode == EXCEPTION_BREAKPOINT && FatalNamespace::ms_buffer[0])
	{
		// Retain the original engine fatal message before any secondary reporting runs.
		strncat_s(report, sizeof(report), FatalNamespace::ms_buffer, 4096);
	}
	if (record.ExceptionCode != EXCEPTION_STACK_OVERFLOW)
		appendCrashStack(report, sizeof(report), exceptionPointers);

	OutputDebugStringA(report);
	IGNORE_RETURN(Os::copyTextToClipboard(report));

	if (ms_writeMiniDumps)
	{
		_snprintf_s(fileName, sizeof(fileName), _TRUNCATE, "%s.txt", prefix);
		HANDLE const file = CreateFileA(fileName, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_ARCHIVE, NULL);
		if (file != INVALID_HANDLE_VALUE)
		{
			DWORD written;
			WriteFile(file, report, static_cast<DWORD>(strlen(report)), &written, NULL);
			for (int i = 0; ; ++i)
			{
				char const *entry = CrashReportInformation::getEntry(i);
				if (!entry)
					break;
				WriteFile(file, entry, static_cast<DWORD>(strlen(entry)), &written, NULL);
			}
			CloseHandle(file);
		}
		_snprintf_s(fileName, sizeof(fileName), _TRUNCATE, "%s.log", prefix);
		TailFileLogObserver::flushAllTailFileLogObservers(fileName);
	}

	// Calling Fatal here would capture the handler stack, overwrite the clipboard and break again.
	Os::returnFromAbort();
	REPORT(true, Report::RF_print | Report::RF_log | Report::RF_fatal, ("%s", report));
	ExitChain::fatal();
	REPORT(true, Report::RF_fatal | Report::RF_dialog, ("%s", report));
	Os::abort();
	return EXCEPTION_CONTINUE_SEARCH;
}

// ----------------------------------------------------------------------

static void setFatalVersionString()
{
	char buffer[256];
	sprintf(buffer, "%s: %s\n", Os::getShortProgramName(), ApplicationVersion::getInternalVersion());
	FatalSetVersionString(buffer);
}

// ======================================================================
// Install the engine
//
// Remarks:
//
//   The settings in the Data structure will determine which subsystems
//   get initialized.

void SetupSharedFoundation::install(const Data &data)
{
	InstallTimer const installTimer("SetupSharedFoundation::install");

	DEBUG_REPORT_LOG(true, ("SetupSharedFoundation::install: version %s\n", ApplicationVersion::getInternalVersion()));

	ms_writeMiniDumps = data.writeMiniDumps;
	SetUnhandledExceptionFilter(MyUnhandledExceptionFilter);

	// and get the command line stuff in quick so we can make decisions based on the command line settings
	CommandLine::install();

	// feed CommandLine with appropriate strings
	if (data.commandLine)
		CommandLine::absorbString(data.commandLine);
	if (data.argc)
		CommandLine::absorbStrings(const_cast<const char**>(data.argv+1), data.argc-1);

	// load the config file
	ConfigFile::install();
	if (data.configFile)
		IGNORE_RETURN(ConfigFile::loadFile(data.configFile));

	// get the post command-line text for the ConfigFile (key-value pairs)
	const char *configString = CommandLine::getPostCommandLineString();
	if (configString)
	{
		IGNORE_RETURN(ConfigFile::loadFromCommandLine(configString));
	}

	// @todo codereorg should this be here?
	MemoryManager::registerDebugFlags();
#if PRODUCTION == 0
	Profiler::registerDebugFlags();
#endif
	FatalInstall();

	// @todo move these, it's part of sharedDebug.  However, sharedDebug is installed before sharedFoundation, but these need the ConfigFile.  ugh.
#if PRODUCTION == 0
	DebugMonitor::install();
#endif
	SetWarningStrictFatal(ConfigFile::getKeyBool("SharedDebug", "strict", false));

	{
		ConfigSharedFoundation::Defaults defaults;
		defaults.frameRateLimit = data.frameRateLimit;
		defaults.minFrameRate = data.minFrameRate;
		defaults.demoMode       = data.demoMode;
		defaults.verboseWarnings = data.verboseWarnings;
		ConfigSharedFoundation::install(defaults);

		if (ConfigSharedFoundation::getCauseAccessViolation())
			static_cast<int*>(0)[0] = 0;
	}

	// @todo codereorg should this be here?
#ifdef _DEBUG
	MemoryManager::setReportAllocations (ConfigSharedFoundation::getMemoryManagerReportAllocations ());
#endif

	MemoryBlockManager::install (ConfigSharedFoundation::getMemoryBlockManagerDebugDumpOnRemove ());

	ExitChain::install();
	Report::install();
	Clock::install(data.clockUsesSleep, data.clockUsesRecalibrationThread);
	CrashReportInformation::install();
	RegistryKey::install(data.productRegistryKey);

	PersistentCrcString::install();
	CrcLowerString::install();

	WatchedByList::install();

	if (data.createWindow)
	{
		DEBUG_FATAL(data.useWindowHandle, ("exactly one of createWindow and useWindowHandle must be true"));
		Os::install(data.hInstance, data.windowName, data.windowNormalIcon, data.windowSmallIcon);
	}
	else
	{
		if (data.useWindowHandle)
			Os::install(data.windowHandle, data.processMessagePump);
		else
			Os::install();
	}

	StaticCallbackEntry::install();

	setFatalVersionString();
}

// ----------------------------------------------------------------------
// Call a function with appropriate exception handling
//
// Remarks:
//
//   If exception handling has been disabled in the config file, this routine
//   will call the callback without exception handling.

void SetupSharedFoundation::callbackWithExceptionHandling(
	void (*callback)(void)   // Routine to call with exception handling
	)
{
	callback();
}

// ----------------------------------------------------------------------
// Uninstall the engine
//
// Remarks:
//
//   This routine will properly uninstall the engine componenets that were
//   installed by SetupSharedFoundation::install().

void SetupSharedFoundation::remove(void)
{
	ExitChain::quit();

	if (!ConfigSharedFoundation::getDemoMode() && GetNumberOfWarnings())
		REPORT(true, Report::RF_print | Report::RF_log | Report::RF_dialog, ("%d warnings logged", GetNumberOfWarnings()));
}

// ======================================================================

SetupSharedFoundation::Data::Data(Defaults defaults)
{
	Zero(*this);

	switch (defaults)
	{
		case D_console: setupConsoleDefaults(); break;
		case D_game:    setupGameDefaults();    break;
		case D_mfc:     setupMfcDefaults();     break;
		default: DEBUG_FATAL(true, ("invalid enum value"));
	}
}

// ----------------------------------------------------------------------

void SetupSharedFoundation::Data::setupGameDefaults()
{
	createWindow                             = true;
	windowName                               = NULL;
	windowNormalIcon                         = NULL;
	windowSmallIcon                          = NULL;
	hInstance                                = NULL;
	useWindowHandle                          = false;
	processMessagePump                       = true;
	windowHandle                             = NULL;
	clockUsesSleep                           = false;
	clockUsesRecalibrationThread             = true;
	writeMiniDumps	                         = false;

	commandLine                              = NULL;
	argc                                     = 0;
	argv                                     = NULL;

	configFile                               = NULL;

	productRegistryKey                       = NULL;

	frameRateLimit                           = CONST_REAL(0);
	minFrameRate							 = CONST_REAL(0);

	lostFocusCallback                        = NULL;

	demoMode                                 = false;
	verboseWarnings                          = false;
}

// ----------------------------------------------------------------------

void SetupSharedFoundation::Data::setupConsoleDefaults()
{
	createWindow                             = false;
	windowName                               = NULL;
	windowNormalIcon                         = NULL;
	windowSmallIcon                          = NULL;
	hInstance                                = NULL;
	useWindowHandle                          = false;
	processMessagePump                       = true;
	windowHandle                             = NULL;
	clockUsesSleep                           = false;
	clockUsesRecalibrationThread             = false;
	writeMiniDumps	                         = false;

	commandLine                              = NULL;
	argc                                     = NULL;
	argv                                     = NULL;

	configFile                               = NULL;

	productRegistryKey                       = NULL;

	frameRateLimit                           = CONST_REAL(0);
	minFrameRate							 = CONST_REAL(0);

	lostFocusCallback                        = NULL;

	demoMode                                 = false;
	verboseWarnings                          = false;
}

// ----------------------------------------------------------------------

void SetupSharedFoundation::Data::setupMfcDefaults()
{
	createWindow                             = false;
	windowName                               = NULL;
	windowNormalIcon                         = NULL;
	windowSmallIcon                          = NULL;
	hInstance                                = NULL;
	useWindowHandle                          = false;
	processMessagePump                       = true;
	windowHandle                             = NULL;
	clockUsesSleep                           = false;
	clockUsesRecalibrationThread             = false;
	writeMiniDumps	                         = false;

	commandLine                              = NULL;
	argc                                     = 0;
	argv                                     = NULL;

	configFile                               = NULL;

	productRegistryKey                       = NULL;

	frameRateLimit                           = CONST_REAL(0);
	minFrameRate							 = CONST_REAL(0);

	demoMode                                 = false;
	verboseWarnings                          = false;
}

// ======================================================================
