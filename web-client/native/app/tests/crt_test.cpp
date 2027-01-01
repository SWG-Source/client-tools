// MSVC CRT names (win32 worker): _MAX_PATH, _isnan, _hypot, _strlwr, _fileno,
// _filelength, struct _stat/_stat/_fstat, io.h (_open/_read/_write/_lseek/_tell/
// _eof/_close/_access/_chmod/_unlink). Exit 0 = pass. Runs under node (MEMFS).
#include "sharedFoundation/FirstSharedFoundation.h"
#include <io.h>
#include <math.h>
#include <string.h>
#include <errno.h>

static int fails;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)

int main()
{
	CHECK(_MAX_PATH == 260);
	CHECK(_isnan(NAN) && !_isnan(1.0) && !_isnan(INFINITY));
	CHECK(_hypot(3.0, 4.0) == 5.0);
	char s[] = "MiXeD [\\]^_` \xC4\xD6 ABC";
	CHECK(_strlwr(s) == s && strcmp(s, "mixed [\\]^_` \xC4\xD6 abc") == 0);  // C locale: only A-Z
	CHECK(sizeof(((struct _stat *)0)->st_size) == 4 && sizeof(((struct _stat *)0)->st_mtime) == 8 && sizeof(((struct _stat *)0)->st_mode) == 2);

	mkdir("/t", 0777);
	FILE *fp = fopen("/t/a.txt", "wb");
	CHECK(fp && _fileno(fp) >= 0);
	CHECK(_filelength(_fileno(fp)) == 0);
	fwrite("hello", 1, 5, fp); fflush(fp);
	CHECK(_filelength(_fileno(fp)) == 5);
	fclose(fp);
	errno = 0; CHECK(_filelength(-1) == -1 && errno == EBADF);
	errno = 0; CHECK(_filelength(999) == -1 && errno == EBADF);

	struct _stat st;
	CHECK(_stat("/t/a.txt", &st) == 0 && st.st_size == 5 && (st.st_mode & _S_IFREG) && (st.st_mode & _S_IWRITE) && (st.st_mode & _S_IREAD) && !(st.st_mode & _S_IEXEC) && st.st_mtime > 0 && st.st_nlink == 1);
	CHECK(_stat("Z:\\t\\A.TXT", &st) == 0 && st.st_size == 5 && st.st_dev == 25);   // Win32 path, case-insensitive
	CHECK(_stat("Z:\\t", &st) == 0 && (st.st_mode & _S_IFDIR) && (st.st_mode & _S_IEXEC));
	errno = 0; CHECK(_stat("Z:\\t\\", &st) == -1 && errno == ENOENT);   // trailing separator
	errno = 0; CHECK(_stat("/t/missing", &st) == -1 && errno == ENOENT);

	CHECK(_access("/t/a.txt", 0) == 0 && _access("/t/a.txt", 6) == 0);
	errno = 0; CHECK(_access("/t/a.txt", 1) == -1 && errno == EINVAL);
	errno = 0; CHECK(_access("/t/nope", 0) == -1 && errno == ENOENT);
	CHECK(_chmod("/t/a.txt", _S_IREAD) == 0);
	errno = 0; CHECK(_access("/t/a.txt", 2) == -1 && errno == EACCES);
	CHECK(_stat("/t/a.txt", &st) == 0 && !(st.st_mode & _S_IWRITE));
	errno = 0; CHECK(_unlink("/t/a.txt") == -1 && errno == EACCES);   // read-only
	CHECK(_chmod("/t/a.txt", _S_IREAD | _S_IWRITE) == 0 && _access("/t/a.txt", 2) == 0);

	int fd = _open("Z:\\t\\b.bin", _O_CREAT | _O_RDWR | _O_BINARY | _O_TRUNC, _S_IREAD | _S_IWRITE);
	CHECK(fd >= 0);
	CHECK(_write(fd, "abcdef", 6) == 6 && _tell(fd) == 6 && _eof(fd) == 1);
	CHECK(_lseek(fd, 2, SEEK_SET) == 2 && _eof(fd) == 0);
	char b[8] = {0};
	CHECK(_read(fd, b, 8) == 4 && memcmp(b, "cdef", 4) == 0);
	struct _stat fst;
	CHECK(_fstat(fd, &fst) == 0 && fst.st_size == 6 && fst.st_dev == static_cast<unsigned>(fd));
	CHECK(_filelength(fd) == 6);
	errno = 0; CHECK(_lseek(fd, 0, 7) == -1 && errno == EINVAL);
	CHECK(_close(fd) == 0);
	errno = 0; CHECK(_open("/t/b.bin", _O_CREAT | _O_EXCL | _O_WRONLY, _S_IWRITE) == -1 && errno == EEXIST);
	{ int m = _open("/t/m.log", O_CREAT | O_TRUNC | O_WRONLY, S_IREAD | S_IWRITE); CHECK(m >= 0 && _write(m, "x", 1) == 1 && _close(m) == 0 && _unlink("/t/m.log") == 0); }  // MemoryManager.cpp spelling
	CHECK(_unlink("/t/b.bin") == 0 && _unlink("/t/a.txt") == 0);
	errno = 0; CHECK(_unlink("/t/a.txt") == -1 && errno == ENOENT);

	fprintf(stderr, "crt_test %s (%d failures)\n", fails ? "FAILED" : "passed", fails);
	return fails ? 1 : 0;
}
