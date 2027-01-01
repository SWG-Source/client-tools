// osfile_cache_test: the archive read path must behave like cached local-disk reads.
// Native OsFile reads TRE/TOC files from the local disk through the OS page cache; the port turns every miss into a
// synchronous HTTP Range request (online run 5: 11,173 pulls / 25.8 s in one 46.6 s frame). This replays a modelled
// loading pattern: 2 threads interleave object loads across 4 archives (template, mesh, shader and texture
// clusters; repeated loads of shared assets; streamer-sized 128 KiB chunks for large members; one random-access
// cursor), then checks:
//   - every byte read equals the archive's content (the offline reader serves a deterministic pattern);
//   - archive pulls (counted by the reader, independent of OsFile) are at most 1/5 of the member reads (the modelled
//     load is mostly cold first touches, which must pull once on any cache);
//   - a warm replay of the same load (working set below the cap) costs at most 1% of its reads in pulls, as a
//     re-read through the native page cache costs no disk read (FILES-01, Claude FILES lane);
//   - the shared cache bound holds: resident <= cap throughout, including after the cap is cut to 2 MiB.
// Exit 0 = pass. Runner: run-osfile-cache64.sh (OsFile.cpp built with SWG_ARCHIVE_OFFLINE, reader in the pre-js).
#include "sharedFoundation/FirstSharedFoundation.h"
#include "sharedFoundation/Fatal.h"
#include "sharedFile/OsFile.h"
#include "ArchiveVfs.h"
#include <emscripten/emscripten.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int fails, checks;
static pthread_mutex_t s_lock = PTHREAD_MUTEX_INITIALIZER;
#define CHECK(c) do { pthread_mutex_lock(&s_lock); ++checks; if (!(c)) { if (fails < 20) fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } pthread_mutex_unlock(&s_lock); } while (0)

// Counters the pre-js reader bumps with Atomics (shared wasm memory, every thread): [0] pulls, [1] KiB pulled.
static int32_t s_counter[2];
extern "C" EMSCRIPTEN_KEEPALIVE int32_t *osfile_cache_counter() { return s_counter; }
// The new cache's counters; absent in the old OsFile (weak, so the old file still links and fails the cache checks).
extern "C" void swg_archive_cache_stats(double *) __attribute__((weak));
extern "C" double swg_archive_cache_limit(double) __attribute__((weak));

// Same pattern as the pre-js reader.
static inline unsigned char expected(uint32_t k, uint32_t o)
{
	uint32_t const v = (o ^ (o >> 13)) * 0x5bd1e995u + k * 131u;
	return static_cast<unsigned char>(v >> 16);
}

static int const kArchives = 4, kArchiveBytes = 24 * 1024 * 1024, kMembers = 4096;
struct Member { int offset, size; };
static Member s_members[kArchives][kMembers];

static uint32_t rnd(uint32_t &s) { s ^= s << 13; s ^= s >> 17; s ^= s << 5; return s; }

// Member sizes: mostly small (templates, shaders, meshes: 256 B - 24 KiB), every 16th large (textures, up to 512 KiB).
static void layout()
{
	uint32_t s = 12345;
	for (int a = 0; a < kArchives; ++a) {
		int off = 4096 + 16 * a;   // header area; members are not block-aligned
		for (int m = 0; m < kMembers; ++m) {
			int size = (m % 16 == 15) ? 65536 + static_cast<int>(rnd(s) % (448 * 1024)) : 256 + static_cast<int>(rnd(s) % (24 * 1024));
			if (off + size > kArchiveBytes) size = 64;
			if (off + size > kArchiveBytes) { size = 0; }
			s_members[a][m].offset = off;
			s_members[a][m].size = size;
			off += size;
		}
	}
}

struct Worker { int id; int loads; int reads; uint32_t seed; double resident_max; bool sampleBound; double cap; };

static bool g_hasStats;
static double resident()
{
	if (!g_hasStats) return 0;
	double v[8]; swg_archive_cache_stats(v); return v[4];
}

// One member: seek, then read as FileStreamer does (whole small members; 128 KiB chunks for large ones).
static void readMember(Worker &w, OsFile *f, int a, int m, unsigned char *buf)
{
	Member const &mem = s_members[a][m];
	if (mem.size <= 0) return;
	f->seek(mem.offset);
	int done = 0;
	while (done < mem.size) {
		int const n = mem.size - done > 131072 ? 131072 : mem.size - done;
		int const got = f->read(buf, n);
		++w.reads;
		CHECK(got == n);
		bool same = got == n;
		for (int i = 0; same && i < n; ++i) same = buf[i] == expected(a + 1, static_cast<uint32_t>(mem.offset + done + i));
		CHECK(same);
		if (w.sampleBound) { double const r = resident(); if (r > w.resident_max) w.resident_max = r; CHECK(r <= w.cap); }
		done += n;
	}
}

