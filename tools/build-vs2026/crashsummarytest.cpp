// Exercise the production formatter without raising an exception or changing the clipboard.
#include <windows.h>
#include "../../src/engine/shared/library/sharedFoundation/src/win32/CrashSummary.h"

int main()
{
	EXCEPTION_RECORD record = {};
	record.ExceptionCode = EXCEPTION_ACCESS_VIOLATION;
	record.ExceptionAddress = GetModuleHandleA(NULL);
	record.NumberParameters = 2;
	record.ExceptionInformation[1] = 8;
	SYSTEMTIME utc = {};
	GetSystemTime(&utc);
	char text[2048];
	char const *operations[] = {"Read", "Write", "Execute"};
	ULONG_PTR const codes[] = {0, 1, 8};
	for (int i = 0; i != 3; ++i)
	{
		record.ExceptionInformation[0] = codes[i];
		CrashSummary::format(text, sizeof(text), record, "C:\\private\\test.exe", "test", utc, "test.mdmp");
		if (!strstr(text, "Access violation (0xC0000005)") || !strstr(text, operations[i]) ||
			!strstr(text, " at 0x00000008") || !strstr(text, ".exe+0x00000000") ||
			!strstr(text, "Dump: test.mdmp") || !strstr(text, "PE ") || strstr(text, "private"))
			return 1;
		if (i == 0)
			puts(text);
	}

	record.NumberParameters = 0;
	record.ExceptionAddress = NULL;
	CrashSummary::format(text, sizeof(text), record, "test.exe", "test", utc, "write failed");
	if (strstr(text, " at 0x") || !strstr(text, "module unknown") || !strstr(text, "write failed"))
		return 2;

	record.ExceptionCode = EXCEPTION_INT_DIVIDE_BY_ZERO;
	CrashSummary::format(text, sizeof(text), record, "test.exe", "test", utc, "disabled");
	if (!strstr(text, "Integer division by zero") || !strstr(text, "Dump: disabled"))
		return 3;

	char shortBuffer[17];
	memset(shortBuffer, 'x', sizeof(shortBuffer));
	CrashSummary::format(shortBuffer, 16, record, "test.exe", "test", utc, "disabled");
	if (shortBuffer[15] != '\0' || shortBuffer[16] != 'x')
		return 4;
	puts("Crash summary tests passed");
	return 0;
}
