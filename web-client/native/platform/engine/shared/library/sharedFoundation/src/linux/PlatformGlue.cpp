// ======================================================================
//
// PlatformGlue.cpp  (Emscripten platform layer for the WASM port)
//
// Win32/MSVC CRT semantics on POSIX/Emscripten. Each function states the
// Win32 behaviour it reproduces. Replaces the SWG Source Linux version,
// whose approximations differ from Win32 (see NOTES.md).
//
// ======================================================================

#include "sharedFoundation/FirstSharedFoundation.h"
#include "sharedFoundation/PlatformGlue.h"

#include <ctype.h>
#include <string.h>
#include <time.h>
#include <stdlib.h>

// The MSVC CRT names (_stricmp, _itoa, _vsnprintf, _snprintf, ...) moved to
// WasmCrt.cpp with C linkage, as the CRT (2026-12-21).

// ======================================================================
// SWG helper (not Win32): true for an existing regular file.

BOOL FileExists(const char *fileName)
{
	struct stat info;
	return (stat(fileName, &info) == 0 && S_ISREG(info.st_mode)) ? TRUE : FALSE;
}

// The kernel32 file/time/error functions and MessageBox that used to be here
// are in the Win32 emulation layer (sharedFoundation/src/linux/Win32Kernel.cpp).

// ======================================================================
// Command line: SWG Source helper, unchanged.

char *ConvertCommandLine(int argc, char ** argv)
{
	static char buffer[2048];

	int totalSize=0;
	for (int i=0; i<argc; ++i)
	{
		totalSize+=strlen(argv[i])+1;
	}

	if(totalSize>1023)
	{
		int argIndex = 0;
		fprintf(stderr, "Exceeded command line args length of %d. Total size is %d\n", static_cast<int>(sizeof(buffer)), totalSize);
		for(argIndex = 0; argIndex < argc; ++argIndex)
		{
			fprintf(stderr, "argv[%d]=\"%s\"\n", argIndex, argv[argIndex]);
		}
		FATAL(true,("Command line exceeds maximum length."));
	}

	buffer[0]='\0';

	for (int i=0; i<argc; ++i)
	{
		strcat(buffer,argv[i]);
		if (i!=argc-1)
			{
				strcat(buffer," ");
			}
	}

	return buffer;
}

// ======================================================================
