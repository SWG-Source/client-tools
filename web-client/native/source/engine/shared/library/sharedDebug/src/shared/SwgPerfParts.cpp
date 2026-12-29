// SwgPerfParts.cpp (browser client only): see SwgPerfParts.h.
#include "SwgPerfParts.h"
#include "SwgPeopleMade.h"
#include <stdlib.h>

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#endif
#ifndef SWG_PERF_NOW
#define SWG_PERF_NOW() emscripten_get_now()
#endif
#ifndef SWG_PERF_MEMORY
#define SWG_PERF_MEMORY() (double(__builtin_wasm_memory_size(0)) * 65536.0)
#endif

namespace SwgPerf
{
	__thread bool on = false;
	__thread bool wantPose = false;
	__thread bool walk = false;
	__thread bool fine = false;
	__thread bool items = false;

	namespace
	{
		// game thread only
		Area *area;
		int current;
		double last, frameStart, memory;
		double ms[SlotAll], gl[SlotAll], counter[CounterCap];
		double glSeen, glCallsSeen, mark[SlotAll];
		// what every item was in its last frame; the oldest entries make room
		struct Seen { unsigned long long key, hash; unsigned frame; bool same; } *seen;
		unsigned const SeenCap = 1u << 17;
		unsigned frameNumber;
		unsigned long long lastView;
		bool viewKnown, viewSame;
		unsigned personDraws, personSeen;   // this frame; up to the last entry of a finished list
		double hand;   // time of the oldest input event this frame has taken, 0 none
		double const HitchMs = 1000.0 / 30.0;

		inline void switchTo(int next, double now)
		{
			ms[current] += now - last;
			if (__builtin_expect(fine, 0)) { double const g = *const_cast<double const volatile *>(&area->fine.gl); gl[current] += g - glSeen; glSeen = g; }
			last = now;
			current = next;
			++counter[TimerReads];
		}

		void commit(double now)
		{
			double const frame = now - frameStart;
			__atomic_store_n(&area->seq, area->seq + 1, __ATOMIC_SEQ_CST);
			area->frames += 1;
			for (int i = 0; i != SlotCount; ++i) area->ms[i] += ms[i];
			for (int i = SlotCap; i != SlotAll; ++i) area->ms[folded(i)] += ms[i];
			for (int i = 0; i != CounterCount; ++i) area->counter[i] += counter[i];
			__atomic_store_n(&area->seq, area->seq + 1, __ATOMIC_SEQ_CST);
			if (fine)
			{
				Fine &a = area->fine;
				Row &r = a.row[a.rows % FineRows];
				r.frame = static_cast<unsigned>(area->frames); r.frameMs = static_cast<float>(frame);
				for (int i = 0; i != SlotAll; ++i) { r.ms[i] = static_cast<float>(ms[i]); r.gl[i] = static_cast<float>(gl[i]); }
				for (int i = 0; i != CounterCap; ++i) r.counter[i] = static_cast<float>(counter[i]);
				r.personDraws = static_cast<float>(personDraws);
				r.glCalls = static_cast<float>(a.glCalls - glCallsSeen); glCallsSeen = a.glCalls;
				__atomic_store_n(&a.rows, a.rows + 1, __ATOMIC_RELEASE);
				a.viewSame += viewSame;
			}
			if (frame > HitchMs)
			{
				Hitch &h = area->hitch[area->hitchCount % HitchCap];
				h.frame = static_cast<unsigned>(area->frames);
				h.frameMs = static_cast<float>(frame);
				for (int i = 0; i != SlotCap; ++i) h.ms[i] = static_cast<float>(ms[i]);
				for (int i = SlotCap; i != SlotAll; ++i) h.ms[folded(i)] += static_cast<float>(ms[i]);
				for (int i = 0; i != CounterCap; ++i) h.counter[i] = static_cast<float>(counter[i]);
				__atomic_store_n(&area->hitchCount, area->hitchCount + 1, __ATOMIC_RELEASE);
			}
		}
	}

