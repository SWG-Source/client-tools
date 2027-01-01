// osfile_errors_test: OsFile failure paths against native win32/OsFile.cpp.
// Native read: ReadFile failure with error 998 (ERROR_NOACCESS: bad destination buffer) -> WARNING, return 0, offset
// unchanged; any other failure -> FATAL "FileStreamerThread::processRead ReadFile failed to read '%d' bytes with
// error '%d'". Native seek: only when m_offset differs, SetFilePointer(FILE_BEGIN); the DEBUG_FATAL on failure is
// compiled out of Release, so a negative seek leaves the file pointer and still sets m_offset.
// The port used to abort() on each of these (div-stub-trap rows). FatalSetThrowExceptions(true) turns FATAL into a
// FatalException so the test can observe it; WARNINGs are captured with SetWarningCallback. Exit 0 = pass.
#include "sharedFoundation/FirstSharedFoundation.h"
#include "sharedFoundation/Fatal.h"
#include "sharedFoundation/Os.h"
#include "sharedFile/OsFile.h"
#include "ArchiveVfs.h"
#include <string>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

static int fails, checks;
#define CHECK(c) do { ++checks; if (!(c)) { fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)

static std::string s_warning;
static int s_warnings;
static void onWarning(char const *const text) { s_warning = text; ++s_warnings; }

// Runs a read and reports: returned value, whether a FATAL fired (and its message), warnings seen.
struct Outcome { int result; bool fatal; std::string message; int warnings; std::string warning; };
static Outcome readOutcome(OsFile *f, void *dest, int n)
{
	Outcome o = {-1, false, std::string(), 0, std::string()};
	int const w0 = s_warnings;
	try { o.result = f->read(dest, n); }
	catch (FatalException const &e) { o.fatal = true; o.message = e.getMessage() ? e.getMessage() : ""; }
	o.warnings = s_warnings - w0;
	o.warning = s_warning;
	return o;
}
static bool has(std::string const &s, char const *needle) { return s.find(needle) != std::string::npos; }
static char const kRead16[] = "FileStreamerThread::processRead ReadFile failed to read '16' bytes with error";

