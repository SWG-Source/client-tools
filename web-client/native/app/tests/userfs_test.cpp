// userfs_test: the client's writable game folder.
// Native writes with Os::writeFile / Iff::write / fopen into the current directory and reads the result
// back through TreeFile -> OsFile (CreateFile). This checks the same round trip in the port: OsFile sees
// files written into the SWGUSERFS mount (library_swg_userfs.js) at /swg, case-insensitively, ahead of
// the archive catalog, and stays consistent under concurrent lookups from other threads.
// Runs under node (no IndexedDB, so persistence across reloads is the browser test's job). Exit 0 = pass.
#include "sharedFoundation/FirstSharedFoundation.h"
#include "sharedFoundation/ExitChain.h"
#include "sharedFoundation/Os.h"
#include "sharedFile/FileStreamer.h"
#include "sharedFile/FileStreamerFile.h"
#include "sharedFile/Iff.h"
#include "sharedFile/MemoryFile.h"
#include "sharedFile/OsFile.h"
#include "sharedFile/TreeFile.h"
#include "sharedFile/ZlibFile.h"
#include "ArchiveVfs.h"
#include <string>
#include <dirent.h>
#include <errno.h>
#include <pthread.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

extern "C" int *swg_userfs_generation();

static int fails, checks;
#define CHECK(c) do { ++checks; if (!(c)) { fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)

static bool writeText(char const *path, char const *text, char const *mode = "wb")
{
	FILE *const f = fopen(path, mode);
	if (!f) return false;
	bool const ok = fwrite(text, 1, strlen(text), f) == strlen(text);
	return fclose(f) == 0 && ok;
}

static std::string readOs(char const *name)
{
	OsFile *const f = OsFile::open(name);
	if (!f) return "<none>";
	std::string out;
	char buffer[7];   // odd size: several short reads
	int n;
	while ((n = f->read(buffer, sizeof buffer)) > 0) out.append(buffer, n);
	delete f;
	return out;
}

static int countEntries(char const *dir)
{
	DIR *const d = opendir(dir);
	if (!d) return -1;
	int n = 0;
	while (dirent const *e = readdir(d)) if (strcmp(e->d_name, ".") && strcmp(e->d_name, "..")) ++n;
	closedir(d);
	return n;
}

static volatile int s_stop;
static int s_threadErrors, s_threadHits;
static void *reader(void *)
{
	while (!s_stop)
	{
		if (OsFile::exists("client.cfg"))
		{
			std::string const s = readOs("client.cfg");
			if (s != "[ClientGame]\n") __atomic_add_fetch(&s_threadErrors, 1, __ATOMIC_RELAXED);
			__atomic_add_fetch(&s_threadHits, 1, __ATOMIC_RELAXED);
		}
		else __atomic_add_fetch(&s_threadErrors, 1, __ATOMIC_RELAXED);
		IGNORE_RETURN(OsFile::exists("profiles/burst/none.iff"));
	}
	return 0;
}

