// osfile_opfs_test: archive reads through the OPFS reader pthread, content-addressed
// copies (swg-archives/v1-<sha256>, pinned per row by swg_archive_opfs_pin; protocol, board 18:03).
// Mock OPFS (pre-js, files from the runner, digests in $SWG_OPFS_PINS):
//   a.tre        pinned to its digest; copy v1-<sha a>                         -> served from OPFS, no Range pull
//   b.tre        not pinned; copies v1-<sha b> and raw "b.tre" exist           -> Range path (never opened)
//   c.tre        pinned to a digest that names no copy (wrong hex)              -> Range path
//   e.tre        replaced archive of the same size: the store holds the OLD bytes as raw "e.tre" and v1-<sha old>;
//                the catalog pins the NEW digest                               -> Range path, new bytes
//   poison-d.tre pinned; copy throws at or past 1 MiB                           -> OPFS below, Range path above
//   dir/x.iff    loose row: pin refused
// Also: off (same binary, no enable) = all Range pulls; pin validation (index, name, hex, before seal/after enable);
// 4 threads on a.tre; enabling twice refused; every byte equals the archive content on every path.
// Exit 0 = pass. Runner: run-osfile-opfs64.sh. An OsFile without swg_archive_opfs_pin links (weak) and fails.
#include "sharedFoundation/FirstSharedFoundation.h"
#include "sharedFile/OsFile.h"
#include <emscripten/emscripten.h>
#include <emscripten/em_js.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static int fails, checks;
static pthread_mutex_t s_lock = PTHREAD_MUTEX_INITIALIZER;
#define CHECK(c) do { pthread_mutex_lock(&s_lock); ++checks; if (!(c)) { if (fails < 30) fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } pthread_mutex_unlock(&s_lock); } while (0)

static int32_t s_counter[2];
extern "C" EMSCRIPTEN_KEEPALIVE int32_t *osfile_opfs_counter() { return s_counter; }
extern "C" int swg_archive_add(const char *, const char *, int);
extern "C" int swg_archive_seal();
extern "C" int swg_archive_opfs_enable() __attribute__((weak));
extern "C" int swg_archive_opfs_pin(int, char const *) __attribute__((weak));
extern "C" void swg_archive_opfs_stats(int *) __attribute__((weak));
// The shared archive block cache (FILES-01) sits in front of every archive read; this test measures the OPFS layer
// behind it, so the cache is cut to nothing first (an OsFile without the cache has no such export).
extern "C" double swg_archive_cache_limit(double) __attribute__((weak));
EM_JS(void, pinOf, (char const *key, char *out), {
	key = Number(key); out = Number(out);   // wasm64: pointers arrive as BigInt
	const v = JSON.parse(process.env.SWG_OPFS_PINS || '{}')[UTF8ToString(key)] || '';
	stringToUTF8(v, out, 65);
});
EM_JS_DEPS(osfile_opfs_test, "$UTF8ToString,$stringToUTF8");

static inline unsigned char expected(uint32_t k, uint32_t o) { return static_cast<unsigned char>(((o ^ (o >> 13)) * 0x5bd1e995u + k * 131u) >> 16); }
static int pulls() { return __atomic_load_n(&s_counter[0], __ATOMIC_ACQUIRE); }
static void stats(int *v) { if (swg_archive_opfs_stats) swg_archive_opfs_stats(v); else memset(v, 0, 4 * sizeof(int)); }
static int pin(int i, char const *hex) { return swg_archive_opfs_pin ? swg_archive_opfs_pin(i, hex) : -1; }

struct Row { char const *name; uint32_t k; int size; };
static Row const kRows[] = { {"a.tre", 1, 3 * 1048576 + 123}, {"b.tre", 2, 2097152}, {"c.tre", 3, 2097152},
	{"e.tre", 5, 2097152}, {"poison-d.tre", 4, 2097152}, {"dir/x.iff", 7, 4096} };

static bool readAll(Row const &r)
{
	OsFile *f = OsFile::open(r.name);
	if (!f || f->length() != r.size) { delete f; return false; }
	unsigned char *buf = static_cast<unsigned char *>(malloc(131072));
	bool ok = true;
	for (int off = 0; off < r.size && ok; off += 131072) {
		int const n = r.size - off < 131072 ? r.size - off : 131072;
		f->seek(off);
		if (f->read(buf, n) != n) ok = false;
		for (int i = 0; ok && i < n; ++i) if (buf[i] != expected(r.k, off + i)) ok = false;
	}
	f->seek(0);
	for (int i = 0, off = 0; ok && i < 40 && off < r.size; ++i) {
		int n = 4 + i * 37; if (off + n > r.size) n = r.size - off;
		if (f->read(buf, n) != n) ok = false;
		for (int j = 0; ok && j < n; ++j) if (buf[j] != expected(r.k, off + j)) ok = false;
		off += n;
	}
	free(buf); delete f;
	return ok;
}

