// debughelp_test: com-tu-diff-ea4effddd0ef, sharedDebug DebugHelp.
// Native x64 (sharedDebug/src/win32/DebugHelp.cpp) walks the stack with dbghelp StackWalk64 and resolves
// file/line through SymGetLineFromAddr64. The wasm64 unit (src/linux/DebugHelp.cpp) walks with Emscripten's stack
// trace library. This checks the contract every caller relies on (Fatal.cpp, CallStack.cpp, CallStackCollector.cpp,
// MemoryManager.cpp, RenderWorld.cpp, SetupSharedFoundation.cpp):
//   getCallStack: zero-fills the whole array first, then entry 0 is inside getCallStack and entry 1 is its caller;
//                 entries past the real depth stay 0; a size of 0 writes nothing.
//   lookupAddress: false for a release build without symbols. The shipped native client has no SwgClient_r.pdb next to
//                 the exe, so SymGetLineFromAddr64 fails and callers print "unknown(0x...)"; the wasm release has no
//                 source map, so emscripten_pc_get_file returns null. Same result.
//   reportCallStack: logs and returns (no crash) with no symbols.
//   writeMiniDump: true; the crash path continues (native writes a .mdmp; the browser has no minidump format, the
//                 stack goes to the log instead).
#include "sharedFoundation/FirstSharedFoundation.h"
#include "sharedDebug/DebugHelp.h"
#include <cstdio>
#include <cstring>

namespace
{
	int fails, checks;
	void check(bool ok, char const *what)
	{
		++checks;
		if (!ok) { ++fails; std::printf("FAIL %s\n", what); }
		else std::printf("ok   %s\n", what);
	}

	uint64 s_a[8], s_b[8];

	__attribute__((noinline)) void walkA() { DebugHelp::getCallStack(s_a, 8); }
	__attribute__((noinline)) void walkB() { DebugHelp::getCallStack(s_b, 8); }
	__attribute__((noinline)) void deeper(int n, uint64 *out, int size)
	{
		if (n > 0) { deeper(n - 1, out, size); return; }
		DebugHelp::getCallStack(out, size);
	}
}

int main()
{
	DebugHelp::install();

	// Zero-fill, then real frames.
	for (int i = 0; i < 8; ++i) s_a[i] = s_b[i] = 0xdeadbeefull;
	walkA();
	walkB();
	check(s_a[0] != 0 && s_a[1] != 0, "getCallStack: entry 0 (inside getCallStack) and entry 1 (caller) are set");
	check(s_a[0] == s_b[0], "getCallStack: entry 0 is a location in getCallStack");
	check(s_a[1] != s_b[1], "getCallStack: entry 1 is the caller (walkA and walkB differ)");
	bool noPoison = true;
	for (int i = 0; i < 8; ++i) noPoison = noPoison && s_a[i] != 0xdeadbeefull;
	check(noPoison, "getCallStack: every entry is written (frames or zero-fill)");

	// Entries past the real depth stay zero: ask for far more frames than exist.
	static uint64 big[512];
	for (int i = 0; i < 512; ++i) big[i] = 0x1234ull;
	deeper(3, big, 512);
	int depth = 0;
	while (depth < 512 && big[depth]) ++depth;
	bool tailZero = true;
	for (int i = depth; i < 512; ++i) tailZero = tailZero && big[i] == 0;
	check(depth >= 6 && depth < 512, "getCallStack: depth covers getCallStack + 4 deeper() frames + main");
	check(tailZero, "getCallStack: entries past the real depth are 0 (native zero-fill)");

	// A truncated walk keeps the innermost frames.
	uint64 two[2] = { 7, 7 };
	deeper(2, two, 2);
	check(two[0] != 0 && two[1] != 0 && two[0] != 7 && two[1] != 7, "getCallStack(size 2): innermost two frames");

	// size 0 writes nothing.
	uint64 guard = 0x55ull;
	DebugHelp::getCallStack(&guard, 0);
	check(guard == 0x55ull, "getCallStack(size 0) writes nothing");

	// Release build without symbols: lookups fail like the native exe without its pdb.
	char lib[256] = "", file[256] = "unchanged";
	int line = -1;
	check(!DebugHelp::lookupAddress(s_a[1], lib, file, sizeof(file), line), "lookupAddress: false without symbols (native release: no pdb)");
	check(std::strcmp(file, "unchanged") == 0 && line == -1, "lookupAddress: outputs untouched on failure (native returns before strncpy)");
	check(!DebugHelp::lookupAddress(0, lib, file, sizeof(file), line), "lookupAddress(0): false");

	// No separately loaded modules (Graphics.cpp ignores the result).
	check(!DebugHelp::loadSymbolsForDll("gl07_r.dll"), "loadSymbolsForDll: false (one wasm module; caller ignores the return)");

	DebugHelp::reportCallStack(4);
	check(true, "reportCallStack(4) returns without symbols");
	check(DebugHelp::writeMiniDump("debughelp_test.mdmp", 0), "writeMiniDump: true, crash path continues");

	DebugHelp::remove();
	std::printf("debughelp_test: %d checks, %d failures\n", checks, fails);
	return fails ? 1 : 0;
}
