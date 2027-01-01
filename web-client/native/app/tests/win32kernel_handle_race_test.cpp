// win32kernel_handle_race_test (SYS sweep, 2026-12-21; E5-624 #8, E5-645 #1-#3, with E5-497 #3 in
// pipe_close_race_test): a call on a handle while another thread closes that handle.
// Natively the kernel holds a reference on the object for the duration of a call, so the call completes on the
// object it started with and CloseHandle frees it afterwards. The port looked handles up without a reference:
// CloseHandle freed the FILE / find state / mapping under the running call (ASan heap-use-after-free, or reads
// from a closed descriptor). Deterministic: the libc call inside each API (fflush, fseeko, pread, readdir) is
// wrapped (-Wl,--wrap) to pause once while a second thread runs CloseHandle on the same handle.
// Also: CP_UTF8 decoding is well-formed only (E5-624 #6): overlong E0 80 AF is not '/', ED A0 80 (a surrogate)
// and F4 90 80 80 (> U+10FFFF) are invalid, as Windows' decoder. Exit 0 = pass.
// R3-LINK: -Wl,--wrap=__lockfile -Wl,--wrap=fseeko -Wl,--wrap=pread -Wl,--wrap=readdir
#include <windows.h>
#include <dirent.h>
#include <pthread.h>
#include <sched.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
#include <stdlib.h>
#include <sys/types.h>

static int checks, fails;
#define CHECK(c) do { ++checks; if (!(c)) { ++fails; printf("FAIL %s:%d %s (GetLastError=%lu)\n", __FILE__, __LINE__, #c, (unsigned long)GetLastError()); } } while (0)

// 0 idle, 1 armed, 2 paused inside the wrapped call, 3 the closer has run
static int g_arm;
static HANDLE g_target;
static int g_closeOk;

static void pauseIfArmed()
{
	int expected = 1;
	if (__atomic_compare_exchange_n(&g_arm, &expected, 2, false, __ATOMIC_SEQ_CST, __ATOMIC_SEQ_CST))
		for (int i = 0; i < 4000 && __atomic_load_n(&g_arm, __ATOMIC_SEQ_CST) != 3; ++i)
			usleep(500);   // bounded: a fix that held a lock across the call would show as a timeout, not a hang
}
// The engine wraps fflush itself (WasmCrtPath.cpp __wrap_fflush, flags.sh --wrap=fflush since 21 Dec 23:20), so the pause
// sits one level below it: musl's fflush takes the stream lock (__lockfile) before touching the FILE, as before the wrap.
extern "C" int __real___lockfile(FILE *);
extern "C" int __wrap___lockfile(FILE *f) { pauseIfArmed(); return __real___lockfile(f); }
extern "C" int __real_fseeko(FILE *, off_t, int);
extern "C" int __wrap_fseeko(FILE *f, off_t o, int w) { pauseIfArmed(); return __real_fseeko(f, o, w); }
extern "C" ssize_t __real_pread(int, void *, size_t, off_t);
extern "C" ssize_t __wrap_pread(int fd, void *b, size_t n, off_t o) { pauseIfArmed(); return __real_pread(fd, b, n, o); }
extern "C" struct dirent *__real_readdir(DIR *);
extern "C" struct dirent *__wrap_readdir(DIR *d) { pauseIfArmed(); return __real_readdir(d); }

static void *closer(void *)
{
	while (__atomic_load_n(&g_arm, __ATOMIC_SEQ_CST) != 2)
		usleep(200);
	g_closeOk = CloseHandle(g_target);
	__atomic_store_n(&g_arm, 3, __ATOMIC_SEQ_CST);
	return 0;
}

// Runs op with the closer armed against h; returns after both finished.
template <typename Op>
static void raceClose(HANDLE h, Op op)
{
	g_target = h;
	g_closeOk = -1;
	__atomic_store_n(&g_arm, 1, __ATOMIC_SEQ_CST);
	pthread_t t;
	pthread_create(&t, 0, closer, 0);
	op();
	if (__atomic_load_n(&g_arm, __ATOMIC_SEQ_CST) == 1)
		__atomic_store_n(&g_arm, 2, __ATOMIC_SEQ_CST);   // the op never reached the wrapped call: let the closer go
	pthread_join(t, 0);
	__atomic_store_n(&g_arm, 0, __ATOMIC_SEQ_CST);
}

static HANDLE openData(char const *name)
{
	HANDLE const h = CreateFileA(name, GENERIC_READ | GENERIC_WRITE, 0, 0, OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, 0);
	CHECK(h != INVALID_HANDLE_VALUE);
	return h;
}