	int enter(int slot)
	{
		int const previous = current;
		if (slot == Input && hand == 0)   // the main loop's "os update": input that came in until now is used by this frame
		{
			double t = 0;
			__atomic_exchange(&area->more.stamp, &t, &hand, __ATOMIC_SEQ_CST);
		}
		if (slot == Skinning) ++counter[SkinnedMeshes];
		else if (slot == FileWrite) ++counter[FilesWritten];
		else if (slot == PersonDraw) ++personDraws;
		switchTo(slot, SWG_PERF_NOW());
		return previous;
	}
	void leave(int previous) { switchTo(previous, SWG_PERF_NOW()); }
	void add(int c, double n) { counter[c] += n; }
	double itemWork(int slot)
	{
		switchTo(current, SWG_PERF_NOW());
		if (slot != None) return ms[slot] - gl[slot];
		double t = 0;
		for (int i = 0; i != SlotAll; ++i) if (i != Measuring) t += ms[i] - gl[i];
		return t;
	}
	namespace
	{
		void book(Kind &k, double t, bool known, bool same)
		{
			k.n += 1; k.ms += t;
			if (!known) { k.unknown += 1; k.msUnknown += t; }
			else if (same) { k.same += 1; k.msSame += t; if (viewSame) { k.still += 1; k.msStill += t; } }
		}
		// The entry of this key: the one it had before, a free one, or the oldest of a few.
		Seen &find(unsigned long long key)
		{
			key ^= key >> 30; key *= 0xbf58476d1ce4e5b9ULL; key ^= key >> 27; key *= 0x94d049bb133111ebULL; key ^= key >> 31; key |= 1;
			Seen *old = 0;
			for (unsigned i = 0; i != 16; ++i)
			{
				Seen &s = seen[((key >> 1) + i) & (SeenCap - 1)];
				if (s.key == key) return s;
				if (!old || s.frame < old->frame) old = &s;
			}
			old->key = key; old->frame = 0; old->hash = 0; old->same = false;
			return *old;
		}
	}
	void view(unsigned long long hash)
	{
		if (!items || viewKnown) return;   // the first view of the frame; mirrors come later
		viewKnown = true; viewSame = hash == lastView; lastView = hash;
	}
	void itemEnd(int kind, void const *id, double start, int slot, unsigned long long hash, bool known)
	{
		double const t = itemWork(slot) - start;
		if (personDraws != personSeen && kind == ItemDraw) { kind = ItemPerson; known = false; }
		personSeen = personDraws;
		int const before = enter(Measuring);
		bool same = false;
		if (known)
		{
			// the same thing twice in one frame (mirror, second pass): the second is compared with last frame's second
			unsigned long long const key = reinterpret_cast<unsigned long long>(id) * 64 + kind;
			for (int again = 0; again != 6; ++again)
			{
				Seen &s = find(key + again * 8);
				if (s.frame == frameNumber) continue;
				// rules and skeletons do not run in every frame: compared with the last time they did
				same = s.hash == hash && s.frame != 0 && (s.frame == frameNumber - 1 || kind == ItemRules);
				s.hash = hash; s.frame = frameNumber;
				break;
			}
		}
		book(area->fine.kind[kind], t, known, same);
		leave(before);
	}
	void made(void const *data, unsigned bytes)
	{
		int const slot = current;
		double const w = itemWork(slot), t = w - mark[slot];
		mark[slot] = w;
		int const before = enter(Measuring);
		Hash h; h << bytes; h.bytes(data, bytes);
		Seen &s = find(h.value * 64 + ItemKinds + slot);
		if (s.frame != frameNumber) { s.same = s.frame != 0 && s.frame == frameNumber - 1; s.frame = frameNumber; }
		book(area->fine.made[slot], t, true, s.same);
		leave(before);
	}
	void missed(unsigned object, unsigned shader, unsigned level)
	{
		Scene &s = area->scene;
		s.missed[0] = object; s.missed[1] = shader; s.missed[2] = level;
	}
	void pose(double const *v, int n)
	{
		More &m = area->more;
		__atomic_store_n(&m.poseSeq, m.poseSeq + 1, __ATOMIC_SEQ_CST);
		for (int i = 0; i != PoseCap; ++i) m.pose[i] = i < n ? v[i] : 0.0;
		__atomic_store_n(&m.poseSeq, m.poseSeq + 1, __ATOMIC_SEQ_CST);
	}
}

// Switches a test may change while the game runs. Adding can happen on any thread and before the page asks for anything;
// values change only on the game thread, between two frames.
extern "C" void *swg_live_add(char const *name, void *at, int type, double value);
namespace
{
	struct Switch { char const *name; void *at; int type; union { bool b; int i; float f; } room; int ready; };
	Switch switches[SwgPerf::LiveCap];
	int switchCount;