int main()
{
	FatalSetThrowExceptions(true);
	SetWarningCallback(onWarning);

	// Folder files exist before the first lookup: without userfs attached the folder is scanned once, at that lookup.
	CHECK(Os::writeFile("errors.bin", "0123456789", 10));
	CHECK(Os::createDirectories("many"));
	for (int i = 0; i < 200; ++i) { char name[64]; snprintf(name, sizeof name, "many/f%03d.txt", i); CHECK(Os::writeFile(name, "x", 1)); }

	// Catalog row (archive route). Under node there is no archive transport, so every range read fails, as a failed
	// device read would natively.
	CHECK(swg_archive_add("member.iff", "0123456789abcdef0123456789abcdef", 4000) == 1);
	CHECK(swg_archive_seal() == 1);
	char b[32];

	// div-stub-trap-b54843b53225: NULL destination on a catalog file -> native error 998 path: WARNING, 0, no move.
	{
		OsFile *const f = OsFile::open("member.iff");
		CHECK(f != 0);
		Outcome const o = readOutcome(f, 0, 4);
		CHECK(!o.fatal && o.result == 0 && o.warnings == 1 && has(o.warning, "read '4' bytes with error '998'"));
		CHECK(f->tell() == 0);
		// negative count = a ~4 GiB DWORD: the same buffer-probe failure
		Outcome const n = readOutcome(f, b, -1);
		CHECK(!n.fatal && n.result == 0 && n.warnings == 1 && has(n.warning, "with error '998'"));
		// zero bytes: success, nothing read, no warning (even with a NULL buffer)
		Outcome const z = readOutcome(f, 0, 0);
		CHECK(!z.fatal && z.result == 0 && z.warnings == 0);
		// div-stub-trap-7f23a6ce3a27: the block (prefix read-ahead) read fails -> FATAL, not abort().
		Outcome const r = readOutcome(f, b, 16);
		CHECK(r.fatal && has(r.message, kRead16) && has(r.message, "error '30'"));
		CHECK(f->tell() == 0);
		delete f;
	}
	// div-stub-trap-6c171978402e: the direct (random access, unbuffered) range read fails -> FATAL, not abort().
	{
		OsFile *const f = OsFile::open("member.iff", true);
		CHECK(f != 0);
		f->seek(100);
		Outcome const r = readOutcome(f, b, 16);
		CHECK(r.fatal && has(r.message, kRead16) && has(r.message, "error '30'"));
		CHECK(f->tell() == 100);
		delete f;
	}

	// Folder file (writable game folder; userfs is not attached here, so the folder is the node cwd, scanned once).
	{
		OsFile *const f = OsFile::open("errors.bin");
		CHECK(f != 0 && f->length() == 10);
		// div-stub-trap-b54843b53225 (folder twin): NULL destination -> WARNING 998, 0, offset unchanged.
		Outcome const o = readOutcome(f, 0, 5);
		CHECK(!o.fatal && o.result == 0 && o.warnings == 1 && has(o.warning, "read '5' bytes with error '998'"));
		CHECK(f->tell() == 0);
		// Native Release negative seek: SetFilePointer fails and leaves the pointer at 0, m_offset becomes -3.
		f->seek(-3);
		CHECK(f->tell() == -3);
		Outcome const a = readOutcome(f, b, 4);
		CHECK(!a.fatal && a.result == 4 && !memcmp(b, "0123", 4));   // read at the unchanged pointer
		CHECK(f->tell() == 1);                                         // m_offset = -3 + 4
		// seek(1) == m_offset: native skips SetFilePointer, so the pointer stays at 4.
		f->seek(1);
		Outcome const c = readOutcome(f, b, 2);
		CHECK(!c.fatal && c.result == 2 && !memcmp(b, "45", 2) && f->tell() == 3);
		f->seek(0);
		Outcome const d = readOutcome(f, b, 3);
		CHECK(!d.fatal && d.result == 3 && !memcmp(b, "012", 3) && f->tell() == 3);
		// short read at EOF, then 0 at EOF, no warning
		f->seek(8);
		Outcome const e = readOutcome(f, b, 16);
		CHECK(!e.fatal && e.result == 2 && !memcmp(b, "89", 2) && e.warnings == 0 && f->tell() == 10);
		Outcome const g = readOutcome(f, b, 16);
		CHECK(!g.fatal && g.result == 0 && g.warnings == 0);
		delete f;
	}
	// div-stub-trap-a117bcbf4f23: an I/O error on a folder file (its descriptor gone: EBADF, native
	// ERROR_INVALID_HANDLE 6) -> FATAL with the native message, not abort().
	{
		int const probe = dup(0);   // the lowest free descriptor: the one OsFile::open takes next
		CHECK(probe >= 0 && close(probe) == 0);
		OsFile *const f = OsFile::open("errors.bin");
		CHECK(f != 0);
		CHECK(fcntl(probe, F_GETFD) != -1 && close(probe) == 0);   // pulled from under the handle
		Outcome const r = readOutcome(f, b, 16);
		CHECK(r.fatal && has(r.message, kRead16) && has(r.message, "error '6'"));
		delete f;   // closing the stale descriptor again fails quietly, as CloseHandle on a dead handle would
	}
	// div-stub-trap-06c0dece9cb2 / -5a164ddefb9e: the folder index grows through operator new (MemoryManager) instead
	// of realloc/strdup + abort(): 200 names (more than three growth steps past the first 64-entry block) all resolve,
	// case-insensitively, from the one scan the unattached build makes.
	{
		char name[64];
		int found = 0;
		for (int i = 0; i < 200; ++i) { snprintf(name, sizeof name, "MANY/F%03d.TXT", i); found += OsFile::exists(name) ? 1 : 0; }
		CHECK(found == 200);
		CHECK(OsFile::getFileSize("many/f199.txt") == 1 && !OsFile::exists("many/f200.txt"));
	}

	printf("osfile_errors_test: %d checks, %d failures\n", checks, fails);
	return fails ? 1 : 0;
}
