// osfile_retry_test: a transient archive transport failure must not be a
// failed ReadFile. Native OsFile::read FATALs only when ReadFile fails on the local disk; the port turned any dropped
// connection, non-206 reply or short body of the archive Range request into that FATAL at once. Now the request is
// retried with backoff, and only a failure that persists through the whole schedule takes the native FATAL path.
// Offline reader (osfile_retry_reader.pre.js): archive 1 fails 3 attempts (throw, non-206, short), then serves;
// archive 2 never serves; archive 3 is a clean control. Checks: archive 1 reads exact bytes with no FATAL after 3
// retries; archive 2 FATALs with the native message after the schedule (10 attempts), offset unchanged; archive 3
// takes one attempt. Exit 0 = pass. Runner: run-osfile-retry64.sh (SWG_ARCHIVE_OFFLINE build).
#include "sharedFoundation/FirstSharedFoundation.h"
#include "sharedFoundation/Fatal.h"
#include "sharedFile/OsFile.h"
#include "ArchiveVfs.h"
#include <emscripten/emscripten.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <string>

static int fails, checks;
#define CHECK(c) do { ++checks; if (!(c)) { fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)
static int32_t s_counter[3];
extern "C" EMSCRIPTEN_KEEPALIVE int32_t *osfile_retry_counter() { return s_counter; }
static int attempts(int i) { return __atomic_load_n(&s_counter[i], __ATOMIC_ACQUIRE); }
static inline unsigned char expected(uint32_t k, uint32_t o) { return static_cast<unsigned char>(((o ^ (o >> 13)) * 0x5bd1e995u + k * 131u) >> 16); }

int main()
{
	FatalSetThrowExceptions(true);
	int const kSize = 300000;
	char const *names[3] = {"flaky.tre", "dead.tre", "clean.tre"};
	for (int i = 0; i < 3; ++i) { char id[33]; snprintf(id, sizeof id, "%028x%04x", 0xfee, i + 1); CHECK(swg_archive_add(names[i], id, kSize) == 1); }
	CHECK(swg_archive_seal() == 3);
	static unsigned char buf[65536];

	// Archive 3: clean control, one attempt per pull.
	{
		OsFile *const f = OsFile::open(names[2], true);
		int const a0 = attempts(0);
		f->seek(1000);
		CHECK(f->read(buf, 4096) == 4096);
		bool same = true; for (int i = 0; i < 4096; ++i) same = same && buf[i] == expected(3, 1000 + i);
		CHECK(same);
		CHECK(attempts(0) - a0 == 1);
		delete f;
	}
	// Archive 1: three transient failures, then the exact bytes; no FATAL.
	{
		OsFile *const f = OsFile::open(names[0], true);
		bool fatal = false; int got = -1;
		f->seek(70000);
		try { got = f->read(buf, 4096); } catch (FatalException const &) { fatal = true; }
		printf("flaky: result %d fatal %d attempts %d\n", got, fatal ? 1 : 0, attempts(1));
		CHECK(!fatal && got == 4096 && f->tell() == 74096);
		bool same = got == 4096; for (int i = 0; same && i < 4096; ++i) same = buf[i] == expected(1, 70000 + i);
		CHECK(same);
		CHECK(attempts(1) == 4);
		delete f;
	}
	// Archive 2: the failure persists through the schedule -> the native FATAL, nothing published, offset unchanged.
	{
		OsFile *const f = OsFile::open(names[1], true);
		bool fatal = false; std::string message;
		f->seek(5000);
		memset(buf, 0xA5, 4096);
		try { f->read(buf, 4096); } catch (FatalException const &e) { fatal = true; message = e.getMessage() ? e.getMessage() : ""; }
		printf("dead: fatal %d attempts %d message %s\n", fatal ? 1 : 0, attempts(2), message.c_str());
		CHECK(fatal && message.find("FileStreamerThread::processRead ReadFile failed to read '4096' bytes with error") != std::string::npos);
		CHECK(attempts(2) == 10);
		CHECK(f->tell() == 5000);
		delete f;
	}
	printf("osfile_retry_test: %d checks, %d failures\n", checks, fails);
	return fails ? 1 : 0;
}
