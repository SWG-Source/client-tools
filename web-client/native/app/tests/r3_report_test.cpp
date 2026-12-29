// r3_report_test: Report.cpp output path on wasm = the native Win32 GUI client's.
// R3-LINK: -Wl,--wrap=OutputDebugStringA
// Native: RF_log -> OutputDebugString (never stdio); RF_print -> WriteFile(GetStdHandle(STD_OUTPUT_HANDLE)), and the
// GUI client has no standard handles, so RF_print writes nothing. Checks (Report.cpp WIN32 branches on PLATFORM_WASM):
//  1. Warning(): exactly one OutputDebugString emission, zero WASI fd_write calls (no proxied blocking stdio).
//  2. REPORT_LOG: one emission, no fd_write. REPORT_PRINT: no emission, no fd_write (GetStdHandle == NULL).
//  3. ConsoleWarning (RF_console) still writes to stderr, as native does.
// fd_write is counted by defining __wasi_fd_write here (the libc import is then this function) and forwarding to the
// real WASI import; OutputDebugStringA is counted with -Wl,--wrap. Exit 0 = pass.
#include "sharedFoundation/FirstSharedFoundation.h"
#include "sharedDebug/SetupSharedDebug.h"
#include "sharedFoundation/SetupSharedFoundation.h"
#include "sharedThread/SetupSharedThread.h"
#include "sharedDebug/Report.h"
#include <stdio.h>
#include <string.h>
#include <string>
#include <stdint.h>

static int fails, checks;
#define CHECK(c) do { ++checks; if (!(c)) { fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)

static volatile int s_fdWrites, s_fdWritesStdio;
#include <wasi/api.h>
extern "C" __wasi_errno_t real_fd_write(__wasi_fd_t, const __wasi_ciovec_t *, size_t, __wasi_size_t *)
	__attribute__((__import_module__("wasi_snapshot_preview1"), __import_name__("fd_write")));
extern "C" __wasi_errno_t __wasi_fd_write(__wasi_fd_t fd, const __wasi_ciovec_t *iovs, size_t n, __wasi_size_t *nwritten)
{
	__atomic_add_fetch(&s_fdWrites, 1, __ATOMIC_SEQ_CST);
	if (fd == 1 || fd == 2) __atomic_add_fetch(&s_fdWritesStdio, 1, __ATOMIC_SEQ_CST);
	return real_fd_write(fd, iovs, n, nwritten);
}

static int s_ods; static std::string s_last;
extern "C" void __real_OutputDebugStringA(const char *);
extern "C" void __wrap_OutputDebugStringA(const char *s) { ++s_ods; s_last = s ? s : ""; __real_OutputDebugStringA(s); }

static void say(const char *s) { fputs(s, stderr); fflush(stderr); }

int main()
{
	SetupSharedThread::install();
	SetupSharedDebug::install(4096);
	SetupSharedFoundation::Data data(SetupSharedFoundation::Data::D_console);
	SetupSharedFoundation::install(data);

	// 1. WARNING
	int f0 = s_fdWrites, o0 = s_ods;
	WARNING(true, ("r3_report_test warning %d", 7));
	int f1 = s_fdWrites, o1 = s_ods;
	CHECK(o1 - o0 == 1);
	CHECK(f1 - f0 == 0);
	CHECK(s_last.find("r3_report_test warning 7") != std::string::npos);
	// 2. REPORT_LOG / REPORT_PRINT
	REPORT_LOG(true, ("r3_report_test log\n"));
	int f2 = s_fdWrites, o2 = s_ods;
	CHECK(o2 - o1 == 1);
	CHECK(f2 - f1 == 0);
	REPORT_PRINT(true, ("r3_report_test print\n"));
	CHECK(s_ods == o2);
	CHECK(s_fdWrites == f2);
	CHECK(GetStdHandle(STD_OUTPUT_HANDLE) == 0);
	// 3. ConsoleWarning: native also fputs to stderr (RF_console)
	int f3 = s_fdWritesStdio, o3 = s_ods;
	ConsoleWarning("r3_report_test console %d", 1);
	fflush(stderr);
	CHECK(s_ods - o3 == 1);
	CHECK(s_fdWritesStdio - f3 >= 1);

	SetupSharedFoundation::remove();
	char line[128];
	snprintf(line, sizeof line, "r3_report_test: %d checks, %d failures\n", checks, fails);
	say(line);
	return fails ? 1 : 0;
}