int main()
{
	char cwd[256];
	CHECK(getcwd(cwd, sizeof cwd) && !strcmp(cwd, "/swg"));
	int const g0 = __atomic_load_n(swg_userfs_generation(), __ATOMIC_ACQUIRE);
	CHECK(g0 > 0);   // attached

	// One archive-catalog row that the folder will shadow (its bytes are never fetched: no route here).
	CHECK(swg_archive_add("shadow.iff", "0123456789abcdef0123456789abcdef", 4000) == 1);
	CHECK(swg_archive_seal() == 1);

	// Staged input (a loose cfg) is a folder file like on the native disk.
	CHECK(OsFile::exists("client.cfg"));
	CHECK(OsFile::getFileSize("client.cfg") == 13);
	CHECK(readOs("./client.cfg") == "[ClientGame]\n");
	CHECK(readOs("CLIENT.CFG") == "[ClientGame]\n");

	// Missing, refused and directory names.
	CHECK(!OsFile::exists("local_machine_options.iff") && OsFile::getFileSize("local_machine_options.iff") == -1 && !OsFile::open("local_machine_options.iff"));
	CHECK(!OsFile::exists("../swg/client.cfg") && !OsFile::exists("/swg/client.cfg") && !OsFile::exists("c:client.cfg"));

	// Os::writeFile (CreateFile/WriteFile, as Iff::write) into a new directory tree, then case-variant reads.
	CHECK(Os::createDirectories("profiles/Acct/Galaxy"));
	CHECK(!OsFile::exists("profiles") && !OsFile::exists("profiles/acct"));
	CHECK(Os::writeFile("profiles/Acct/Galaxy/1234.uis", "settings-v1", 11));
	CHECK(OsFile::exists("profiles/acct/galaxy/1234.uis"));
	CHECK(readOs("Profiles\\ACCT\\galaxy\\1234.UIS") == "settings-v1");
	CHECK(__atomic_load_n(swg_userfs_generation(), __ATOMIC_ACQUIRE) > g0);

	// NTFS: a case variant opens the same file (no second entry) and the case first written is kept.
	CHECK(writeText("PROFILES/acct/GALAXY/1234.uis", "settings-v2-longer"));
	CHECK(countEntries("profiles") == 1 && countEntries("profiles/Acct/Galaxy") == 1);
	struct stat st;
	CHECK(stat("profiles/Acct/Galaxy/1234.uis", &st) == 0 && st.st_size == 18);
	CHECK(readOs("profiles/acct/galaxy/1234.uis") == "settings-v2-longer");
	CHECK(OsFile::getFileSize("profiles/acct/galaxy/1234.uis") == 18);

	// Open handle: live length (native GetFileSize(handle)), seek, short read at EOF.
	{
		OsFile *const f = OsFile::open("profiles/acct/galaxy/1234.uis", true);
		CHECK(f && f->length() == 18);
		char b[32] = {};
		f->seek(9);
		CHECK(f->read(b, 32) == 9 && !memcmp(b, "v2-longer", 9) && f->tell() == 18);
		CHECK(writeText("profiles/Acct/Galaxy/1234.uis", "+tail", "ab"));
		CHECK(f->length() == 23);
		delete f;
	}

	// No abort() is reachable from a missing, short, truncated or non-file folder entry: native returns failure or a
	// short read there. Directory names fail like a missing file; a file truncated under an open handle gives 0 bytes.
	CHECK(!OsFile::open("profiles/acct") && OsFile::getFileSize("profiles/acct") == -1);
	{
		CHECK(writeText("profiles/Acct/Galaxy/short.iff", "0123456789"));
		OsFile *const f = OsFile::open("profiles/acct/galaxy/short.iff");
		CHECK(f != 0);
		char b[16];
		CHECK(writeText("profiles/Acct/Galaxy/short.iff", "01"));   // truncated to 2 bytes while open
		f->seek(5);
		CHECK(f->read(b, 16) == 0 && f->tell() == 5);
		f->seek(0);
		CHECK(f->read(b, 16) == 2 && f->tell() == 2);
		CHECK(f->read(b, 16) == 0);
		CHECK(unlink("profiles/Acct/Galaxy/short.iff") == 0 && !OsFile::open("profiles/acct/galaxy/short.iff"));
		delete f;
	}

	// The folder shadows an archive member of the same name (no archive read happens: there is no route).
	CHECK(Os::writeFile("Shadow.IFF", "loose", 5));
	CHECK(OsFile::getFileSize("shadow.iff") == 5 && readOs("shadow.iff") == "loose");
	CHECK(unlink("shadow.iff") == 0);
	CHECK(OsFile::getFileSize("shadow.iff") == 4000);   // back to the catalog row

	// Unlink and rename are seen at once.
	CHECK(writeText("profiles/Acct/Galaxy/macros.tmp", "macro"));
	CHECK(rename("profiles/Acct/Galaxy/macros.tmp", "profiles/Acct/Galaxy/Macros.iff") == 0);
	CHECK(!OsFile::exists("profiles/acct/galaxy/macros.tmp") && readOs("profiles/acct/galaxy/macros.iff") == "macro");
	CHECK(writeText("profiles/Acct/Galaxy/x.tmp", "new"));
	CHECK(rename("profiles/Acct/Galaxy/x.tmp", "profiles/Acct/Galaxy/MACROS.IFF") == 0);   // replaces the case variant
	CHECK(countEntries("profiles/Acct/Galaxy") == 2 && readOs("profiles/acct/galaxy/macros.iff") == "new");
	CHECK(unlink("profiles/acct/galaxy/MACROS.iff") == 0 && !OsFile::exists("profiles/acct/galaxy/macros.iff"));
	// E5-587 (SYS sweep): a case-variant target of the other type is refused before anything is deleted, as on
	// NTFS (MoveFileEx file -> existing directory: ERROR_ACCESS_DENIED; rename(): EISDIR / ENOTDIR via musl), and
	// the target survives. FS.rename's mayDelete looks the target up through the case-insensitive dirOps.lookup.
	CHECK(mkdir("profiles/Acct/Galaxy/Keep", 0777) == 0 && writeText("profiles/Acct/Galaxy/Keep/a.txt", "a"));
	CHECK(writeText("profiles/Acct/Galaxy/f.tmp", "f"));
	errno = 0;
	CHECK(rename("profiles/Acct/Galaxy/f.tmp", "profiles/Acct/Galaxy/KEEP") == -1 && errno == EISDIR);
	CHECK(readOs("profiles/acct/galaxy/keep/a.txt") == "a" && readOs("profiles/acct/galaxy/f.tmp") == "f");
	CHECK(mkdir("profiles/Acct/Galaxy/emptydir", 0777) == 0 && writeText("profiles/Acct/Galaxy/Target.txt", "t"));
	errno = 0;
	CHECK(rename("profiles/Acct/Galaxy/emptydir", "profiles/Acct/Galaxy/TARGET.TXT") == -1 && errno == ENOTDIR);
	CHECK(readOs("profiles/acct/galaxy/target.txt") == "t");
	CHECK(mkdir("profiles/Acct/Galaxy/EmptyToo", 0777) == 0);
	errno = 0;
	CHECK(rename("profiles/Acct/Galaxy/f.tmp", "profiles/Acct/Galaxy/emptytoo") == -1 && errno == EISDIR);
	struct stat est;
	CHECK(stat("profiles/Acct/Galaxy/EmptyToo", &est) == 0 && S_ISDIR(est.st_mode));
	CHECK(unlink("profiles/Acct/Galaxy/f.tmp") == 0 && unlink("profiles/Acct/Galaxy/Target.txt") == 0 && unlink("profiles/Acct/Galaxy/Keep/a.txt") == 0);
	CHECK(rmdir("profiles/Acct/Galaxy/Keep") == 0 && rmdir("profiles/Acct/Galaxy/emptydir") == 0 && rmdir("profiles/Acct/Galaxy/EmptyToo") == 0);

	// The real reader path: Iff::write (Os::writeFile) then TreeFile SearchAbsolute -> OsFile -> Iff::open,
	// as OptionManager::save/load does for local_machine_options.iff.
	ExitChain::install();
	FileStreamerFile::install();
	FileStreamer::install(false);
	OsFile::install();
	MemoryFile::install();
	ZlibFile::install();
	TreeFile::addSearchAbsolute(0);
	{
		Iff out(1024);
		out.insertForm(TAG(O,P,T,N));
		out.insertChunk(TAG_0001);
		out.insertChunkData(static_cast<int32>(42));
		out.insertChunkString("ClientGraphics");
		out.exitChunk(TAG_0001);
		out.exitForm(TAG(O,P,T,N));
		CHECK(out.write("local_machine_options.iff", true));
	}
	CHECK(TreeFile::exists("local_machine_options.iff"));
	CHECK(Iff::isValid("local_machine_options.iff"));
	{
		Iff in;
		CHECK(in.open("local_machine_options.iff", true));
		CHECK(in.getCurrentName() == TAG(O,P,T,N));
		in.enterForm(TAG(O,P,T,N));
		in.enterChunk(TAG_0001);
		CHECK(in.read_int32() == 42);
		char text[32];
		in.read_string(text, sizeof text);
		CHECK(!strcmp(text, "ClientGraphics"));
		in.exitChunk(TAG_0001);
		in.exitForm(TAG(O,P,T,N));
	}

	// Concurrent lookups (FileStreamer / AsynchronousLoader threads) while this thread keeps changing names.
	pthread_t threads[4];
	for (pthread_t &t : threads) CHECK(pthread_create(&t, 0, reader, 0) == 0);
	for (int i = 0; i < 200; ++i)
	{
		char name[64], body[32];
		snprintf(name, sizeof name, "profiles/Burst/f%03d.iff", i);
		snprintf(body, sizeof body, "burst %d", i);
		if (i == 0) CHECK(Os::createDirectories("profiles/Burst"));
		CHECK(writeText(name, body));
		CHECK(readOs(name) == body);
		if (i % 3 == 0) { CHECK(unlink(name) == 0); CHECK(!OsFile::exists(name)); }
	}
	s_stop = 1;
	for (pthread_t &t : threads) CHECK(pthread_join(t, 0) == 0);
	CHECK(s_threadErrors == 0 && s_threadHits > 0);
	CHECK(countEntries("profiles/Burst") == 133 && OsFile::exists("PROFILES/BURST/F199.IFF") && !OsFile::exists("profiles/burst/f198.iff"));

	printf("userfs_test: %d checks, %d failures, reader-thread hits %d\n", checks, fails, s_threadHits);
	return fails ? 1 : 0;
}
