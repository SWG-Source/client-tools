// Compare Classic request ordering with the linear search, then load a flat scene with 8 m chunks.
// The request table, queue and worker functions come from the current terrain implementation.
//   same                        compare the linear and indexed lookup
//   load COST_US FRAME_MS [MAX] simulate a scene and optionally limit the request time per frame
#include <algorithm>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <functional>
#include <map>
#include <mutex>
#include <set>
#include <thread>
#include <unordered_map>
#include <vector>
#define FATAL(a, b)
#define WARNING(a, b)
#define DEBUG_FATAL(a, b)
#define DEBUG_REPORT_LOG_PRINT(a, b)
#define IGNORE_RETURN(a) (void) (a)
#define NOT_NULL(a)
typedef std::chrono::steady_clock Clock;
static double ms (Clock::time_point a, Clock::time_point b) { return std::chrono::duration<double, std::milli> (b - a).count (); }
static void burn (double t) { Clock::time_point const s = Clock::now (); while (ms (s, Clock::now ()) < t) {} }
struct Mutex { std::mutex m; void enter () { m.lock (); } void leave () { m.unlock (); } };
struct Gate { std::mutex m; std::condition_variable c; bool o; Gate () : o (false) {} void open () { std::lock_guard<std::mutex> l (m); o = true; c.notify_all (); } void close () { std::lock_guard<std::mutex> l (m); o = false; }
	void wait () { std::unique_lock<std::mutex> l (m); while (!o) c.wait (l); } };
