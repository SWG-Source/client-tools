// osfile_ahead_test: OsFile::willRead changes how fast a large member arrives, and nothing else.
// Exit 0 = pass. Runner: run-osfile-ahead64.sh.
#include "sharedFoundation/FirstSharedFoundation.h"
#include "sharedFoundation/Fatal.h"
#include "sharedFile/OsFile.h"
#include "ArchiveVfs.h"
#include <emscripten/emscripten.h>
#include <emscripten/threading.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
static int fails;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); __atomic_add_fetch(&fails, 1, __ATOMIC_SEQ_CST); } } while (0)
static int32_t s_c[6];   // pulls, KiB, delay ms | 256 = helpers fail, pulls outside the allowed range, range from, range to
static __thread int s_reader;
extern "C" EMSCRIPTEN_KEEPALIVE int32_t *ahead_shared() { return s_c; }
extern "C" EMSCRIPTEN_KEEPALIVE int ahead_is_reader() { return s_reader; }
extern "C" int swg_archive_ahead(int); extern "C" void swg_archive_ahead_stats(double *); extern "C" double swg_archive_cache_limit(double);
extern "C" void swg_archive_cache_stats(double *);
static int const kBytes = 48 * 1024 * 1024 + 777, kChunk = 131072;
static char const *const kNames[2] = {"data_a.tre", "data_b.tre"};
static unsigned char expected(uint32_t k, uint32_t o) { return static_cast<unsigned char>(((o ^ (o >> 13)) * 0x5bd1e995u + k * 131u) >> 16); }
static void cold(double cap = 96.0 * 1024 * 1024) { swg_archive_cache_limit(1); swg_archive_cache_limit(cap); }
static int get(int i) { return __atomic_load_n(&s_c[i], __ATOMIC_SEQ_CST); }
static void set(int i, int v) { __atomic_store_n(&s_c[i], v, __ATOMIC_SEQ_CST); }
// As FileStreamerThread::processRead does: seek, announce at the first piece, 128 KiB pieces.
static bool member(OsFile *f, int a, int at, int size)
{
	static __thread unsigned char b[131072];
	int const end = at + size < kBytes ? at + size : kBytes;
	for (int o = at; o < at + size; o += kChunk) {
		int const n = at + size - o < kChunk ? at + size - o : kChunk, have = end - o < 0 ? 0 : end - o < n ? end - o : n;
		f->seek(o);
		if (o == at && size > kChunk) f->willRead(size);
		int const got = f->read(b, n);
		if (got != have) return false;
		for (int i = 0; i < got; ++i) if (b[i] != expected(a + 1, static_cast<uint32_t>(o + i))) return false;
		if (got < n) break;
	}
	return true;
}
struct Two { int id; bool ok; };
static void *two(void *p)
{
	Two &t = *static_cast<Two *>(p); s_reader = 1; t.ok = true;
	uint32_t s = 99 + t.id;
	OsFile *f[2] = {OsFile::open(kNames[0], true), OsFile::open(kNames[1], true)};
	for (int i = 0; i < 120 && t.ok; ++i) {
		s ^= s << 13; s ^= s >> 17; s ^= s << 5;
		int const a = s & 1, size = (s >> 8) % 4 ? 1 + static_cast<int>((s >> 4) % 3000000) : 1 + static_cast<int>((s >> 4) % 60000);
		if (i % 3 == 0) f[a]->prefetch(static_cast<int>(((i + 3) * 911111) % 40000000), size);
		// Both threads often want the same place at the same moment.
		int const at = (s >> 1) % 3 ? static_cast<int>((i * 911111) % 40000000) : static_cast<int>(s % 44000000);
		t.ok = member(f[a], a, at, size);
	}
	delete f[0]; delete f[1];
	return 0;
}
// Requests left over from the step before must not be counted in the next one.
static void drain() { for (int last = -1, same = 0; same < 6;) { emscripten_thread_sleep(20); int const n = get(0); same = n == last ? same + 1 : 0; last = n; } }
static void pair(char const *what)
{
	Two t[2] = {{0, false}, {1, false}}; pthread_t h[2]; double const t0 = emscripten_get_now();
	for (int i = 0; i < 2; ++i) CHECK(pthread_create(&h[i], 0, two, &t[i]) == 0);
	for (int i = 0; i < 2; ++i) { pthread_join(h[i], 0); CHECK(t[i].ok); }
	double v[4]; swg_archive_ahead_stats(v);
	printf("%s: %.0f ms, helpers fetched %.0f, taken over %.0f, waited %.0f, failed %.0f\n", what, emscripten_get_now() - t0, v[0], v[1], v[2], v[3]);
}
int main()
{
	FatalSetThrowExceptions(true); s_reader = 1;
	for (int a = 0; a < 2; ++a) { char id[33]; snprintf(id, sizeof id, "%028x%04x", 0, a + 1); CHECK(swg_archive_add(kNames[a], id, kBytes) == 1); }
	// A small pack (1.5 MB) and a loose file of the same size.
	static int const kSmall = 1500000; { char id[33]; snprintf(id, sizeof id, "%028x%04x", 0, 3); CHECK(swg_archive_add("small.tre", id, kSmall) == 1); snprintf(id, sizeof id, "%028x%04x", 0, 4); CHECK(swg_archive_add("loose.dds", id, kSmall) == 1); }
	CHECK(swg_archive_seal() == 4);
	set(4, 0); set(5, 0x7fffffff);
	OsFile *f = OsFile::open(kNames[0], true);
	// Same bytes, same amount fetched, nothing outside the member's own blocks, and sooner.
	int const at = 5000011, size = 5600000; double ms[2]; int pulls[2], kib[2];
	for (int on = 0; on < 2; ++on) {
		swg_archive_ahead(on); double best = 1e9;
		for (int rep = 0; rep < 3; ++rep) {
			cold(); set(2, 12); set(4, at / 65536 * 65536); set(5, ((at + size - 1) / 65536 + 1) * 65536); set(3, 0); set(0, 0); set(1, 0);
			double const t0 = emscripten_get_now(); CHECK(member(f, 0, at, size)); double const d = emscripten_get_now() - t0; if (d < best) best = d;
			pulls[on] = get(0); kib[on] = get(1); CHECK(get(3) == 0);
		}
		ms[on] = best;
		printf("5.6 MB member, helpers %s: %.0f ms, %d requests, %d KiB\n", on ? "on" : "off", ms[on], pulls[on], kib[on]);
	}
	CHECK(kib[0] == kib[1] && pulls[0] == pulls[1]);
	CHECK(ms[1] < ms[0] * 0.6);
	set(4, 0); set(5, 0x7fffffff); set(2, 1);
	// A 400 KB member: one request, not one for the first piece and one for the rest.
	cold(); set(0, 0); CHECK(member(f, 0, 65536 * 9, 400000)); CHECK(get(0) == 1);
	// After the announced read the same range is read as before: a small read fetches its own block only.
	cold(); set(0, 0); set(1, 0); { unsigned char b[100]; f->seek(65536 * 9 + 5); CHECK(f->read(b, 100) == 100); CHECK(get(1) == 64); }
	// The end of the archive, and an announcement past it.
	cold(); CHECK(member(f, 0, kBytes - 2000000, 2500000)); cold(); CHECK(member(f, 0, kBytes - 10, 200000));
	f->seek(kBytes); f->willRead(300000); f->willRead(-1); f->willRead(0);
	// Announced, then something else is read: no hang, right bytes, and the queue empties.
	for (int i = 0; i < 40; ++i) { f->seek(i * 1000000); f->willRead(3000000); }
	CHECK(member(f, 0, 77, 900000));
	// Prefetch: several members at once, then read in another order. Every span is fetched exactly once.
	{
		static int const at[6] = {1000003, 9000001, 17000009, 21000000, 30000033, 41000077}, size[6] = {3000000, 700000, 90, 5600000, 131072, 2000000};
		double t[2];
		for (int on = 0; on < 2; ++on) {
			drain(); cold(); set(2, 12); set(1, 0); double const t0 = emscripten_get_now();
			if (on) for (int i = 0; i < 6; ++i) CHECK(f->prefetch(at[i], size[i]));
			CHECK(f->tell() != at[5]);
			static int const o[6] = {3, 0, 5, 2, 1, 4};
			for (int k = 0; k < 6; ++k) CHECK(member(f, 0, at[o[k]], size[o[k]]));
			t[on] = emscripten_get_now() - t0; if (!on) kib[0] = get(1); else CHECK(get(1) == kib[0]);
		}
		printf("six members: %.0f ms, prefetched %.0f ms, %d KiB each\n", t[0], t[1], kib[0]); CHECK(t[1] < t[0]);
		set(2, 1); cold(); CHECK(!f->prefetch(0, 40000000)); CHECK(!f->prefetch(-5, 10)); CHECK(!f->prefetch(kBytes, 10)); CHECK(!f->prefetch(5, 0));
		// A third of the cache is the bound; what is refused is simply read later, and the bound opens again.
		int taken = 0; for (int i = 0; i < 12; ++i) taken += f->prefetch(i * 4000000, 3900000); CHECK(taken >= 7 && taken < 12);
		for (int i = 0; i < 12; ++i) CHECK(member(f, 0, i * 4000000, 3900000));
		cold(); CHECK(f->prefetch(100, 3900000)); CHECK(member(f, 0, 100, 3900000));
	}
	// Small reads all over the small pack: three requests for all of it, then none, however much else is read.
	{
		drain(); cold(); OsFile *g = OsFile::open("small.tre", true), *l = OsFile::open("loose.dds", true); unsigned char b[300]; double v[8];
		for (int round = 0; round < 3; ++round) {
			set(0, 0); bool same = true;
			for (int o = 0; o < kSmall; o += 7001) { int const n = kSmall - o < 300 ? kSmall - o : 300; g->seek(o); same = same && g->read(b, n) == n; for (int i = 0; same && i < n; ++i) same = b[i] == expected(3, static_cast<uint32_t>(o + i)); }
			CHECK(same); CHECK(get(0) == (round ? 0 : 3)); cold(); for (int i = 0; i < 10; ++i) CHECK(member(f, 0, i * 4000000, 3900000));
		}
		set(0, 0); l->seek(700000); CHECK(l->read(b, 300) == 300); cold(); l->seek(700000); CHECK(l->read(b, 300) == 300); CHECK(get(0) == 2);   // loose files are not kept
		swg_archive_cache_stats(v); CHECK(v[5] <= 96.0 * 1024 * 1024 && v[4] <= v[6]);
		delete g; delete l;
	}
	pair("two readers");
	cold(2.0 * 1024 * 1024); pair("two readers, 2 MiB cache"); { double v[8]; swg_archive_cache_stats(v); CHECK(v[4] <= v[6]); }
	cold(12.0 * 1024 * 1024); pair("two readers, 12 MiB cache");
	{ double a[4], b[4]; swg_archive_ahead_stats(a); cold(); set(2, 1 | 256); pair("every helper request fails"); swg_archive_ahead_stats(b); CHECK(b[3] > a[3]); CHECK(b[0] == a[0]); }
	set(2, 1); swg_archive_ahead(0); { double a[4], b[4]; swg_archive_ahead_stats(a); cold(); pair("helpers off"); swg_archive_ahead_stats(b); CHECK(b[0] == a[0]); }
	delete f;
	printf(fails ? "FAILED %d\n" : "PASS\n", fails); return fails ? 1 : 0;
}
