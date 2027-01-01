// pipe_close_race_test: anonymous pipes when another thread closes handles.
// Natively a pending ReadFile holds a reference on the kernel pipe object: CloseHandle of the read end (and then
// the write end) from another thread does not free anything under the waiting call, which then fails with
// ERROR_BROKEN_PIPE. The port's ReadFile slept in pthread_cond_wait on a Pipe it held no reference to, so the two
// CloseHandle calls freed the read end and the pipe under it (heap-use-after-free under ASan).
// Also: WriteFile/ReadFile/PeekNamedPipe keep their single-thread results. Exit 0 = pass.
#include <windows.h>
#include <pthread.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

static int checks, fails;
#define CHECK(c) do { ++checks; if (!(c)) { ++fails; printf("FAIL %s:%d %s (GetLastError=%lu)\n", __FILE__, __LINE__, #c, (unsigned long)GetLastError()); } } while (0)

struct Reader { HANDLE r; BOOL ok; DWORD error; DWORD got; volatile int started; volatile int done; char buf[16]; };

static void *readOnce(void *p)
{
	Reader &x = *static_cast<Reader *>(p);
	x.started = 1;
	x.ok = ReadFile(x.r, x.buf, sizeof x.buf, &x.got, 0);
	x.error = x.ok ? 0 : GetLastError();
	x.done = 1;
	return 0;
}

int main()
{
	// single thread: write, peek, read, broken pipe
	{
		HANDLE r = 0, w = 0;
		CHECK(CreatePipe(&r, &w, 0, 0));
		DWORD n = 0, avail = 0;
		CHECK(WriteFile(w, "hello", 5, &n, 0) && n == 5);
		char b[8] = {};
		CHECK(PeekNamedPipe(r, b, 2, &n, &avail, 0) && n == 2 && avail == 5 && !memcmp(b, "he", 2));
		CHECK(ReadFile(r, b, 8, &n, 0) && n == 5 && !memcmp(b, "hello", 5));
		CHECK(CloseHandle(w));
		SetLastError(0);
		CHECK(!ReadFile(r, b, 8, &n, 0) && GetLastError() == ERROR_BROKEN_PIPE && n == 0);
		CHECK(!PeekNamedPipe(r, b, 8, &n, &avail, 0) && GetLastError() == ERROR_BROKEN_PIPE);
		CHECK(CloseHandle(r));
		SetLastError(0);
		CHECK(!ReadFile(r, b, 8, &n, 0) && GetLastError() == ERROR_INVALID_HANDLE);
		CHECK(!WriteFile(w, "x", 1, &n, 0) && GetLastError() == ERROR_INVALID_HANDLE);
		CHECK(!PeekNamedPipe(r, b, 8, &n, &avail, 0) && GetLastError() == ERROR_INVALID_HANDLE);
	}
	// a write wakes a blocked reader
	{
		HANDLE r = 0, w = 0;
		CHECK(CreatePipe(&r, &w, 0, 0));
		Reader x = {r, FALSE, 0, 0, 0, 0, {}};
		pthread_t t;
		CHECK(pthread_create(&t, 0, readOnce, &x) == 0);
		while (!x.started) usleep(1000);
		usleep(50000);
		DWORD n = 0;
		CHECK(WriteFile(w, "abc", 3, &n, 0));
		pthread_join(t, 0);
		CHECK(x.ok && x.got == 3 && !memcmp(x.buf, "abc", 3));
		CloseHandle(r); CloseHandle(w);
	}
	// E5-497 claim 3: both ends closed by another thread while ReadFile waits on the read end
	for (int round = 0; round < 8; ++round)
	{
		HANDLE r = 0, w = 0;
		CHECK(CreatePipe(&r, &w, 0, 0));
		Reader x = {r, TRUE, 0, 99, 0, 0, {}};
		pthread_t t;
		CHECK(pthread_create(&t, 0, readOnce, &x) == 0);
		while (!x.started) usleep(1000);
		usleep(50000);   // the reader is inside ReadFile's wait
		CHECK(CloseHandle(r));
		usleep(20000);
		CHECK(!x.done);  // closing the read end alone does not complete the read (the writer is still open)
		CHECK(CloseHandle(w));
		pthread_join(t, 0);
		CHECK(!x.ok && x.error == ERROR_BROKEN_PIPE && x.got == 0);
		// the pipe is gone with both handles
		DWORD n = 0;
		char b[4];
		CHECK(!ReadFile(r, b, 4, &n, 0) && !WriteFile(w, "x", 1, &n, 0));
	}
	printf("pipe_close_race_test: %d checks, %d failures\n", checks, fails);
	return fails ? 1 : 0;
}