struct Vector { float x, y, z; static Vector maxXYZ, negativeMaxXYZ; }; Vector Vector::maxXYZ, Vector::negativeMaxXYZ;
struct BoxExtent { void setMin (Vector) {} void setMax (Vector) {} void grow (BoxExtent const &) {} float getLeft () const { return 0; } float getBack () const { return 0; } float getRight () const { return 0; } float getFront () const { return 0; } };
struct Rectangle2d { Rectangle2d (float, float, float, float) {} bool intersects (Rectangle2d const &) const { return false; } };
struct PerformanceTimer { Clock::time_point t; void start () { t = Clock::now (); } float getSplitTime () const { return float (ms (t, Clock::now ()) * 0.001); } };
struct ConfigFile {
	static bool getKeyBool (char const *, char const *, bool value) { return value; }
	static float getKeyFloat (char const *, char const *, float value) { return value; }
};
static bool s_orderRequests = true;
static bool orderRequests () { return s_orderRequests; }
struct TerrainObject { static void terrainChanged (Rectangle2d) {} };
struct ClientRadialFloraManager { static bool followsShownGround () { return false; } void markExtentDirty (BoxExtent const *) {} };
struct Nothing { template <class T> void operator() (T) const {} };
#define VoidMemberFunction(a) 0
#define VoidBindSecond(a, b) Nothing ()
static double s_cost;
struct ClientProceduralTerrainAppearance
{
	struct ClientChunk { int x, z, s; void setOwner (void *) {} BoxExtent b; BoxExtent const & getBoxExtent () const { return b; } };
	struct ChunkRequestInfo
	{
		int m_x, m_z, m_size, m_priority; mutable ClientChunk * m_chunk;
		ChunkRequestInfo () : m_x (0), m_z (0), m_size (0), m_priority (0), m_chunk (0) {}
		ChunkRequestInfo (int x, int z, int s, int p) : m_x (x), m_z (z), m_size (s), m_priority (p), m_chunk (0) {}
		bool operator== (ChunkRequestInfo const & r) const { return m_x == r.m_x && m_z == r.m_z && m_size == r.m_size; }
	};
	typedef std::vector<ChunkRequestInfo> ChunkRequestInfoList; typedef std::multimap<int, ChunkRequestInfo> ChunkRequestInfoMap;
	struct TerrainQuadTree
	{
		struct Node { ClientChunk * c; ClientChunk * getChunk () { return c; } void removeChunk (ClientChunk *, bool) {} void addChunk (ClientChunk *, int) {} } top;
		std::unordered_map<unsigned long long, ClientChunk *> all;
		static unsigned long long key (int x, int z, int s) { return ((unsigned long long) (x + 4096) << 40) | ((unsigned long long) (z + 4096) << 20) | s; }
		Node * getTopNode () { return &top; } Node * findChunkNode (int, int, int) { return &top; }
		ClientChunk * findChunk (int x, int z, int s) { std::unordered_map<unsigned long long, ClientChunk *>::iterator i = all.find (key (x, z, s)); return i == all.end () ? 0 : i->second; }
		bool addChunk (ClientChunk * c, int) { return all.insert (std::make_pair (key (c->x, c->z, c->s), c)).second; }
	} tree;
	TerrainQuadTree * getChunkTree () { return &tree; }
	enum Mode { RTM0_normal, RTM1_clearingRequests, RTM2_rebuilding };
	static bool ms_multiThreadedTerrainGeneration;
	Mutex m_requestCriticalSection; Gate m_requestGate; bool m_quitRequestThread, m_lockTerrainLevelOfDetail; Mode m_requestThreadMode; size_t m_chunksGeneratedThisFrame;
	ChunkRequestInfoMap * m_pendingChunkRequestInfoMap; ChunkRequestInfoList * m_completedChunkRequestInfoList, * m_invalidateChunkRequestInfoList; std::vector<int> * m_floraManagerList;
	ClientProceduralTerrainAppearance () : m_quitRequestThread (false), m_lockTerrainLevelOfDetail (false), m_requestThreadMode (RTM0_normal), m_pendingChunkRequestInfoMap (new ChunkRequestInfoMap), m_completedChunkRequestInfoList (new ChunkRequestInfoList), m_invalidateChunkRequestInfoList (new ChunkRequestInfoList), m_floraManagerList (new std::vector<int>) { tree.top.c = new ClientChunk; }
	// Only the primary terrain worker runs in this probe.
	bool m_holdRequestThread = false, m_insertAllChunks = true, m_runTimeRuleEverywhere = false;
	void * m_requestGround = nullptr;
	void * getOwner () const { return nullptr; }
	struct Ground { float getTileWidthInMeters () const { return 8.f; } } ground;
	Ground * proceduralTerrainAppearanceTemplate = &ground;
	typedef std::vector<Rectangle2d> RegionList;
	RegionList regions;
	RegionList * m_runTimeRuleExtentList = &regions;
	static int const numberOfPoles = 3;
	Vector getChunkStart (int, int, int) const { return {}; }
	void takeRunTimeRuleChanges () {}
	void applyRunTimeRuleChanges () {}
	void openRequestGates () { m_requestGate.open (); }
	bool claimChunkRequest (bool, ChunkRequestInfo &);
	void finishChunkRequest (ChunkRequestInfo const &);
	ClientChunk * createClientChunk (int x, int z, int s, unsigned, void *) { burn (s_cost); ClientChunk * c = new ClientChunk; c->x = x; c->z = z; c->s = s; return c; }
	void createFlora (ClientChunk *) {}
	void insertChunkRebuildRequests (ChunkRequestInfoList const &) {}
	void threadRoutine (); void retrieveCompletedChunkCreationRequests (); void insertChunkCreationRequests (ChunkRequestInfoList const &);
	void old (ChunkRequestInfoList const &);
};
bool ClientProceduralTerrainAppearance::ms_multiThreadedTerrainGeneration = true;
typedef ClientProceduralTerrainAppearance Terrain;
#include "load.inc"
// the old search, for "same"
void Terrain::old (ChunkRequestInfoList const & l)
{
	int n = 0, low = 9999999; ChunkRequestInfoMap & p = *m_pendingChunkRequestInfoMap;
	for (size_t i = 0; i < l.size (); ++i)
	{
		if (std::find (m_completedChunkRequestInfoList->begin (), m_completedChunkRequestInfoList->end (), l[i]) != m_completedChunkRequestInfoList->end () || tree.findChunk (l[i].m_x, l[i].m_z, l[i].m_size)) continue;
		ChunkRequestInfoMap::iterator f = p.begin (); while (f != p.end () && !(f->second == l[i])) ++f;
		ChunkRequestInfo r = l[i]; if (f != p.end ()) { p.erase (f); ++r.m_priority; } else ++n;
		low = std::min (low, r.m_priority); p.insert (std::make_pair (r.m_priority, r));
	}
	if (n && size_t (n * 2) < p.size ()) p.erase (p.begin (), p.lower_bound (low));
}
static int s_frame;
static void choose (Terrain & t, Terrain::ChunkRequestInfoList & out)
{
	float const w = 8.f, px = 3500.f, pz = -4800.f, radius = 5793.f, force = 4.5f * w, scale = 1.f / (4.f * w); int const n = 2048;
	struct N { int x, z, s; }; std::vector<N> now (1), next; now[0].x = now[0].z = -n / 2; now[0].s = n;
	for (; !now.empty (); now.swap (next), next.clear ()) for (size_t i = 0; i < now.size (); ++i)
	{
		N const & q = now[i]; if (q.s == 1) continue;
		float const dx = std::max (std::max (q.x * w - px, 0.f), px - (q.x + q.s) * w), dz = std::max (std::max (q.z * w - pz, 0.f), pz - (q.z + q.s) * w), d2 = dx * dx + dz * dz, close = radius * radius - d2;
		if (close < 0) continue;
		float const lod = d2 <= force * force ? 0 : (sqrtf (d2) - force) * scale;
		if (int (lod) + 1 >= q.s) continue;
		int const h = q.s / 2; bool all = true; N c[4] = {{q.x + h, q.z + h, h}, {q.x, q.z + h, h}, {q.x, q.z, h}, {q.x + h, q.z, h}};
		for (int k = 0; k < 4; ++k) if (!t.tree.findChunk (c[k].x, c[k].z, h)) { all = false; out.push_back (Terrain::ChunkRequestInfo (c[k].x, c[k].z, h, s_frame + int (close))); }
		if (all) next.insert (next.end (), c, c + 4);
	}
}
static int same ()
{
	Terrain a, b; srand (1);
	for (int round = 0; round < 60; ++round)
	{
		Terrain::ChunkRequestInfoList l; int const n = round % 7 == 6 ? 40 : 400;
		for (int i = 0; i < n; ++i) l.push_back (Terrain::ChunkRequestInfo (rand () % 60 - 30, rand () % 60 - 30, 1 << rand () % 3, round + rand () % 500 + (round % 7 == 6 ? 300 : 0)));
		if (round % 3 == 0) l.push_back (l[5]);
		a.old (l); b.insertChunkCreationRequests (l);
		Terrain::ChunkRequestInfoMap & p = *a.m_pendingChunkRequestInfoMap, & q = *b.m_pendingChunkRequestInfoMap;
		if (p.size () != q.size ()) { printf ("FAIL round %d: %zu requests, before %zu\n", round, q.size (), p.size ()); return 1; }
		for (Terrain::ChunkRequestInfoMap::iterator i = p.begin (), k = q.begin (); i != p.end (); ++i, ++k) if (i->first != k->first || !(i->second == k->second)) { printf ("FAIL round %d: other order\n", round); return 1; }
		for (int i = 0; i < 25 && !p.empty (); ++i) { Terrain::ChunkRequestInfo r = p.rbegin ()->second; p.erase (--p.end ()); q.erase (--q.end ()); if (i < 5) { a.m_completedChunkRequestInfoList->push_back (r); b.m_completedChunkRequestInfoList->push_back (r); } else { a.tree.all[Terrain::TerrainQuadTree::key (r.m_x, r.m_z, r.m_size)] = a.tree.top.c; b.tree.all = a.tree.all; } }
		if (round % 10 == 9) { a.m_completedChunkRequestInfoList->clear (); b.m_completedChunkRequestInfoList->clear (); }
	}
	puts ("same requests, same order"); return 0;
}
int main (int argc, char ** argv)
{
	if (argc == 2 && !strcmp (argv[1], "same"))
	{
		s_orderRequests = false;
		return same ();
	}
	if (argc < 4 || strcmp (argv[1], "load")) return 2;
	s_cost = atof (argv[2]) / 1000; double const frame = atof (argv[3]), limit = argc > 4 ? atof (argv[4]) : 0;
	Terrain t; t.tree.all[Terrain::TerrainQuadTree::key (-1024, -1024, 2048)] = t.tree.top.c; std::thread g (&Terrain::threadRoutine, &t);
	Clock::time_point const s = Clock::now (); double insert = 0, longest = 0; size_t most = 0;
	for (;; ++s_frame)
	{
		Terrain::ChunkRequestInfoList l; choose (t, l); if (l.empty ()) break;
		most = std::max (most, l.size ()); Clock::time_point const a = Clock::now (); t.insertChunkCreationRequests (l); double const d = ms (a, Clock::now ()); insert += d; longest = std::max (longest, d);
		t.retrieveCompletedChunkCreationRequests (); burn (frame);
	}
	double const all = ms (s, Clock::now ());
	printf ("%s: %zu chunks, %.1f s, %d frames, inserting requests %.1f s (longest %.1f ms), most requests in a frame %zu, work of the generator %.1f s\n", argv[1], t.tree.all.size (), all / 1000, s_frame, insert / 1000, longest, most, t.tree.all.size () * s_cost / 1000);
	t.m_requestCriticalSection.enter ();
	t.m_quitRequestThread = true;
	t.m_requestGate.open ();
	t.m_requestCriticalSection.leave ();
	g.join ();
	if (limit && longest > limit) { printf ("FAIL a frame spends more than %.0f ms on inserting requests\n", limit); return 1; }
	return 0;
}
