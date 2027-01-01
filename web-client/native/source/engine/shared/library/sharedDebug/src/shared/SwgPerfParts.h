// ======================================================================
// SwgPerfParts.h  (browser client only)
//
// Exclusive time per part of the game thread's frame, for the page's frame recorder (?perf=1).
// The parts reuse SOE's own profiler blocks: Profiler.h turns a block whose name is listed in slot()
// into a timer; every other block still compiles to nothing. Only one part runs at a time and each clock
// read closes one part and opens the next, so the parts add up to the frame; time under no listed block
// is "unassigned".
// Off (the default): one thread-local test per listed block. Turned on by the page through the
// 'request' word of the area, picked up at the next frame boundary.
// ======================================================================
#ifndef INCLUDED_SwgPerfParts_H
#define INCLUDED_SwgPerfParts_H

namespace SwgPerf
{
	enum Slot
	{
		None = -1,
		Unassigned, Input, Housekeeping, Network, ObjectAlter, Animation, Skinning, Collision, Movement, SceneUpdate,
		TerrainUpdate, TerrainDraw, RadialPlants, StaticPlants, Water, Culling, SceneDraw, Particles,
		InterfaceUpdate, InterfaceDraw, Sound, Loader, TextureBake, GraphicsFrame, Present, Waiting,
		FileWrite,   // round 5: settings and other small files written by the game thread
		// The engine's walk over the world objects, only while a test driver asks (request bit 3); otherwise this time
		// stays in Culling and ObjectAlter as before. The clock is read several times per object then.
		CellWalk,      // rooms and doorways: which cells can be seen, and changing from one to the next
		ObjectReport,  // per visible object: place, detail level, bookkeeping, everything before and after render()
		ObjectRender,  // render() of objects that have no part of their own: choosing what to draw
		SorterAdd,     // handing pieces over to the sorter, for all kinds of objects
		AlterList,     // the scheduler's lists: whose turn it is this frame
		SlotCount, SlotCap = 32,
		// Told apart only in the page's fine record (request bit 4). In the totals above their time is in the part named.
		Shadow = SlotCap,   // building and drawing shadow volumes: SceneDraw
		GroundDraw,         // drawing the ground pieces of a finished list: SceneDraw
		Measuring,          // comparing with the last frame (request bit 5): Unassigned
		PersonDraw,         // drawing one character part, one pass: SceneDraw. Its bending and upload are in Skinning
		SlotAll = 40
	};
	constexpr int folded(int s) { return s < SlotCap ? s : s == Measuring ? Unassigned : SceneDraw; }
	enum Counter
	{
		Draws, ObjectsDrawn, SkinnedMeshes, LoadsDone, LoadBytes, ShaderLinks, TextureUploads, TextureBytes, MemoryGrowth,
		TimerReads,   // clock reads made for the parts: the timers' own cost
		// Added for build F, game thread only. Files the loader had already read are in LoadsDone, not here.
		FilesOpened, FileBytes, ObjectsMade, MeshRebuilds,
		FilesWritten,   // round 5
		ObjectsAltered, // objects whose turn it was; only with the walk parts
		CounterCount, CounterCap = 16
	};