static char const *const kNames[kArchives] = {"data_a.tre", "data_b.tre", "data_c.tre", "data_d.tre"};

static void *run(void *p)
{
	Worker &w = *static_cast<Worker *>(p);
	unsigned char *const buf = static_cast<unsigned char *>(malloc(131072));
	OsFile *f[kArchives];
	for (int a = 0; a < kArchives; ++a) { f[a] = OsFile::open(kNames[a], a == 3); CHECK(f[a] != 0); }
	// Shared assets both threads keep coming back to (common shaders, templates).
	int recent[64][kArchives];
	int nrecent = 0;
	for (int l = 0; l < w.loads; ++l) {
		int center[kArchives];
		bool const reuse = nrecent > 8 && rnd(w.seed) % 100 < 40;
		int const pick = reuse ? static_cast<int>(rnd(w.seed) % nrecent) : 0;
		for (int a = 0; a < kArchives; ++a)
			center[a] = reuse ? recent[pick][a] : static_cast<int>(rnd(w.seed) % (kMembers - 16));
		if (!reuse) { int const slot = nrecent < 64 ? nrecent++ : static_cast<int>(rnd(w.seed) % 64); for (int a = 0; a < kArchives; ++a) recent[slot][a] = center[a]; }
		// One object load: a cluster of neighbouring members from each archive, archives interleaved.
		int const per[kArchives] = {2 + static_cast<int>(rnd(w.seed) % 3), 2 + static_cast<int>(rnd(w.seed) % 4), 2 + static_cast<int>(rnd(w.seed) % 3), 1 + static_cast<int>(rnd(w.seed) % 2)};
		for (int step = 0; step < 5; ++step)
			for (int a = 0; a < kArchives; ++a)
				if (step < per[a]) readMember(w, f[a], a, center[a] + step, buf);
	}
	for (int a = 0; a < kArchives; ++a) delete f[a];
	free(buf);
	return 0;
}

static int runPhase(int loads, uint32_t seed, bool sampleBound, double cap, int &reads)
{
	Worker w[2] = {{0, loads, 0, seed, 0, sampleBound, cap}, {1, loads, 0, seed * 7 + 1, 0, sampleBound, cap}};
	pthread_t t[2];
	for (int i = 0; i < 2; ++i) CHECK(pthread_create(&t[i], 0, run, &w[i]) == 0);
	for (int i = 0; i < 2; ++i) pthread_join(t[i], 0);
	reads = w[0].reads + w[1].reads;
	return 0;
}

