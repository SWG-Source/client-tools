// crtpath_test: the CRT's POSIX-spelled file entry points take Windows paths as the
// native MSVC CRT does ('\' and '/' both separate; NTFS case-insensitive lookup; C:/Z: only). Native: fopen("a\\b")
// opens a/b. Red on a set without WasmCrtPath.cpp (link: undefined __wrap_fopen; or, linked without the wrap, a
// file literally named "a\b"); green with it. The wrap flags below match flags.sh SWG_CRT_WRAP (proposed).
// R3-LINK: -Wl,--wrap=fopen -Wl,--wrap=freopen -Wl,--wrap=remove -Wl,--wrap=rename -Wl,--wrap=open -Wl,--wrap=access -Wl,--wrap=unlink -Wl,--wrap=mkdir -Wl,--wrap=rmdir
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>
#include <windows.h>

extern "C" int swg_win32_path_to_unix(const char *win32Path, char *unixPath, int unixPathSize);

extern "C" int fopen_s(FILE **file, const char *name, const char *mode);

static int checks, fails;
#define CHECK(c) do { ++checks; if (!(c)) { ++fails; printf("FAIL %s:%d %s\n", __FILE__, __LINE__, #c); } else printf("ok   %s\n", #c); } while (0)

static bool exists(const char *posixPath) { struct stat st; return stat(posixPath, &st) == 0; }
static bool literalBackslashIn(const char *dir)
{
	DIR *d = opendir(dir); bool found = false;
	if (!d) return false;
	while (dirent *e = readdir(d)) if (strchr(e->d_name, '\\')) found = true;
	closedir(d); return found;
}
static bool writeText(const char *path, const char *text)
{
	FILE *f = fopen(path, "w"); if (!f) return false;
	bool ok = fputs(text, f) >= 0; return fclose(f) == 0 && ok;
}
static bool readIs(const char *path, const char *text)
{
	char buf[64] = {}; FILE *f = fopen(path, "r"); if (!f) return false;
	size_t n = fread(buf, 1, sizeof(buf) - 1, f); fclose(f); return n == strlen(text) && memcmp(buf, text, n) == 0;
}