	// The part of the recorder's block (swg_perf_block) that follows speedMps. Offsets from the start of the area.
	struct Hitch { unsigned frame; float frameMs; float ms[SlotCap]; float counter[CounterCap]; };
	enum : unsigned { Magic = 0x50505753u, Version = 1, HitchCap = 64 };   // 'SWPP'
	// Round 5: from hand to picture, and the pose for fixed test views. Follows the hitch ring.
	enum : unsigned { MoreMagic = 0x58505753u, MoreVersion = 1, HandCap = 256, PoseCap = 32 };   // 'SWPX'
	struct More
	{
		unsigned magic, version, handCap, poseCap;   // 0 4 8 12
		unsigned handCount;    // 16  hand to picture times ever; entry n is handMs[n % handCap]
		unsigned poseSeq;      // 20  odd while the pose is written
		double stamp;          // 24  page writes the time of an input event when it is 0; the engine takes it and writes 0
		double pose[PoseCap];  // 32  see pose() below
		float handMs[HandCap]; // 288
	};
	static_assert(sizeof(More) == 288 + 4 * 256 && __builtin_offsetof(More, stamp) == 24, "perf more layout");
	// Round 5: switches that a test may change between two frames (SwgLive.h). Follows More.
	enum : unsigned { LiveMagic = 0x4c505753u, LiveVersion = 1, LiveCap = 64 };   // 'SWPL'
	struct Live
	{
		unsigned magic, version, cap, count;   // 0 4 8 12
		unsigned request;   // 16  page: write 'want' of the entries, then add 1
		unsigned done;      // 20  engine: equals request once the values are in use
		unsigned active;    // 24  1 while bit 2 of Area::request is set
		unsigned pad;
		struct Entry { char name[40]; unsigned type; float start, now, want; } entry[LiveCap];   // 32, 56 bytes each
	};
	static_assert(sizeof(Live) == 32 + 56 * 64, "live switches layout");
	// Lane SCENE's numbers for the report (step g12). Follows Live.
	enum : unsigned { SceneMagic = 0x4b505753u, SceneVersion = 1 };   // 'SWPK'
	struct Scene
	{
		unsigned magic, version;
		unsigned ground[6];   // 8   swg_kept_ground(0..5): taken, left, waiting, queue, MB, passes that no longer matched
		unsigned missed[3];   // 32  sceneChangeCompare: changes nobody told, object, shader, detail level
		unsigned pad;
	};
	// The fine record: every frame with its parts and the time inside WebGL calls, and how much was the same as in the frame before.
	// The page wraps the calls of its WebGL context and adds their time to 'gl'; the engine books it on the part that is running.
	enum : unsigned { FineMagic = 0x46505753u ^ 0xffu, FineVersion = 1, FineRows = 256 };
	enum ItemKind
	{
		ItemRules,       // an object whose turn it was. Same = afterwards it stands, looks and hangs as after its last turn
		ItemWalk,        // a visible object on its way to the sorter. Same = place, size, cell and appearance
		ItemVisibility,  // one cell's visibility test. Same = none of its members changed
		ItemDraw,        // one entry of a finished list. Same = mesh, shader, lights, fade, place; other kinds of pieces: unknown
		ItemGround,      // the same for ground pieces: shader and buffers
		ItemAnimation,   // one skeleton. Same = all joints came out as last time
		ItemPerson,      // an ItemDraw that turned out to be a character part: from its preparation to the end of its last pass; never known
		ItemKinds = 8
	};
	struct Kind { double n, same, still, unknown, ms, msSame, msStill, msUnknown; };   // still: same, and the view as well
	struct Row { unsigned frame; float frameMs; float ms[SlotAll]; float gl[SlotAll]; float glCalls; float counter[CounterCap]; float personDraws; };
	struct Fine
	{
		unsigned magic, version, slots, counters, rowCap, rowBytes;   // 0 4 8 12 16 20
		unsigned rows;        // 24  rows ever; row n is row[n % rowCap]
		unsigned pad;
		double gl, glCalls;   // 32 40  written by the page: ms and number of WebGL calls ever
		double clockMs;       // 48  what one clock read costs
		double viewSame;      // 56  frames with the view of the frame before
		Kind kind[ItemKinds]; // 64
		Kind made[SlotAll];   // 576  vertices and indices handed to the renderer, per part: same bytes as something made in the frame before
		Row row[FineRows];    // 3136
	};
	static_assert(sizeof(Row) == 400 && __builtin_offsetof(Fine, kind) == 64 && __builtin_offsetof(Fine, row) == 3136 && sizeof(Fine) == 105536, "fine record layout");
	struct Area
	{
		unsigned magic, version, slots, counters, hitchCap;   // 0 4 8 12 16
		unsigned request;      // 20  page writes 1 to measure; a test driver adds 2 for the pose, 4 to change switches, 8 for the walk parts, 16 for the fine record, 32 to compare with the last frame
		unsigned seq;          // 24  odd while the engine writes the totals
		unsigned hitchCount;   // 28  hitches ever; entry n is hitch[n % hitchCap]
		double frames;         // 32  frames measured
		double ms[SlotCap];    // 40  totals since the timers were turned on
		double counter[CounterCap];   // 296
		Hitch hitch[HitchCap]; // 424  frames over 33 ms
		More more;             // 13224
		Live live;             // 14536
		Scene scene;           // 18152
		Fine fine;             // 18200
	};
	static_assert(sizeof(Hitch) == 200 && __builtin_offsetof(Area, ms) == 40 && __builtin_offsetof(Area, counter) == 296 &&
		__builtin_offsetof(Area, hitch) == 424 && __builtin_offsetof(Area, more) == 13224 && __builtin_offsetof(Area, live) == 14536 && __builtin_offsetof(Area, scene) == 18152 && sizeof(Scene) == 48 && __builtin_offsetof(Area, fine) == 18200 && sizeof(Area) == 123736 && SlotCount <= SlotCap && CounterCount <= CounterCap, "perf parts layout");

