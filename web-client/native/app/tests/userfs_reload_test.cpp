// userfs_reload_test: a saved option file must survive a page reload.
// The live Rori run (200516): OK stored the new local_machine_options.iff, a refresh of the same origin and
// namespace brought back the original bytes. A reopen in the same instance does not catch that; this runs the client
// path across two page loads (two processes over one IndexedDB file, userfs_reload_pre.js):
//   load 1 (argv "write"): the file does not exist; write defaults (Os::writeFile, as Iff::write), then the "OK"
//            save with new bytes (same size, as a slider change), close, let the batch commit, exit.
//   load 2 (argv "read"): OsFile (TreeFile's route) and fopen must both see the OK bytes, and a small (one-row) file.
//   The runner also runs load 2 over a copy whose stored bytes are Int8Array, as 200516 saved them.
// Exit 0 = pass. Runner: run-userfs-reload64.sh.
#include "sharedFoundation/FirstSharedFoundation.h"
#include "sharedFoundation/Os.h"
#include "sharedFile/OsFile.h"
#include <emscripten/emscripten.h>
#include <stdio.h>
#include <string.h>
#include <string>
#include <unistd.h>

static int fails, checks;
#define CHECK(c) do { ++checks; if (!(c)) { fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)
static char const kName[] = "local_machine_options.iff";
static char const kSmall[] = "user_small.iff";
static std::string bytes(char fill, size_t n = 17448) { std::string s(n, fill); memcpy(&s[0], "FORM", 4); return s; }
static std::string viaOsFile(char const *name = kName)
{
	OsFile *const f = OsFile::open(name);
	if (!f) return "<none>";
	std::string s(static_cast<size_t>(f->length()), '\0');
	int const n = s.empty() ? 0 : f->read(&s[0], static_cast<int>(s.size()));
	delete f;
	s.resize(n < 0 ? 0 : n);
	return s;
}
static std::string viaStdio()
{
	FILE *const f = fopen(kName, "rb"); std::string s; if (!f) return "<none>";
	char b[4096]; size_t n; while ((n = fread(b, 1, sizeof b, f)) > 0) s.append(b, n); fclose(f); return s;
}
int main(int argc, char **argv)
{
	bool const write = argc > 1 && !strcmp(argv[1], "write");
	if (write) {
		CHECK(!OsFile::exists(kName));
		// Simulate an old profile with a stale launch file and an include no longer staged.
		CHECK(Os::writeFile("CLIENT.CFG", "stale", 5));
		CHECK(Os::writeFile("Options.INC", "stale", 5));
		std::string const defaults = bytes('d'), ok = bytes('k');
		CHECK(Os::writeFile(kName, defaults.data(), static_cast<int>(defaults.size())));
		usleep(100000);
		CHECK(viaOsFile() == defaults);
		CHECK(Os::writeFile(kName, ok.data(), static_cast<int>(ok.size())));   // OK pressed
		CHECK(viaOsFile() == ok);
		std::string const small = bytes('s', 600);
		CHECK(Os::writeFile(kSmall, small.data(), static_cast<int>(small.size())));   // one row, not chunked
		usleep(300000);   // several turns: the batch commits
		printf("load 1: wrote defaults then OK bytes\n");
	} else {
		std::string const ok = bytes('k');
		std::string const a = viaOsFile(), b = viaStdio();
		printf("load 2: OsFile %zu bytes (%s), fopen %zu bytes (%s)\n", a.size(), a == ok ? "OK bytes" : a[a.size() > 4 ? 4 : 0] == 'd' ? "DEFAULTS" : "other",
		       b.size(), b == ok ? "OK bytes" : "not OK bytes");
		CHECK(viaOsFile("client.cfg") == "[SharedFile]\n");
		CHECK(!OsFile::exists("options.inc"));
		CHECK(a == ok);
		CHECK(b == ok);
		CHECK(viaOsFile(kSmall) == bytes('s', 600));
	}
	printf("userfs_reload_test(%s): %d checks, %d failures\n", write ? "write" : "read", checks, fails);
	return fails ? 1 : 0;
}