static void *randomReader(void *arg)
{
	uint32_t s = 0x9e3779b9u * (1 + static_cast<int>(reinterpret_cast<intptr_t>(arg)));
	Row const &r = kRows[0];
	OsFile *f = OsFile::open(r.name, true);
	unsigned char *buf = static_cast<unsigned char *>(malloc(204800));
	bool ok = f != 0;
	for (int i = 0; ok && i < 300; ++i) {
		s ^= s << 13; s ^= s >> 17; s ^= s << 5;
		int const off = static_cast<int>(s % (r.size - 1));
		int n = 1 + static_cast<int>((s >> 7) % 204800);
		if (off + n > r.size) n = r.size - off;
		f->seek(off);
		if (f->read(buf, n) != n) ok = false;
		for (int j = 0; ok && j < n; ++j) if (buf[j] != expected(r.k, off + j)) ok = false;
	}
	CHECK(ok);
	free(buf); delete f;
	return 0;
}

// One row's pass with the reader on: OPFS reads served and Range pulls taken.
static void pass(int row, int *served, int *ranged)
{
	int v[4]; int const p0 = pulls(); stats(v); int const s0 = v[2];
	CHECK(readAll(kRows[row]));
	stats(v); *served = v[2] - s0; *ranged = pulls() - p0;
	printf("%-13s %3d OPFS reads, %3d Range pulls\n", kRows[row].name, *served, *ranged);
}

int main()
{
	if (swg_archive_cache_limit) swg_archive_cache_limit(1);
	char hex[6][65];
	char const *keys[] = { "a", "b", "c", "e", "d", "x" };
	for (int i = 0; i < 6; ++i) pinOf(keys[i], hex[i]);
	CHECK(strlen(hex[0]) == 64 && strlen(hex[3]) == 64);
	CHECK(pin(0, hex[0]) == 0);   // before seal: refused
	int const rows = sizeof kRows / sizeof kRows[0];
	for (int i = 0; i < rows; ++i) {
		char id[33]; snprintf(id, sizeof id, "%028x%04x", 0xabc, kRows[i].k);
		CHECK(swg_archive_add(kRows[i].name, id, kRows[i].size) == 1);
	}
	CHECK(swg_archive_seal() == rows);
	int v[4], served, ranged;

	// Off (same binary): all Range pulls, no reader.
	int p0 = pulls();
	CHECK(readAll(kRows[0]));
	stats(v);
	CHECK(pulls() > p0 && v[0] == 0 && v[2] == 0);

	// Pin validation.
	char upper[65]; strcpy(upper, hex[0]); for (char *c = upper; *c; ++c) if (*c >= 'a' && *c <= 'f') *c -= 32;
	char shortHex[65]; strcpy(shortHex, hex[0]); shortHex[63] = 0;
	char longHex[67]; snprintf(longHex, sizeof longHex, "%s0", hex[0]);
	CHECK(pin(-1, hex[0]) == 0 && pin(rows, hex[0]) == 0);
	CHECK(pin(5, hex[0]) == 0);                       // loose row
	CHECK(pin(0, upper) == 0 && pin(0, shortHex) == 0 && pin(0, longHex) == 0 && pin(0, 0) == 0);
	CHECK(pin(0, hex[0]) == 1);
	CHECK(pin(2, "abababababababababababababababababababababababababababababababab") == 1);   // names no copy
	CHECK(pin(3, hex[3]) == 1);                       // e.tre's NEW digest; the store holds the old bytes
	CHECK(pin(4, hex[4]) == 1);
	// b.tre stays unpinned.

	CHECK(swg_archive_opfs_enable && swg_archive_opfs_enable() == 1);
	CHECK(pin(1, hex[1]) == 0);                       // after enable: refused
	for (int i = 0; i < 1000; ++i) { stats(v); if (v[0] != 1) break; usleep(10000); }
	stats(v);
	printf("reader status %d, copies opened %d\n", v[0], v[1]);
	CHECK(v[0] == 2 && v[1] == 2);                    // a.tre and poison-d only
	CHECK(!swg_archive_opfs_enable || swg_archive_opfs_enable() == 0);

	pass(0, &served, &ranged); CHECK(served > 0 && ranged == 0);    // correct pin: served
	pass(1, &served, &ranged); CHECK(served == 0 && ranged > 0);    // unpinned (raw and v1 copies exist)
	pass(2, &served, &ranged); CHECK(served == 0 && ranged > 0);    // wrong hex
	pass(3, &served, &ranged); CHECK(served == 0 && ranged > 0);    // same-size replaced archive
	stats(v); int const f0 = v[3];
	pass(4, &served, &ranged); CHECK(served > 0 && ranged > 0);     // copy fails at 1 MiB
	stats(v); CHECK(v[3] > f0);

	p0 = pulls();
	pthread_t t[4];
	for (intptr_t i = 0; i < 4; ++i) pthread_create(&t[i], 0, randomReader, reinterpret_cast<void *>(i));
	for (int i = 0; i < 4; ++i) pthread_join(t[i], 0);
	CHECK(pulls() == p0);

	printf("osfile_opfs_test: %d checks, %d failures\n", checks, fails);
	return fails ? 1 : 0;
}