	extern __thread bool on;            // true only on the game thread, and only while the page records
	int enter(int slot);                // returns the part that was running
	void leave(int previous);
	void add(int counter, double n);
	extern __thread bool walk;          // on, and a test driver asked for the walk parts
	// One piece of work, compared with the frame before. inputs() may be called at any time before the end; without it the
	// answer is "unknown". The comparing itself is booked on Measuring and is not in the item's time.
	extern __thread bool items;
	struct Hash
	{
		unsigned long long value = 1469598103934665603ULL;
		Hash &bytes(void const *data, unsigned long n)
		{
			unsigned char const *p = static_cast<unsigned char const *>(data);
			for (; n >= 8; n -= 8, p += 8) { unsigned long long w; __builtin_memcpy(&w, p, 8); value = (value ^ w) * 0x9e3779b97f4a7c15ULL; value ^= value >> 29; }
			for (; n; --n, ++p) value = (value ^ *p) * 1099511628211ULL;
			return *this;
		}
		template <class T> Hash &operator<<(T const &t) { return bytes(&t, sizeof(T)); }
	};
	double itemWork(int slot);   // work so far in this frame without WebGL and Measuring; slot None = all
	void itemEnd(int kind, void const *id, double start, int slot, unsigned long long hash, bool known);
	void view(unsigned long long hash);
	struct Item
	{
		bool const live; bool known = false; int const kind, slot; void const *const id; unsigned long long hash = 0; double start = 0;
		Item(int k, void const *i, int s = None) : live(items), kind(k), slot(s), id(i) { if (__builtin_expect(live, 0)) start = itemWork(slot); }
		~Item() { if (__builtin_expect(live, 0) && items) itemEnd(kind, id, start, slot, hash, known); }
		template <class F> void inputs(F f) { if (__builtin_expect(live, 0)) { int const p = enter(Measuring); Hash h; f(h); hash = h.value; known = true; leave(p); } }
		Item(Item const &) = delete;
		Item &operator=(Item const &) = delete;
	};
	extern __thread bool fine;
	struct If   // a part only for the fine record, chosen while running
	{
		int const previous;
		If(bool yes, int s) : previous(__builtin_expect(fine, 0) && yes ? enter(s) : None) {}
		~If() { if (__builtin_expect(previous != None, 0)) leave(previous); }
		If(If const &) = delete;
		If &operator=(If const &) = delete;
	};
	void missed(unsigned object, unsigned shader, unsigned level);   // only while wantPose
	extern __thread bool wantPose;      // only when a test driver asked (request bit 1); the player's recorder never does
	void pose(double const *values, int n);   // position, view and target, for this session's memory only

	inline void count(Counter c, double n) { if (__builtin_expect(on, 0)) add(c, n); }