	float read(Switch const &s) { return s.type == 1 ? static_cast<float>(*static_cast<int *>(s.at)) : s.type == 2 ? *static_cast<float *>(s.at) : (*static_cast<bool *>(s.at) != (s.type == 3)) ? 1.f : 0.f; }
	void write(Switch const &s, float v)
	{
		if (s.type == 1) *static_cast<int *>(s.at) = static_cast<int>(v);
		else if (s.type == 2) *static_cast<float *>(s.at) = v;
		else *static_cast<bool *>(s.at) = (v != 0.f) != (s.type == 3);
	}
	void live(SwgPerf::Live &l, bool wanted)
	{
		using namespace SwgPerf;
		if (!wanted)
		{
			if (!l.active) return;
			for (unsigned i = 0; i != l.count; ++i) { write(switches[i], l.entry[i].start); l.entry[i].now = l.entry[i].want = l.entry[i].start; }
			__atomic_store_n(&l.active, 0u, __ATOMIC_RELEASE);
			return;
		}
		static bool nothing = true;   // read by nobody: the test of the test
		swg_live_add("nothing", &nothing, 0, 0);
		if (!l.active) { l.magic = LiveMagic; l.version = LiveVersion; l.cap = LiveCap; l.count = 0; }
		// a switch is listed once the code that reads it has run
		int const known = __atomic_load_n(&switchCount, __ATOMIC_ACQUIRE);
		while (l.count < LiveCap && static_cast<int>(l.count) < known && __atomic_load_n(&switches[l.count].ready, __ATOMIC_ACQUIRE))
		{
			Switch const &s = switches[l.count];
			Live::Entry &e = l.entry[l.count];
			int k = 0;
			for (; k != 39 && s.name[k]; ++k) e.name[k] = s.name[k];
			for (; k != 40; ++k) e.name[k] = 0;
			e.type = static_cast<unsigned>(s.type);
			e.start = e.now = e.want = read(s);
			__atomic_store_n(&l.count, l.count + 1, __ATOMIC_RELEASE);
		}
		__atomic_store_n(&l.active, 1u, __ATOMIC_RELEASE);
		unsigned const asked = __atomic_load_n(&l.request, __ATOMIC_ACQUIRE);
		if (asked == l.done) return;
		for (unsigned i = 0; i != l.count; ++i)
			if (l.entry[i].want != l.entry[i].now) { write(switches[i], l.entry[i].want); l.entry[i].now = l.entry[i].want; }
		__atomic_store_n(&l.done, asked, __ATOMIC_RELEASE);
	}
}

extern "C" void *swg_live_add(char const *name, void *at, int type, double value)
{
	if (at)   // installed again (a new graphics device): listed already
		for (int i = 0; i < switchCount && i != static_cast<int>(SwgPerf::LiveCap); ++i)
			if (switches[i].at == at) return at;
	int const n = __atomic_fetch_add(&switchCount, 1, __ATOMIC_ACQ_REL);
	bool const full = n >= static_cast<int>(SwgPerf::LiveCap);   // then it works as before, but cannot be changed
	if (full && at) return at;
	Switch &s = full ? *new Switch() : switches[n];
	s.name = name; s.type = type; s.at = at ? at : &s.room;
	if (!at) write(s, type == 0 ? (value != 0.0 ? 1.f : 0.f) : static_cast<float>(value));
	if (!full) __atomic_store_n(&s.ready, 1, __ATOMIC_RELEASE);
	return s.at;
}

