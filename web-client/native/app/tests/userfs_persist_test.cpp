// userfs_persist_test: what reaches IndexedDB, and how much.
// FILES-10: native data is in the OS cache once WriteFile returns and survives a crash of the process; the port
//   persisted a file only at close, so a long-open file (a log) was lost with the tab. Check: bytes written and
//   flushed to a still-open file are in the store within a few turns.
// FILES-14: native appends write only the new bytes; the port re-put the whole file at every close, so a chat log
//   appended in 100 rounds cost ~50x its size in IndexedDB traffic. Check: total bytes put for 100 appends of 8 KiB
//   stay under 3x the final size (whole-file rewrites: ~50x).
// Restore: a second mount of the same namespace (a reload) gets byte-identical files (chunked large file included).
// In-memory IndexedDB: userfs_persist_pre.js. Runner: run-userfs-persist64.sh. Exit 0 = pass.
#include <emscripten/emscripten.h>
#include <stdio.h>
#include <string.h>
#include <string>
#include <unistd.h>

static int fails, checks;
#define CHECK(c) do { ++checks; if (!(c)) { fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)
static double bytesPut() { return MAIN_THREAD_EM_ASM_DOUBLE({ return globalThis.__mockIdb.bytes; }); }
static int stored(int code) { return MAIN_THREAD_EM_ASM_INT({ return globalThis.__storedSize($0); }, code); }
static void turns() { usleep(30000); }
// Until nothing is being stored or queued any more (10 s at most). A fixed wait is not enough: the second of two quick writes is stored
// after the first one's transaction, and a reload in between rightly gets the file as it was before the second.
static bool settled()
{
	for (int i = 0; i < 1000; ++i, usleep(10000))
		if (MAIN_THREAD_EM_ASM_INT({ const m = Module.SWGUSERFS.mounts[0]; return !m.flushing && !m.ops.length && !m.timer; })) return true;
	return false;
}
static std::string slurp(char const *path)
{
	FILE *const f = fopen(path, "rb"); std::string s; if (!f) return "<none>";
	char b[4096]; size_t n; while ((n = fread(b, 1, sizeof b, f)) > 0) s.append(b, n); fclose(f); return s;
}

int main()
{
	// FILES-10: an open file's flushed bytes persist without a close.
	FILE *const log = fopen("long.log", "wb");
	CHECK(log != 0);
	std::string logText(1000, 'L');
	CHECK(fwrite(logText.data(), 1, logText.size(), log) == logText.size() && fflush(log) == 0);
	turns();
	printf("open file: %d bytes stored before close\n", stored(1));
	CHECK(stored(1) == 1000);

	// FILES-14: 100 appends of 8 KiB, open/append/close each time as ChatLogManager does.
	double const b0 = bytesPut();
	std::string expect;
	for (int r = 0; r < 100; ++r) {
		std::string chunk(8192, static_cast<char>('a' + r % 26));
		chunk[0] = '#'; chunk[8191] = '\n';
		FILE *const f = fopen("chat.txt", "ab");
		CHECK(f && fwrite(chunk.data(), 1, chunk.size(), f) == chunk.size() && fclose(f) == 0);
		expect += chunk;
		turns();
	}
	double const traffic = bytesPut() - b0;
	printf("chat log: final %zu bytes, IndexedDB traffic %.0f bytes (%.1fx)\n", expect.size(), traffic, traffic / expect.size());
	CHECK(stored(2) == static_cast<int>(expect.size()));
	CHECK(traffic <= 3.0 * expect.size());

	// More bytes on the open log, then close; a shrinking rewrite of the chat log.
	CHECK(fwrite("tail", 1, 4, log) == 4 && fclose(log) == 0);
	FILE *const t = fopen("chat.txt", "r+b");
	CHECK(t && ftruncate(fileno(t), 100000) == 0 && fseek(t, 70000, SEEK_SET) == 0 && fwrite("XYZ", 1, 3, t) == 3 && fclose(t) == 0);
	expect.resize(100000); expect.replace(70000, 3, "XYZ");
	CHECK(settled());

	// Reload: a second mount of the namespace restores both byte for byte.
	MAIN_THREAD_EM_ASM({ globalThis.__reattach(); });
	int state = 0;
	for (int i = 0; i < 200 && !(state = MAIN_THREAD_EM_ASM_INT({ return globalThis.__reattached; })); ++i) usleep(10000);
	CHECK(state == 1);
	CHECK(slurp("/swg2/long.log") == logText + "tail");
	std::string const back = slurp("/swg2/chat.txt");
	printf("restored chat.txt %zu bytes (expect %zu)\n", back.size(), expect.size());
	CHECK(back == expect);
	printf("userfs_persist_test: %d checks, %d failures\n", checks, fails);
	return fails ? 1 : 0;
}
