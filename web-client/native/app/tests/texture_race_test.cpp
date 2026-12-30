// texture_race_test.cpp: red/green test for the 09d72bdb4 texture reference-race port (wasm64, pthreads).
//
// Links the real Texture.cpp and TextureList.cpp (either tree 174007 as is, or the patched copies) with
// test stand-ins for file I/O (TreeFile::open serves a 1x1 A8R8G8B8 DDS) and the renderer
// (Graphics::createTextureData returns a heap-backed fake). Nothing else in the engine is exercised.
//
// Game threads repeatedly fetch a named texture and release it (TextureList::fetch / Texture::release).
// A loader thread does what AsynchronousLoader does: TextureList::asynchronousLoaderFetchNoCreate then
// TextureList::asynchronousLoaderRelease on the same names. Each fetch is checked against a live set,
// so the test fails if any thread is handed a texture that has already been deleted.
//
// Exit status: 0 = every invariant held; 1 = invariant broken; anything else = engine FATAL or crash.
#define private public   // test only: reach TextureList's private loader entry points
#include "clientGraphics/FirstClientGraphics.h"
#include "clientGraphics/Texture.h"
#include "clientGraphics/TextureList.h"
#undef private
#include "clientGraphics/Graphics.h"
#include "clientGraphics/Dds.h"
#include "sharedFile/TreeFile.h"
#include "sharedFoundation/CrcString.h"
#include "sharedFoundation/ExitChain.h"
#include "sharedFoundation/LessPointerComparator.h"
#include "fileInterface/AbstractFile.h"

#include <pthread.h>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <set>
#include <map>
#include <vector>

namespace TextureListNamespace   // the cache TextureList.cpp defines (same declaration)
{
	typedef std::map<CrcString const *, Texture *, LessPointerComparator> NamedContainer;
	extern NamedContainer *ms_namedTextures;
}
using TextureListNamespace::ms_namedTextures;

namespace
{
	// STLport build: no <atomic>/<mutex>/<thread>; use pthreads and the compiler's atomic builtins.
	long g_constructed, g_destroyed, g_staleFetches, g_fatals;
	inline void bump(long &v) { __atomic_fetch_add(&v, 1, __ATOMIC_SEQ_CST); }
	inline long get(long const &v) { return __atomic_load_n(&v, __ATOMIC_SEQ_CST); }
	pthread_mutex_t g_liveMutex = PTHREAD_MUTEX_INITIALIZER;
	struct LiveLock { LiveLock() { pthread_mutex_lock(&g_liveMutex); } ~LiveLock() { pthread_mutex_unlock(&g_liveMutex); } };
	std::set<void const *> g_live;   // textures whose graphics data exists (constructed, not yet deleted)

	bool isLive(void const *t) { LiveLock l; return g_live.count(t) != 0; }

	class MemoryDds : public AbstractFile
	{
		unsigned char m_bytes[4 + sizeof(DDS::DDS_HEADER) + 4];
		int m_pos;
	public:
		MemoryDds() : AbstractFile(AbstractFile::PriorityData), m_pos(0)
		{
			std::memset(m_bytes, 0, sizeof(m_bytes));
			std::memcpy(m_bytes, "DDS ", 4);
			DDS::DDS_HEADER h;
			std::memset(&h, 0, sizeof(h));
			h.dwSize = sizeof(h);
			h.dwHeight = 1;
			h.dwWidth = 1;
			h.dwMipMapCount = 1;
			h.ddspf = DDS::DDSPF_A8R8G8B8;
			std::memcpy(m_bytes + 4, &h, sizeof(h));
		}
		bool isOpen() const { return true; }
		int length() const { return static_cast<int>(sizeof(m_bytes)); }
		int tell() const { return m_pos; }
		bool seek(SeekType, int offset) { m_pos += offset; return true; }
		int read(void *dst, int n) { int const k = (std::min)(n, length() - m_pos); std::memcpy(dst, m_bytes + m_pos, k); m_pos += k; return k; }
		int write(int, void const *) { return 0; }
		void close() {}
	};
}

// The friend name LockData grants; this is the test's renderer stand-in.
class Gl08TextureData : public TextureGraphicsData
{
	Texture const *m_owner;
	unsigned char m_pixels[64];
public:
	explicit Gl08TextureData(Texture const &t) : m_owner(&t)
	{
		LiveLock l;
		g_live.insert(m_owner);
		bump(g_constructed);
	}
	~Gl08TextureData()
	{
		LiveLock l;
		g_live.erase(m_owner);
		bump(g_destroyed);
	}
	void copyFrom(int, TextureGraphicsData const &, int, int, int, int, int, int, int, int) {}
	TextureFormat getNativeFormat() const { return TF_ARGB_8888; }
	void lock(LockData &d) { d.m_pitch = d.m_width * 4; d.m_slicePitch = d.m_pitch * d.m_height; d.m_pixelData = m_pixels; }
	void unlock(LockData &d) { d.m_pixelData = 0; }
};

