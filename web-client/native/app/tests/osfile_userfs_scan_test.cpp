// osfile_userfs_scan_test: a change of the writable folder's names must not
// cost a full rescan. Native CreateFile looks up one path; the port rescanned the whole folder recursively (lstat per
// entry) under one global mutex after every create, remove or rename, blocking every loader thread. Now
// library_swg_userfs.js journals each file add/remove and OsFile applies it to its index incrementally.
// Checks, with interleaved OsFile lookups (case-insensitive, as NTFS): 240 creates, removes and file renames are all
// seen at once with no full rescan; the directory rename and the lapped journal (300 creates with no lookup between)
// may each cost one rescan, and all is found. Rescans are counted independently of OsFile: the runner links with
// -Wl,--wrap=opendir and each opendir(".") (the folder root, where every rescan starts) is one.
// Runner: run-osfile-userfs-scan64.sh. Exit 0 = pass.
#include "sharedFoundation/FirstSharedFoundation.h"
#include "sharedFile/OsFile.h"
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include <dirent.h>
extern "C" DIR *__real_opendir(char const *);
static int s_rootScans;
extern "C" DIR *__wrap_opendir(char const *name) { if (name && !strcmp(name, ".")) __atomic_add_fetch(&s_rootScans, 1, __ATOMIC_RELAXED); return __real_opendir(name); }
static int fails, checks;
#define CHECK(c) do { ++checks; if (!(c)) { if (fails < 30) fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)
static int scans() { return __atomic_load_n(&s_rootScans, __ATOMIC_RELAXED); }
static bool put(char const *path, int bytes)
{
	FILE *const f = fopen(path, "wb");
	if (!f) return false;
	for (int i = 0; i < bytes; ++i) fputc('a' + i % 26, f);
	return fclose(f) == 0;
}
static void upper(char const *in, char *out) { for (; *in; ++in, ++out) *out = (*in >= 'a' && *in <= 'z') ? *in - 32 : *in; *out = 0; }

int main()
{
	char cwd[256]; CHECK(getcwd(cwd, sizeof cwd) && !strcmp(cwd, "/swg"));
	CHECK(!OsFile::exists("prime.txt"));   // first lookup builds the index
	int const s0 = scans();
	char path[128], up[128], to[128];
	int seen = 0, gone = 0, moved = 0;
	for (int i = 0; i < 240; ++i) {
		if (i % 40 == 0) { snprintf(path, sizeof path, "profiles/d%d", i / 40); mkdir("profiles", 0777); CHECK(mkdir(path, 0777) == 0); }
		snprintf(path, sizeof path, "profiles/d%d/File%03d.iff", i / 40, i);
		CHECK(put(path, 10 + i));
		upper(path, up);
		if (OsFile::exists(up) && OsFile::getFileSize(up) == 10 + i) ++seen;
		if (i % 3 == 0) { CHECK(unlink(path) == 0); if (!OsFile::exists(path)) ++gone; }
		else if (i % 5 == 0) {
			snprintf(to, sizeof to, "profiles/d%d/moved%03d.IFF", i / 40, i);
			CHECK(rename(path, to) == 0);
			upper(to, up);
			if (!OsFile::exists(path) && OsFile::exists(up) && OsFile::getFileSize(to) == 10 + i) ++moved;
		}
	}
	printf("creates seen %d/240, removes seen %d/80, renames seen %d/32, full rescans %d\n", seen, gone, moved, scans() - s0);
	CHECK(seen == 240 && gone == 80 && moved == 32);
	CHECK(scans() - s0 == 0);
	// A directory rename moves its files (a rescan is allowed).
	CHECK(rename("profiles/d1", "profiles/D9") == 0);
	CHECK(!OsFile::exists("profiles/d1/File041.iff") && OsFile::exists("PROFILES/d9/file041.iff"));
	int const s1 = scans();
	CHECK(s1 - s0 <= 1);
	// More changes than the journal holds, no lookup between: one rescan, everything found.
	mkdir("bulk", 0777);
	for (int i = 0; i < 300; ++i) { snprintf(path, sizeof path, "bulk/b%03d.txt", i); CHECK(put(path, 3)); }
	int found = 0;
	for (int i = 0; i < 300; ++i) { snprintf(path, sizeof path, "BULK/B%03d.TXT", i); found += OsFile::exists(path); }
	printf("bulk found %d/300, rescans for it %d\n", found, scans() - s1);
	CHECK(found == 300 && scans() - s1 <= 1);
	// And the journal resumes after the rescan.
	CHECK(put("bulk/after.txt", 1) && OsFile::exists("bulk/AFTER.txt"));
	CHECK(unlink("bulk/after.txt") == 0 && !OsFile::exists("bulk/after.txt"));
	CHECK(scans() - s1 <= 1);
	printf("osfile_userfs_scan_test: %d checks, %d failures\n", checks, fails);
	return fails ? 1 : 0;
}
