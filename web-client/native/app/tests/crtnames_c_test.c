/* The same MSVC CRT names from a C TU (blat is C). bind() is declared the way
 * blat's winsock.h does it: this only compiles if no route pulled in musl's
 * <sys/socket.h> (int bind(int, const struct sockaddr *, socklen_t)). */
#include <string.h>
#include <stdio.h>
#include <stdlib.h>
#include <ctype.h>
#include <sys/timeb.h>

typedef unsigned int SOCKET_LIKE;
struct sockaddr;
int bind(SOCKET_LIKE s, const struct sockaddr *name, int namelen);

int crtnames_c_check(void)
{
	char b[16];
	int bad = 0;
	if (_stricmp("ABC", "abc") != 0) bad++;
	if (_strnicmp("ABx", "aby", 2) != 0) bad++;
	if (_snprintf(b, sizeof(b), "%d", 5) != 1) bad++;
	if (strcmp(_itoa(10, b, 2), "1010") != 0) bad++;
	if (max(3, 4) != 4 || min(3, 4) != 3) bad++;         /* C: MSVC <stdlib.h> min/max */
	{
		struct _timeb t;
		_ftime(&t);
		if (t.time <= 0) bad++;
	}
	if (_wcsicmp(L"X", L"x") != 0) bad++;
	return bad;
}
