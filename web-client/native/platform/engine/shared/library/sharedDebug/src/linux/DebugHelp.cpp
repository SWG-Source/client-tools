// ======================================================================
//
// DebugHelp.cpp  (Emscripten platform layer for the WASM port)
//
// Mirrors nextgen win32/DebugHelp.cpp, with the dbghelp.dll services
// replaced by Emscripten's stack-trace library:
//   StackWalk64                -> emscripten_stack_snapshot + emscripten_stack_unwind_buffer
//   SymGetLineFromAddr64       -> emscripten_pc_get_file / emscripten_pc_get_line
//                                 (real source lines need a source map, -gsource-map)
//   SymLoadModule64 for a DLL  -> nothing to load: one wasm module, returns false
//   MiniDumpWriteDump          -> logs the current call stack (emscripten_get_callstack)
// Call-stack entries are wasm code offsets, the Emscripten "program counter".
//
// ======================================================================

#include "sharedDebug/FirstSharedDebug.h"
#include "sharedDebug/DebugHelp.h"

#include <emscripten/emscripten.h>
#include <stdint.h>
#include <cstring>
#include <cstdio>
#include <alloca.h>

// Implemented in Emscripten's libstack_trace.js; there is no public header.
extern "C"
{
	uintptr_t   emscripten_stack_snapshot(void);
	uint32_t    emscripten_stack_unwind_buffer(uintptr_t pc, uintptr_t *buffer, uint32_t depth);
	const char *emscripten_pc_get_file(uintptr_t pc);
	int         emscripten_pc_get_line(uintptr_t pc);
}

// ======================================================================

namespace DebugHelpNamespace
{
	bool ms_installed;
}

using namespace DebugHelpNamespace;

// ======================================================================

void DebugHelp::install()
{
	DEBUG_FATAL(ms_installed, ("DebugHelp already installed"));
	ms_installed = true;
}

// ----------------------------------------------------------------------

void DebugHelp::remove()
{
	ms_installed = false;
}

// ----------------------------------------------------------------------

bool DebugHelp::loadSymbolsForDll(const char *name)
{
	UNREF(name);
	// There are no separately loaded modules to add symbols for.
	return false;
}

// ----------------------------------------------------------------------

void DebugHelp::getCallStack(uint64 *callStack, int sizeOfCallStack)
{
	{
		for (int i = 0; i < sizeOfCallStack; ++i)
			callStack[i] = 0;
	}

	if (sizeOfCallStack <= 0)
		return;

	// Like the Win32 walk, entry 0 is a location inside this function and
	// entry 1 is its caller.
	uintptr_t * const frames = static_cast<uintptr_t *>(alloca(static_cast<size_t>(sizeOfCallStack) * sizeof(uintptr_t)));
	uintptr_t const pc = emscripten_stack_snapshot();
	uint32_t const count = emscripten_stack_unwind_buffer(pc, frames, static_cast<uint32_t>(sizeOfCallStack));

	for (uint32_t i = 0; i < count; ++i)
		callStack[i] = static_cast<uint64>(frames[i]);
}

// ----------------------------------------------------------------------

void DebugHelp::reportCallStack(int const maxStackDepth)
{
	// look up the call stack information
	int const callStackOffset = 2;
	int const callStackSize = callStackOffset + maxStackDepth;
	uint64 * callStack = static_cast<uint64 *>(alloca((callStackOffset + maxStackDepth) * sizeof(uint64)));
	getCallStack(callStack, callStackOffset + maxStackDepth);

	// look up the caller's file and line
	if (callStack[callStackOffset])
	{
		char lib[4 * 1024] = { '\0' };
		char file[4 * 1024] = { '\0' };
		int line = 0;
		for (int i = callStackOffset; i < callStackSize; ++i)
		{
			if (callStack[i])
			{
				if (lookupAddress(callStack[i], lib, file, sizeof(file), line))
					REPORT_LOG(true, ("\t%s(%d) : caller %d\n", file, line, i-callStackOffset));
				else
					REPORT_LOG(true, ("\tunknown(0x%08llX) : caller %d\n", static_cast<unsigned long long>(callStack[i]), i-callStackOffset));
			}
		}
	}
}

// ----------------------------------------------------------------------

bool DebugHelp::lookupAddress(uint64 address, char *libName, char *fileName, int fileNameLength, int &line)
{
	UNREF(libName);

	uintptr_t const pc = static_cast<uintptr_t>(address);
	char const * const file = emscripten_pc_get_file(pc);
	if (!file)
		return false;

	// return the results
	strncpy(fileName, file, static_cast<uint>(fileNameLength));
	line = emscripten_pc_get_line(pc);
	return true;
}

// ----------------------------------------------------------------------

bool DebugHelp::writeMiniDump(char const *miniDumpFileName, PEXCEPTION_POINTERS exceptionPointers)
{
	UNREF(exceptionPointers);

	// No minidump format exists here; record the call stack in the log instead.
	int const flags = EM_LOG_C_STACK | EM_LOG_JS_STACK;
	int const size = emscripten_get_callstack(flags, 0, 0);
	if (size <= 0)
		return false;

	char * const buffer = static_cast<char *>(alloca(static_cast<size_t>(size)));
	IGNORE_RETURN(emscripten_get_callstack(flags, buffer, size));
	REPORT_LOG(true, ("DebugHelp::writeMiniDump(%s): call stack\n%s\n", miniDumpFileName ? miniDumpFileName : "<default>", buffer));
	return true;
}

// ======================================================================
