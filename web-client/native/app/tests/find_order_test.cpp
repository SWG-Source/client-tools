// find_order_test: FindFirstFile/FindNextFile order and attributes
// as NTFS. NTFS lists a directory in upcased-ordinal name order whatever order the names were created in; MEMFS
// readdir gives insertion order. Also FILE_ATTRIBUTE_READONLY for a file without the owner write bit.
// Files created as: zeta.txt, Beta.TXT, _under.txt, alpha.txt, gamma, A10.txt, a2.txt. Expected *.* order:
// ".", "..", "A10.txt", "a2.txt", "alpha.txt", "Beta.TXT", "gamma", "zeta.txt", "_under.txt" ('_' 0x5F > 'Z').
// "*.txt" filters case-insensitively in the same order. Exit 0 = pass. Runner: run-find-order64.sh.
#include "sharedFoundation/FirstSharedFoundation.h"
#include <windows.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <string>
static int fails, checks;
#define CHECK(c) do { ++checks; if (!(c)) { fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)
static std::string list(char const *pattern, DWORD *roAttr)
{
	WIN32_FIND_DATA d; std::string out;
	HANDLE const h = FindFirstFileA(pattern, &d);
	if (h == INVALID_HANDLE_VALUE) return "<none>";
	do { out += d.cFileName; out += '|'; if (roAttr && !strcmp(d.cFileName, "gamma")) *roAttr = d.dwFileAttributes; } while (FindNextFileA(h, &d));
	FindClose(h);
	return out;
}
int main()
{
	mkdir("/find", 0777);
	char const *names[] = {"zeta.txt", "Beta.TXT", "_under.txt", "alpha.txt", "gamma", "A10.txt", "a2.txt"};
	for (char const *n : names) { std::string p = std::string("/find/") + n; FILE *f = fopen(p.c_str(), "wb"); fputs("x", f); fclose(f); }
	chmod("/find/gamma", 0444);
	DWORD ro = 0;
	std::string const all = list("\\find\\*.*", &ro);
	printf("*.*   : %s\n", all.c_str());
	CHECK(all == ".|..|A10.txt|a2.txt|alpha.txt|Beta.TXT|gamma|zeta.txt|_under.txt|");
	CHECK((ro & FILE_ATTRIBUTE_READONLY) != 0);
	std::string const txt = list("\\find\\*.txt", 0);
	printf("*.txt : %s\n", txt.c_str());
	CHECK(txt == "A10.txt|a2.txt|alpha.txt|Beta.TXT|zeta.txt|_under.txt|");
	printf("find_order_test: %d checks, %d failures\n", checks, fails);
	return fails ? 1 : 0;
}
