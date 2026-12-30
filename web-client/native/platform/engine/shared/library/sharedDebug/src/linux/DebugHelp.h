// ======================================================================
//
// DebugHelp.h  (Emscripten platform layer for the WASM port)
//
// Same interface as nextgen win32/DebugHelp.h (uint64 call-stack entries,
// loadSymbolsForDll, reportCallStack, writeMiniDump). The SWG Source Linux
// version (uint32 entries, two functions) does not match nextgen's callers.
//
// ======================================================================

#ifndef DEBUG_HELP_H
#define DEBUG_HELP_H

// ======================================================================

#include "../../../sharedFoundationTypes/include/public/sharedFoundationTypes/FoundationTypes.h"

// Win32 passes exception context to writeMiniDump; there is no equivalent
// here, so the type is declared opaque with the Win32 name.
struct _EXCEPTION_POINTERS;
typedef struct _EXCEPTION_POINTERS *PEXCEPTION_POINTERS;

// ======================================================================

class DebugHelp
{
public:

	static void install();
	static void remove();

	static bool loadSymbolsForDll(const char *name);

	static void getCallStack(uint64 *callStack, int sizeOfCallStack);
	static void reportCallStack(int const maxStackDepth = 4);
	static bool lookupAddress(uint64 address, char *libName, char *fileName, int fileNameLength, int &line);

	static bool writeMiniDump(char const *miniDumpFileName=0, PEXCEPTION_POINTERS exceptionPointers=0);
};

// ======================================================================

#endif
