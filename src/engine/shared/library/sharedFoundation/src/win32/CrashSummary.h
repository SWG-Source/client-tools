// Win32 exception reporting. Keep the first fault usable without symbols or the game heap.
#ifndef INCLUDED_CrashSummary_H
#define INCLUDED_CrashSummary_H

#include <stdio.h>
#include <string.h>

namespace CrashSummary
{
	inline char const *baseName(char const *path)
	{
		char const *name = path;
		for (; *path; ++path)
			if (*path == '\\' || *path == '/')
				name = path + 1;
		return name;
	}

	inline char const *description(DWORD code)
	{
		switch (code)
		{
			case EXCEPTION_ACCESS_VIOLATION: return "Access violation";
			case EXCEPTION_IN_PAGE_ERROR: return "Memory page I/O error";
			case EXCEPTION_STACK_OVERFLOW: return "Stack overflow";
			case EXCEPTION_INT_DIVIDE_BY_ZERO: return "Integer division by zero";
			case EXCEPTION_FLT_DIVIDE_BY_ZERO: return "Floating-point division by zero";
			case EXCEPTION_ILLEGAL_INSTRUCTION: return "Illegal instruction";
			case EXCEPTION_BREAKPOINT: return "Breakpoint";
			case 0xe06d7363: return "Unhandled MSVC C++ exception";
			case 0xc0000374: return "Heap corruption";
			default: return "Unhandled Windows exception";
		}
	}

	inline void location(char *out, size_t size, ULONG_PTR pc)
	{
		char module[MAX_PATH] = {};
		MEMORY_BASIC_INFORMATION info = {};
		if (VirtualQuery(reinterpret_cast<void const *>(pc), &info, sizeof(info)) && info.Type == MEM_IMAGE)
		{
			DWORD const n = GetModuleFileNameA(static_cast<HMODULE>(info.AllocationBase), module, MAX_PATH);
			if (n && n < MAX_PATH)
			{
				_snprintf_s(out, size, _TRUNCATE, "%s+0x%08IX", baseName(module), pc - reinterpret_cast<ULONG_PTR>(info.AllocationBase));
				return;
			}
		}
		_snprintf_s(out, size, _TRUNCATE, "0x%08IX (module unknown)", pc);
	}

	inline void format(char *out, size_t size, EXCEPTION_RECORD const &record, char const *program,
		char const *version, SYSTEMTIME const &utc, char const *dumpStatus)
	{
		char fault[MAX_PATH + 32];
		location(fault, sizeof(fault), reinterpret_cast<ULONG_PTR>(record.ExceptionAddress));
		char access[128] = {};
		if ((record.ExceptionCode == EXCEPTION_ACCESS_VIOLATION || record.ExceptionCode == EXCEPTION_IN_PAGE_ERROR)
			&& record.NumberParameters >= 2)
		{
			ULONG_PTR const op = record.ExceptionInformation[0];
			char const *action = op == 0 ? "Read" : op == 1 ? "Write" : op == 8 ? "Execute" : "Access";
			_snprintf_s(access, sizeof(access), _TRUNCATE, "%s at 0x%08IX\n", action, record.ExceptionInformation[1]);
		}

		// The linked image stamp identifies builds even when ApplicationVersion is unknown.0.
		unsigned char const *base = reinterpret_cast<unsigned char const *>(GetModuleHandleA(NULL));
		IMAGE_DOS_HEADER const *dos = reinterpret_cast<IMAGE_DOS_HEADER const *>(base);
		IMAGE_NT_HEADERS const *image = reinterpret_cast<IMAGE_NT_HEADERS const *>(base + dos->e_lfanew);
		_snprintf_s(out, size, _TRUNCATE,
			"%s (0x%08lX)\n%sFault: %s\n"
			"Build: %s %s / PE %08lX-%08lX\n"
			"UTC: %04u-%02u-%02u %02u:%02u:%02u / Thread: %lu\nDump: %s\n",
			description(record.ExceptionCode), record.ExceptionCode, access, fault,
			baseName(program), version, image->FileHeader.TimeDateStamp, image->OptionalHeader.SizeOfImage,
			utc.wYear, utc.wMonth, utc.wDay, utc.wHour, utc.wMinute, utc.wSecond, GetCurrentThreadId(), dumpStatus);
	}
}

#endif