TextureGraphicsData *Graphics::createTextureData(Texture const &t, TextureFormat const *, int) { return new Gl08TextureData(t); }
// Texture::~Texture notifies the renderer before it drops its graphics data.
void Graphics::textureGone(Texture const &t) { if (!isLive(&t)) bump(g_staleFetches); }
// This renderer has no global textures. A one-mip fixture must never defer its upload.
void Graphics::releaseAllGlobalTextures() {}
extern "C" void *swg_texture_source_new(char const *, int, int, unsigned char *)
{
	std::fprintf(stderr, "FAIL: unexpected deferred texture upload\n");
	std::abort();
}
bool Graphics::supportsMipmappedCubeMaps() { return true; }
AbstractFile *TreeFile::open(char const *, AbstractFile::PriorityType, bool) { return new MemoryDds; }
bool TreeFile::isLoggingFiles() { return false; }

// Fatal and ExitChain come from the real sharedFoundation.a: a FATAL ends the run with a nonzero status other than 1.

struct Args { int iterations; int names; char const *const *name; int go; };
struct Worker { Args *args; int index; bool loader; };

static void *run(void *p)
{
	Worker const &w = *static_cast<Worker *>(p);
	Args &a = *w.args;
	while (!__atomic_load_n(&a.go, __ATOMIC_SEQ_CST)) {}
	for (int i = 0; i < a.iterations; ++i)
	{
		if (w.loader)
		{
			void const *const tex = TextureList::asynchronousLoaderFetchNoCreate(a.name[i % a.names]);
			if (!tex) continue;
			if (!isLive(tex)) bump(g_staleFetches);
			TextureList::asynchronousLoaderRelease(tex);
		}
		else
		{
			Texture const *const tex = TextureList::fetch(a.name[(i + w.index) % a.names]);
			if (!isLive(tex)) bump(g_staleFetches);
			tex->release();
		}
	}
	return 0;
}

int main(int argc, char **argv)
{
	int const gameThreads = argc > 1 ? (std::min)(std::atoi(argv[1]), 63) : 4;
	int const iterations = argc > 2 ? std::atoi(argv[2]) : 200000;
	int const names = 4;
	char const *const name[names] = { "texture/race_a.dds", "texture/race_b.dds", "texture/race_c.dds", "texture/race_d.dds" };

	Texture::install();   // the Texture memory block manager and format conversions
	TextureList::install();

	// One long-lived reference on name[0]: its count must end exactly where it started.
	Texture const *const pinned = TextureList::fetch(name[0]);

	Args args;
	args.iterations = iterations;
	args.names = names;
	args.name = name;
	args.go = 0;
	pthread_t threads[64];
	Worker workers[64];
	int const count = gameThreads + 1;
	for (int t = 0; t < count; ++t)
	{
		workers[t].args = &args;
		workers[t].index = t;
		workers[t].loader = t == gameThreads;   // last thread is the AsynchronousLoader stand-in
		if (pthread_create(&threads[t], 0, &run, &workers[t]) != 0)
		{
			std::fprintf(stderr, "FAIL: could not start worker %d\n", t);
			return 1;
		}
	}
	__atomic_store_n(&args.go, 1, __ATOMIC_SEQ_CST);
	for (int t = 0; t < count; ++t)
		if (pthread_join(threads[t], 0) != 0)
		{
			std::fprintf(stderr, "FAIL: could not join worker %d\n", t);
			return 1;
		}

	int const pinnedCount = pinned->getReferenceCount();
	bool const pinnedCached = ms_namedTextures->count(&pinned->getCrcString()) == 1 &&
		ms_namedTextures->find(&pinned->getCrcString())->second == pinned;
	pinned->release();
	size_t const leftover = ms_namedTextures->size();
	long const live = get(g_constructed) - get(g_destroyed);

	bool const ok = pinnedCount == 1 && pinnedCached && leftover == 0 && live == 0 && get(g_staleFetches) == 0;
	std::printf("%s threads=%d iterations=%d constructed=%ld destroyed=%ld live=%ld pinnedCount=%d pinnedCached=%d cacheLeft=%zu staleFetches=%ld\n",
		ok ? "PASS" : "FAIL", gameThreads, iterations, get(g_constructed), get(g_destroyed), live, pinnedCount,
		pinnedCached ? 1 : 0, leftover, get(g_staleFetches));
	return ok ? 0 : 1;
}