int main()
{
	FatalSetThrowExceptions(true);
	layout();
	for (int a = 0; a < kArchives; ++a) {
		char id[33];
		snprintf(id, sizeof id, "%028x%04x", 0, a + 1);
		CHECK(swg_archive_add(kNames[a], id, kArchiveBytes) == 1);
	}
	CHECK(swg_archive_seal() == kArchives);
	g_hasStats = swg_archive_cache_stats != 0 && swg_archive_cache_limit != 0;
	CHECK(g_hasStats);

	// Phase 1: default cap.
	double const cap1 = g_hasStats ? swg_archive_cache_limit(0) : 0;
	int reads1 = 0;
	runPhase(400, 2463534242u, g_hasStats, cap1 > 0 ? cap1 : 1e18, reads1);
	int const pulls1 = __atomic_load_n(&s_counter[0], __ATOMIC_SEQ_CST);
	int const kib1 = __atomic_load_n(&s_counter[1], __ATOMIC_SEQ_CST);
	printf("phase1: member reads %d, archive pulls %d (%d KiB), reduction %.1fx\n", reads1, pulls1, kib1, pulls1 ? double(reads1) / pulls1 : 0.0);
	CHECK(pulls1 > 0 && pulls1 * 5 <= reads1);
	// Phase 1b: replay the same load warm. Native: page-cache hits, no disk reads.
	{
		int readsW = 0;
		int const before = __atomic_load_n(&s_counter[0], __ATOMIC_SEQ_CST);
		runPhase(400, 2463534242u, false, 1e18, readsW);
		int const pullsW = __atomic_load_n(&s_counter[0], __ATOMIC_SEQ_CST) - before;
		printf("phase1b warm replay: member reads %d, archive pulls %d\n", readsW, pullsW);
		CHECK(readsW == reads1 && pullsW * 100 <= readsW);
	}
	if (g_hasStats) {
		double v[8]; swg_archive_cache_stats(v);
		printf("phase1 cache: pulls %.0f, hits %.0f, misses %.0f, resident %.0f, peak %.0f, cap %.0f, evictions %.0f\n", v[0], v[2], v[3], v[4], v[5], v[6], v[7]);
		CHECK(v[0] == __atomic_load_n(&s_counter[0], __ATOMIC_SEQ_CST));
		CHECK(v[5] <= v[6] && v[4] <= v[6]);
		CHECK(v[6] >= 64.0 * 1024 * 1024 && v[6] <= 128.0 * 1024 * 1024);   // default within the 64-128 MiB brief
	}

	// Phase 2: cap cut to 2 MiB (evicts at once); bytes stay right and the bound holds on every read.
	if (g_hasStats) {
		double const cap2 = 2.0 * 1024 * 1024;
		CHECK(swg_archive_cache_limit(cap2) == cap2);
		CHECK(resident() <= cap2);
		int reads2 = 0;
		int const before = __atomic_load_n(&s_counter[0], __ATOMIC_SEQ_CST);
		runPhase(150, 88172645u, true, cap2, reads2);
		double v[8]; swg_archive_cache_stats(v);
		printf("phase2 (2 MiB cap): member reads %d, pulls %d, resident %.0f, evictions %.0f\n", reads2, __atomic_load_n(&s_counter[0], __ATOMIC_SEQ_CST) - before, v[4], v[7]);
		CHECK(v[4] <= cap2 && v[7] > 0);
		CHECK(swg_archive_cache_limit(96.0 * 1024 * 1024) == 96.0 * 1024 * 1024);
	}

	// R2-FILES-09: one 8,000,000-byte member read as FileStreamerThread does (128 KiB chunks, resubmitted in order) through
	// a random-access open, on a cold cache. One Range request per chunk was 61 pulls; one per 512 KiB is 16-17.
	if (g_hasStats) {
		CHECK(swg_archive_cache_limit(1) == 1);   // empties the cache
		CHECK(swg_archive_cache_limit(96.0 * 1024 * 1024) == 96.0 * 1024 * 1024);
		int const at = 5000011, size = 8000000;
		static unsigned char b[131072];
		OsFile *const f = OsFile::open(kNames[2], true);
		int before = __atomic_load_n(&s_counter[0], __ATOMIC_SEQ_CST), kib = __atomic_load_n(&s_counter[1], __ATOMIC_SEQ_CST);
		bool same = true; int reads = 0, most = 0;
		for (int done = 0; done < size; ++reads) {
			int const n = size - done > 131072 ? 131072 : size - done, p = __atomic_load_n(&s_counter[0], __ATOMIC_SEQ_CST);
			f->seek(at + done);
			same = same && f->read(b, n) == n;
			for (int i = 0; same && i < n; ++i) same = b[i] == expected(3, static_cast<uint32_t>(at + done + i));
			int const d = __atomic_load_n(&s_counter[0], __ATOMIC_SEQ_CST) - p; if (d > most) most = d;
			done += n;
		}
		CHECK(same);
		int const pulls = __atomic_load_n(&s_counter[0], __ATOMIC_SEQ_CST) - before;
		printf("large member: %d bytes in %d chunks, %d pulls (%d KiB), at most %d in one chunk\n", size, reads, pulls, __atomic_load_n(&s_counter[1], __ATOMIC_SEQ_CST) - kib, most);
		CHECK(pulls <= 18 && most == 1);
		// A large texture (671 KB).
		before = __atomic_load_n(&s_counter[0], __ATOMIC_SEQ_CST); kib = __atomic_load_n(&s_counter[1], __ATOMIC_SEQ_CST);
		for (int done = 0, n; done < 687104; done += n) { n = 687104 - done > 131072 ? 131072 : 687104 - done; f->seek(20000003 + done); CHECK(f->read(b, n) == n); }
		printf("median texture: %d pulls (%d KiB)\n", __atomic_load_n(&s_counter[0], __ATOMIC_SEQ_CST) - before, __atomic_load_n(&s_counter[1], __ATOMIC_SEQ_CST) - kib);
		CHECK(__atomic_load_n(&s_counter[0], __ATOMIC_SEQ_CST) - before <= 2);
		// Random small reads through the same kind of open still fetch only their own block.
		before = __atomic_load_n(&s_counter[0], __ATOMIC_SEQ_CST); kib = __atomic_load_n(&s_counter[1], __ATOMIC_SEQ_CST);
		for (int i = 0; i < 8; ++i) { f->seek(i * 131072 + 100); CHECK(f->read(b, 1000) == 1000); }
		CHECK(__atomic_load_n(&s_counter[1], __ATOMIC_SEQ_CST) - kib == (__atomic_load_n(&s_counter[0], __ATOMIC_SEQ_CST) - before) * 64);
		delete f;
	}

	// Read past EOF and a member straddling the last block stay exact.
	{
		OsFile *const f = OsFile::open(kNames[0]);
		unsigned char b[300];
		f->seek(kArchiveBytes - 100);
		CHECK(f->read(b, 300) == 100);
		bool same = true;
		for (int i = 0; i < 100; ++i) same = same && b[i] == expected(1, static_cast<uint32_t>(kArchiveBytes - 100 + i));
		CHECK(same);
		CHECK(f->read(b, 10) == 0 && f->tell() == kArchiveBytes);
		delete f;
	}

	printf("osfile_cache_test: %d checks, %d failures\n", checks, fails);
	return fails ? 1 : 0;
}