	constexpr bool same(char const *a, char const *b)
	{
		while (*a && *a == *b) { ++a; ++b; }
		return *a == *b;
	}
	struct Name { char const *block; int slot; };
	constexpr Name names[] =
	{
		// main loop (Game::runGameLoopOnce), one after the other
		{"os update", Input}, {"directInput update", Input}, {"update", Input},
		{"garbage collect", Housekeeping}, {"AppearanceTemplateList", Housekeeping}, {"GameScheduler update", Housekeeping},
		{"AsynchronousLoader::processCallbacks", Loader},
		{"network update", Network},
		{"ui heartbeats", InterfaceUpdate},
		{"clienteffect heartbeat", Particles},
		{"audio alter", Sound},
		{"texture baking", TextureBake},
		{"beginFrame", GraphicsFrame}, {"Graphics::endFrame", GraphicsFrame},
		{"frame limit", Waiting},
		{"Os::writeFile", FileWrite},
		// inside them
		{"GroundScene update", SceneUpdate}, {"ClientWorld::update", SceneUpdate}, {"WorldSnapshot::update", SceneUpdate},
		{"AlterScheduler::alter", ObjectAlter}, {"AlterScheduler::alterAndConclude", ObjectAlter},
		{"SkeletalAppearance2::alter", Animation}, {"SkeletalAppearance2::render", Animation},
		{"Skeleton::calculateJointToRootTransforms", Animation},
		{"SoftwareBlendSkeletalShaderPrimitive::prepareToDraw", Skinning},
		{"CollisionWorld::update", Collision}, {"CollisionWorld::queryInteraction", Collision}, {"ClientWorld::collide", Collision},
		{"ClientWorld collisionDetectionFunction", Collision},
		{"CreatureController::realAlter", Movement}, {"PlayerCreatureController::realAlter", Movement},
		{"RemoteCreatureController::realAlter", Movement},
		{"ClientProceduralTerrainAppearance::alter", TerrainUpdate}, {"ClientProceduralTerrainAppearance::calculateLod", TerrainUpdate},
		{"ClientProceduralTerrainAppearance::preRender", TerrainDraw}, {"ClientProceduralTerrainAppearance::render", TerrainDraw},
		{"ClientTerrainSorter::draw", TerrainDraw},
		{"terrain update flora", RadialPlants}, {"terrain preRender flora", RadialPlants}, {"terrain draw flora", RadialPlants},
		{"ClientDynamicRadialFloraManager::draw", RadialPlants},
		{"ClientStaticRadialFloraManager::alter", StaticPlants}, {"ClientStaticRadialFloraManager::draw", StaticPlants},
		{"terrain update water", Water}, {"terrain draw local water", Water},
		{"resolveVisibility", Culling}, {"ShaderPrimitiveSorter::popCell", SceneDraw},
		{"visibility walk", CellWalk}, {"visibility of a cell", Culling}, {"ShaderPrimitiveSorter::pushCell", CellWalk},
		{"RenderWorldCommander::instance", ObjectReport}, {"Appearance::render", ObjectRender},
		{"ShaderPrimitiveSorter::add simple", SorterAdd}, {"ShaderPrimitiveSorter::add", SorterAdd},
		{"ShaderPrimitiveSorter::add alphaflags", SorterAdd}, {"ShaderPrimitiveSorter::add lightbitset", SorterAdd},
		{"update expired", AlterList}, {"copy next frame", AlterList},
		{"ShadowVolume::extrudeShadowVolume", Shadow}, {"ShadowVolume::renderShadowVolumeEdges", Shadow}, {"ShadowVolume::renderShadowVolumeCaps", Shadow},
		{"SoftwareBlendSkeletalShaderPrimitive::draw", PersonDraw},
		{"GroundScene::draw", SceneDraw}, {"ShaderPrimitiveSorter::Phase::draw", SceneDraw},
		{"ParticleEffectAppearance::alter", Particles}, {"ParticleEffectAppearance::render", Particles},
		{"ParticleEmitter::LocalShaderPrimitive::prepareToDraw", Particles}, {"ParticleEmitter::LocalShaderPrimitive::draw", Particles},
		{"LightningAppearance::alter", Particles}, {"LightningAppearance::render", Particles},
		{"SwooshAppearance::alter", Particles}, {"SwooshAppearance::render", Particles},
		{"CuiManager::render (ui)", InterfaceDraw},
	};
	constexpr int slot(char const *block)
	{
		for (Name const &n : names)
			if (same(n.block, block)) return n.slot;
		return None;
	}

	constexpr bool ofWalk(int s) { return s >= CellWalk && s <= AlterList; }
	template <int S> struct Auto
	{
		int const previous;
		Auto() : previous(__builtin_expect(ofWalk(S) ? walk : on, 0) ? enter(S) : None) {}
		~Auto() { if (__builtin_expect(previous != None, 0)) leave(previous); }
		Auto(Auto const &) = delete;
		Auto &operator=(Auto const &) = delete;
	};
	template <> struct Auto<None> {};

	// The named blocks of the main loop: transfer() ends one part and starts the next. A name that is not listed
	// gives the time back to the part around it.
	struct Named
	{
		int const previous;
		explicit Named(int s) : previous(__builtin_expect(on, 0) ? enter(s) : None) {}
		~Named() { if (__builtin_expect(previous != None, 0)) leave(previous); }
		void transfer(int s) { if (__builtin_expect(previous != None, 0)) leave(s == None ? previous : s); }
		Named(Named const &) = delete;
		Named &operator=(Named const &) = delete;
	};
}

#endif
