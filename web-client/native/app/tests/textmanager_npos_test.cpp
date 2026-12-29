// textmanager_npos_test: TextManager::filterText on wasm64.
// Native x64 STLport (MSVC config, _STLP_STATIC_CONST_INIT_BUG) has enum { npos = -1 }, so the upstream
// `static_cast<unsigned>(startIndex) == Unicode::String::npos` tests are true for startIndex -1. On wasm64 (size_t npos
// 2^64-1) they were never true: filterText called checkText(-1, n) -> substr out_of_range -> STLport puts+abort, the
// crash seen on the first persistent (mail) message after "Now connecting to the Galaxy". Links the patched
// TextManager.cpp (patches/ layer). No cuss words are installed, so every result must equal its input; an abort fails.
// R3-LINK: ${SWG_PORT_ROOT}/patches/engine/shared/library/sharedGame/src/shared/core/TextManager.cpp ${SWG_PORT_ROOT}/build/current64/unicode.a -sERROR_ON_UNDEFINED_SYMBOLS=0 -Wl,--unresolved-symbols=ignore-all
#include "sharedFoundation/FirstSharedFoundation.h"
#include "sharedGame/TextManager.h"
#include "UnicodeUtils.h"
#include <cstdio>
#include <string>

int main()
{
	int fail = 0;
	// The native comparison value: a 32-bit unsigned -1 equals npos natively (enum npos = -1).
	unsigned const minusOne = static_cast<unsigned>(-1);
	bool const native = (minusOne == static_cast<unsigned int>(Unicode::String::npos));
	if (!native) { std::printf("FAIL native npos value\n"); ++fail; }
	char const *const cases[] = {"Hello world", " leading space", "trailing ", "a-b c", "x", "", "123 abc 456!", "  ", "mail: subject / body\n2nd line"};
	for (char const *c : cases)
	{
		Unicode::String const in(Unicode::narrowToWide(c));
		Unicode::String const out(TextManager::filterText(in));
		bool const ok = (out == in);
		std::printf("%s filterText(\"%s\")\n", ok ? "ok  " : "FAIL", c);
		if (!ok) ++fail;
	}
	std::printf("textmanager_npos_test: %s\n", fail ? "FAIL" : "PASS");
	return fail ? 1 : 0;
}
