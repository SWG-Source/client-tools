// _snprintf MSVC truncation semantics (PlatformGlue). Exit 0 = pass.
#include "sharedFoundation/FirstSharedFoundation.h"
#include <stdio.h>
#include <string.h>

static int fails;
#define CHECK(c) do { if (!(c)) { printf("FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)

int main()
{
	char b[8];
	// fit: length, terminated
	memset(b, 'x', sizeof(b));
	CHECK(_snprintf(b, 8, "%s", "abc") == 3);
	CHECK(strcmp(b, "abc") == 0);
	// exact fit: count, no terminator
	memset(b, 'x', sizeof(b));
	CHECK(_snprintf(b, 4, "%d", 1234) == 4);
	CHECK(memcmp(b, "1234", 4) == 0 && b[4] == 'x');
	// overflow: count chars, no terminator, -1
	memset(b, 'x', sizeof(b));
	CHECK(_snprintf(b, 4, "%s", "abcdefg") == -1);
	CHECK(memcmp(b, "abcd", 4) == 0 && b[4] == 'x');
	// count 0
	memset(b, 'x', sizeof(b));
	CHECK(_snprintf(b, 0, "%s", "a") == -1);
	CHECK(b[0] == 'x');
	CHECK(_snprintf(b, 0, "%s", "") == 0);
	printf("snprintf_test %s (%d failures)\n", fails ? "FAILED" : "passed", fails);
	return fails ? 1 : 0;
}