// Called by the renderer's PerfBlock (weak references there) around present(), on the game thread, with the clock
// values it has already read. The frame runs from present to present, the same as the recorder's frameMs.
extern "C" void swg_perf_parts_begin(void *where, double now, unsigned draws, unsigned links, unsigned uploads, double uploadBytes)
{
	using namespace SwgPerf;
	Area *const a = static_cast<Area *>(where);
	bool const wanted = (__atomic_load_n(&a->request, __ATOMIC_RELAXED) & 1) != 0;
	live(a->live, (__atomic_load_n(&a->request, __ATOMIC_RELAXED) & 5) == 5);
	if (on)
	{
		switchTo(current, now); --counter[TimerReads];
		double const m = SWG_PERF_MEMORY();
		counter[Draws] += draws; counter[ShaderLinks] += links; counter[TextureUploads] += uploads;
		counter[TextureBytes] += uploadBytes; counter[MemoryGrowth] += m - memory;
		memory = m;
		commit(now);
	}
	else if (wanted)
	{
		a->more.magic = MoreMagic; a->more.version = MoreVersion; a->more.handCap = HandCap; a->more.poseCap = PoseCap;
		a->scene.magic = SceneMagic; a->scene.version = SceneVersion;
		hand = 0;
		area = a; current = Unassigned; last = now; memory = SWG_PERF_MEMORY();
	}
	on = wanted;
	wantPose = on && (__atomic_load_n(&a->request, __ATOMIC_RELAXED) & 2);
	unsigned const asked = on ? __atomic_load_n(&a->request, __ATOMIC_RELAXED) : 0;
	walk = (asked & 8) != 0;
	bool const wasFine = fine, wasItems = items;
	fine = (asked & 16) != 0; items = fine && (asked & 32);
	if (!on) return;
	if (fine && !wasFine)
	{
		Fine &f = a->fine;
		f.magic = FineMagic; f.version = FineVersion; f.slots = SlotAll; f.counters = CounterCap; f.rowCap = FineRows; f.rowBytes = sizeof(Row);
		glSeen = f.gl; glCallsSeen = f.glCalls;
		double t0 = SWG_PERF_NOW(), t1 = t0;
		for (int i = 0; i != 1000; ++i) t1 = SWG_PERF_NOW();
		f.clockMs = (t1 - t0) / 1000;
	}
	if (items && !wasItems)
	{
		if (!seen) seen = static_cast<Seen *>(calloc(SeenCap, sizeof(Seen)));
		else __builtin_memset(seen, 0, SeenCap * sizeof(Seen));
		if (!seen) items = false;
		lastView = 0; frameNumber = 1;
	}
	++frameNumber; viewKnown = viewSame = false; personDraws = personSeen = 0;
	for (double &v : gl) v = 0;
	for (double &v : mark) v = 0;
	for (double &v : ms) v = 0;
	for (double &v : counter) v = 0;
	frameStart = now;
}
extern "C" void swg_perf_made(void const *data, unsigned bytes) { if (SwgPerf::items) SwgPerf::made(data, bytes); }
extern "C" int swg_perf_parts_present(double now)
{
	using namespace SwgPerf;
	if (!on) return None;
	int const previous = current;
	switchTo(Present, now);
	return previous;
}
extern "C" void swg_perf_parts_end(int previous, double now)
{
	using namespace SwgPerf;
	if (!on) return;
	if (previous != None) switchTo(previous, now);
	// the picture that used the input is handed over: the time since the hand moved
	if (hand > 0)
	{
		More &m = area->more;
		m.handMs[m.handCount % HandCap] = static_cast<float>(now - hand);
		__atomic_store_n(&m.handCount, m.handCount + 1, __ATOMIC_RELEASE);
		hand = 0;
	}
}

// ======================================================================
// SwgPeopleMade.h.  Game thread only, but for the numbers the page reads.

namespace SwgPeopleMade
{
	__thread bool handling = false;

	namespace
	{
		double number[NumberCount];

		int    picture = -1;
		double pictureMs, picturePeople;

		double start, fileStart;
		double fileMs, templates, held;   // of the running message
		bool   inFile, person;
		int    made;
	}

	void Message::begin(int const now)
	{
		if (now != picture)
		{
			picture = now;
			pictureMs = picturePeople = 0;
		}
		fileMs = templates = held = 0;
		inFile = person = false;
		made = 0;
		handling = true;
		start = SWG_PERF_NOW();
	}

	void Message::isPerson(int const howMany)
	{
		person = true;
		made = howMany;
	}

	void Message::end()
	{
		handling = false;
		if (!person)
			return;

		double const ms = SWG_PERF_NOW() - start;
		double const before = pictureMs;
		bool const first = picturePeople == 0 && before == 0;
		pictureMs += ms;
		picturePeople += made;

		number[People] += made;
		number[Ms] += ms;
		number[FileMs] += fileMs;
		number[Templates] += templates;
		number[TemplatesHeld] += held;
		number[Pictures] += first;
		number[PicturesOver4] += before <= 4 && pictureMs > 4;
		number[PicturesOver16] += before <= 16 && pictureMs > 16;
		if (picturePeople > number[MostPeople]) number[MostPeople] = picturePeople;
		if (pictureMs > number[MostMs]) number[MostMs] = pictureMs;
	}

	bool File::beginFile()
	{
		if (inFile)
			return false;
		inFile = true;
		fileStart = SWG_PERF_NOW();
		return true;
	}

	void File::endFile()
	{
		fileMs += SWG_PERF_NOW() - fileStart;
		inFile = false;
	}

	void askedForTemplate(bool const isHeld)
	{
		templates += 1;
		held += isHeld;
	}
}

// Ten numbers in the order of SwgPeopleMade::Number, since the client was started.
#ifdef __EMSCRIPTEN__
extern "C" __attribute__((used, visibility("default"))) void swg_people_made_stats(double *out)
{
	for (int i = 0; i != SwgPeopleMade::NumberCount; ++i)
		out[i] = SwgPeopleMade::number[i];
}
#endif