static int s_only = 0;   // argv[1] = run only that section (1-9), for per-claim red/green
#define SECTION(k) if (s_only && s_only != (k)) {} else

int main(int argc, char **argv)
{
	if (argc > 1) s_only = atoi(argv[1]);
	// a 128 KiB data file with a known pattern
	{
		HANDLE const h = CreateFileA("race.bin", GENERIC_WRITE, 0, 0, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, 0);
		static unsigned char buf[131072];
		for (int i = 0; i < 131072; ++i) buf[i] = static_cast<unsigned char>(i * 7 + 3);
		DWORD n = 0;
		CHECK(h != INVALID_HANDLE_VALUE && WriteFile(h, buf, sizeof buf, &n, 0) && n == sizeof buf);
		CloseHandle(h);
	}
	// GetFileSize (fflush inside)
	if (!s_only || s_only == 1) { printf("section: %s\n", "GetFileSize"); fflush(stdout); }
	SECTION(1)
	{
		HANDLE const h = openData("race.bin");
		DWORD size = 0;
		raceClose(h, [&] { size = GetFileSize(h, 0); });
		CHECK(g_closeOk == TRUE && size == 131072);
	}
	// FlushFileBuffers
	if (!s_only || s_only == 2) { printf("section: %s\n", "FlushFileBuffers"); fflush(stdout); }
	SECTION(2)
	{
		HANDLE const h = openData("race.bin");
		BOOL ok = FALSE;
		raceClose(h, [&] { ok = FlushFileBuffers(h); });
		CHECK(g_closeOk == TRUE && ok == TRUE);
	}
	// SetFilePointer (fseeko inside)
	if (!s_only || s_only == 3) { printf("section: %s\n", "SetFilePointer"); fflush(stdout); }
	SECTION(3)
	{
		HANDLE const h = openData("race.bin");
		DWORD pos = 0;
		raceClose(h, [&] { pos = SetFilePointer(h, 4096, 0, FILE_BEGIN); });
		CHECK(g_closeOk == TRUE && pos == 4096);
	}
	// SetEndOfFile on a scratch copy (fflush inside)
	if (!s_only || s_only == 4) { printf("section: %s\n", "SetEndOfFile on a scratch copy"); fflush(stdout); }
	SECTION(4)
	{
		HANDLE const h = CreateFileA("race2.bin", GENERIC_READ | GENERIC_WRITE, 0, 0, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, 0);
		DWORD n = 0;
		CHECK(WriteFile(h, "0123456789", 10, &n, 0) && SetFilePointer(h, 4, 0, FILE_BEGIN) == 4);
		BOOL ok = FALSE;
		raceClose(h, [&] { ok = SetEndOfFile(h); });
		HANDLE const again = CreateFileA("race2.bin", GENERIC_READ, 0, 0, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, 0);
		CHECK(g_closeOk == TRUE && ok == TRUE && again != INVALID_HANDLE_VALUE && GetFileSize(again, 0) == 4);
		CloseHandle(again);
	}
	// CreateFileMappingA (fflush inside), then the mapping outlives the closed file handle, as natively
	if (!s_only || s_only == 5) { printf("section: %s\n", "CreateFileMappingA"); fflush(stdout); }
	SECTION(5)
	{
		HANDLE const h = openData("race.bin");
		HANDLE m = 0;
		raceClose(h, [&] { m = CreateFileMappingA(h, 0, PAGE_READONLY, 0, 0, 0); });
		CHECK(g_closeOk == TRUE && m != 0);
		unsigned char const *const v = m ? static_cast<unsigned char const *>(MapViewOfFile(m, FILE_MAP_READ, 0, 65536, 16)) : 0;
		CHECK(v && v[0] == static_cast<unsigned char>(65536 * 7 + 3) && v[15] == static_cast<unsigned char>(65551 * 7 + 3));
		if (v) UnmapViewOfFile(v);
		if (m) CloseHandle(m);
	}
	// MapViewOfFile (pread inside) while the mapping handle is closed: the view still has the file's bytes
	if (!s_only || s_only == 6) { printf("section: %s\n", "MapViewOfFile"); fflush(stdout); }
	SECTION(6)
	{
		HANDLE const h = openData("race.bin");
		HANDLE const m = CreateFileMappingA(h, 0, PAGE_READONLY, 0, 0, 0);
		CloseHandle(h);
		CHECK(m != 0);
		unsigned char const *v = 0;
		// 8 KiB view: a 128 KiB malloc under the wasm64 ASan allocator fails its fixed-address mmap (EINVAL) in node
		raceClose(m, [&] { v = static_cast<unsigned char const *>(MapViewOfFile(m, FILE_MAP_READ, 0, 65536, 8192)); });
		bool same = v != 0;
		for (int i = 0; same && i < 8192; ++i) same = v[i] == static_cast<unsigned char>((65536 + i) * 7 + 3);
		CHECK(g_closeOk == TRUE && same);
		if (v) UnmapViewOfFile(v);
	}
	// FindNextFileA (readdir inside) while FindClose runs on another thread
	if (!s_only || s_only == 7) { printf("section: %s\n", "FindNextFileA"); fflush(stdout); }
	SECTION(7)
	{
		CreateDirectoryA("racedir", 0);
		for (int i = 0; i < 4; ++i) { char n[32]; snprintf(n, sizeof n, "racedir\\f%d.txt", i); HANDLE f = CreateFileA(n, GENERIC_WRITE, 0, 0, CREATE_ALWAYS, 0, 0); CloseHandle(f); }
		WIN32_FIND_DATA d;
		HANDLE const f = FindFirstFileA("racedir\\*", &d);
		CHECK(f != INVALID_HANDLE_VALUE);
		CHECK(FindNextFileA(f, &d) && FindNextFileA(f, &d));   // past "." and "..": the next call reads the directory
		BOOL ok = FALSE;
		raceClose(f, [&] { ok = FindNextFileA(f, &d); });
		CHECK(g_closeOk == TRUE && ok == TRUE);
		CHECK(!FindNextFileA(f, &d) && GetLastError() == ERROR_INVALID_HANDLE);
	}
	// mapping objects carry a handle reference (CloseHandle of a mapping frees it once)
	if (!s_only || s_only == 8) { printf("section: %s\n", "mapping objects carry"); fflush(stdout); }
	SECTION(8)
	{
		HANDLE const h = openData("race.bin");
		HANDLE const m = CreateFileMappingA(h, 0, PAGE_READONLY, 0, 0, 0);
		CHECK(m && CloseHandle(m) && !CloseHandle(m));
		CloseHandle(h);
	}
	// CP_UTF8 is well-formed only (Windows: one U+FFFD per maximal subpart; MB_ERR_INVALID_CHARS -> 1113)
	if (!s_only || s_only == 9) { printf("section: %s\n", "CP_UTF8 is well-formed"); fflush(stdout); }
	SECTION(9)
	{
		struct { char const *in; int n; WCHAR out[6]; int outN; } const cases[] = {
			{"\xE0\x80\xAF", 3, {0xFFFD, 0xFFFD, 0xFFFD}, 3},          // overlong '/'
			{"a\xE0\x80\xAF" "b", 5, {'a', 0xFFFD, 0xFFFD, 0xFFFD, 'b'}, 5},
			{"\xC0\xAF", 2, {0xFFFD, 0xFFFD}, 2},                       // two-byte overlong (was already refused)
			{"\xF0\x80\x80\xAF", 4, {0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD}, 4}, // four-byte overlong
			{"\xED\xA0\x80", 3, {0xFFFD, 0xFFFD, 0xFFFD}, 3},          // UTF-16 surrogate
			{"\xF4\x90\x80\x80", 4, {0xFFFD, 0xFFFD, 0xFFFD, 0xFFFD}, 4}, // above U+10FFFF
			{"\xE2\x82\xAC", 3, {0x20AC}, 1},                           // valid boundaries stay valid
			{"\xED\x9F\xBF", 3, {0xD7FF}, 1},
			{"\xEE\x80\x80", 3, {0xE000}, 1},
			{"\xF0\x90\x80\x80", 4, {0xD800, 0xDC00}, 2},
			{"\xF4\x8F\xBF\xBF", 4, {0xDBFF, 0xDFFF}, 2},
			{"\xE0\xA0\x80", 3, {0x0800}, 1},
		};
		for (unsigned c = 0; c < sizeof cases / sizeof cases[0]; ++c)
		{
			WCHAR w[8] = {};
			int const r = MultiByteToWideChar(CP_UTF8, 0, cases[c].in, cases[c].n, w, 8);
			bool same = r == cases[c].outN;
			for (int i = 0; same && i < r; ++i) same = w[i] == cases[c].out[i];
			if (!same) printf("  utf8 case %u: r=%d w=%04x %04x %04x %04x\n", c, r, w[0], w[1], w[2], w[3]);
			CHECK(same);
		}
		WCHAR w[8];
		SetLastError(0);
		CHECK(MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, "\xE0\x80\xAF", 3, w, 8) == 0 && GetLastError() == 1113);
		CHECK(MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, "\xE2\x82\xAC", 3, w, 8) == 1 && w[0] == 0x20AC);
	}
	printf("win32kernel_handle_race_test: %d checks, %d failures\n", checks, fails);
	return fails ? 1 : 0;
}