int main()
{
	CHECK(chdir("/tmp") == 0 && mkdir("crtpath", 0777) == 0 && chdir("crtpath") == 0);
	CHECK(mkdir("dirA", 0777) == 0);

	// fopen: '\' separates
	CHECK(writeText("dirA\\f.txt", "one"));
	CHECK(exists("dirA/f.txt"));
	CHECK(!literalBackslashIn(".") && !literalBackslashIn("dirA"));
	CHECK(readIs(".\\dirA\\f.txt", "one"));
	CHECK(readIs("dirA/f.txt", "one"));
	// NTFS: names compare case-insensitively
	CHECK(readIs("DIRA\\F.TXT", "one"));
	// '..' keeps its Windows meaning (lexical, inside the tree)
	CHECK(mkdir("dirC", 0777) == 0 && readIs("dirC\\..\\dirA\\f.txt", "one"));

	// rename / access / remove
	CHECK(rename("dirA\\f.txt", "dirA\\g.txt") == 0);
	CHECK(exists("dirA/g.txt") && !exists("dirA/f.txt"));
	CHECK(access("dirA\\g.txt", F_OK) == 0);
	CHECK(remove("dirA\\g.txt") == 0 && !exists("dirA/g.txt"));
	CHECK(access("dirA\\g.txt", F_OK) == -1 && errno == ENOENT);

	// open / unlink
	int fd = open("dirA\\h.bin", O_CREAT | O_WRONLY | O_TRUNC, 0644);
	CHECK(fd >= 0 && write(fd, "xy", 2) == 2 && close(fd) == 0);
	CHECK(exists("dirA/h.bin"));
	CHECK(unlink("dirA\\h.bin") == 0 && !exists("dirA/h.bin"));

	// mkdir / rmdir
	CHECK(mkdir("dirA\\sub", 0777) == 0 && exists("dirA/sub"));
	CHECK(rmdir("dirA\\sub") == 0 && !exists("dirA/sub"));

	// freopen and fopen_s (some logs open with fopen_s)
	FILE *f = 0;
	CHECK(fopen_s(&f, "dirA\\s.log", "w") == 0 && f && fclose(f) == 0 && exists("dirA/s.log"));
	f = fopen("dirA/s.log", "r");
	CHECK(f && (f = freopen("dirA\\s.log", "a", f)) != 0 && fclose(f) == 0);

	// drives: C:/Z: map as CreateFile does, other drives do not exist; NULL is an invalid parameter
	errno = 0; CHECK(!fopen("Q:\\nothing.txt", "r") && errno == ENOENT);
	errno = 0; CHECK(!fopen("", "r") && errno == EINVAL);   // msvcr120 _fsopen
	errno = 0; CHECK(!fopen(0, "r") && errno == EINVAL);
	CHECK(!literalBackslashIn(".") && !literalBackslashIn("dirA"));

	// E5-587: open() without O_CREAT/O_TMPFILE has no mode argument. musl opendir opens O_RDONLY|O_DIRECTORY, and
	// O_TMPFILE contains O_DIRECTORY, so a wrapper testing (flags & O_TMPFILE) read a missing vararg.
	{
		DIR *d = opendir("/");
		CHECK(d != 0 && readdir(d) != 0 && closedir(d) == 0);
		d = opendir("\\tmp\\crtpath");
		CHECK(d != 0 && closedir(d) == 0);
		int const dfd = open("/tmp", O_RDONLY | O_DIRECTORY);
		CHECK(dfd >= 0 && close(dfd) == 0);
		int const dfd2 = open("dirA", O_RDONLY | O_DIRECTORY | O_CLOEXEC);
		CHECK(dfd2 >= 0 && close(dfd2) == 0);
	}
	// E5-587: toUnixPath with a buffer too small for "/drive_c" refuses instead of writing past it.
	{
		char small[8]; memset(small, 0x5a, sizeof(small));
		struct { char buf[4]; char guard[4]; } g; memset(&g, 0x5a, sizeof(g));
		CHECK(swg_win32_path_to_unix("C:\\x", g.buf, sizeof(g.buf)) == 0);
		CHECK(g.guard[0] == 0x5a && g.guard[1] == 0x5a && g.guard[2] == 0x5a && g.guard[3] == 0x5a);
		CHECK(swg_win32_path_to_unix("C:\\x", small, sizeof(small)) == 0);
		char ok[16];
		CHECK(swg_win32_path_to_unix("Z:\\tmp", ok, sizeof(ok)) == 1 && strcmp(ok, "/tmp") == 0);
	}
	// E5-587: SetFilePointer with a high part: the low LONG is the unsigned low half (native x64 LLP64).
	{
		HANDLE h = CreateFileA("dirA\\seek.bin", GENERIC_READ | GENERIC_WRITE, 0, 0, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, 0);
		CHECK(h != INVALID_HANDLE_VALUE);
		LONG high = 0;
		SetLastError(1);
		DWORD const lo = SetFilePointer(h, static_cast<LONG>(0x80000000u), &high, FILE_BEGIN);
		CHECK(lo == 0x80000000u && high == 0 && GetLastError() == NO_ERROR);
		high = 0;
		DWORD const lo2 = SetFilePointer(h, static_cast<LONG>(0xFFFFFFF0u), &high, FILE_BEGIN);
		CHECK(lo2 == 0xFFFFFFF0u && high == 0);
		high = 0;
		CHECK(SetFilePointer(h, 16, &high, FILE_BEGIN) == 16 && high == 0);
		CHECK(SetFilePointer(h, -4, 0, FILE_CURRENT) == 12);   // no high part: a signed 32-bit distance
		CHECK(CloseHandle(h) != 0);
	}
	printf("crtpath_test: %d checks, %d failures\n", checks, fails);
	return fails ? 1 : 0;
}
