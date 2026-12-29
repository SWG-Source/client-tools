// SceneChange.h
// Tells a table of the scene (rows kept on the graphics card, the box tree for rays) what has changed, so that it does not
// have to look at everything in every frame. Off by default; then a call costs one comparison.
//
// A thing is known by number AND generation, never by its address: a new object often gets the address of one just deleted.
// A note only says "look at this one again, at these fields". So the order of notes from different threads does not matter,
// and what is read is always the state at the fixed point of the frame (frame(), called by the game thread).
// Each thread writes its own list. A number is given away again only after its end has been passed on.
//
// SharedObject/sceneChangeCompare=N (default 0 = off) is the check: spread over about N frames, every thing the game thread has
// taken over is looked at again, field by field. A difference is a change that nobody told.
#ifndef INCLUDED_SceneChange_H
#define INCLUDED_SceneChange_H

#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <vector>

#include "sharedFoundation/ConfigFile.h"

namespace SceneChange
{
	enum What { object, appearance, shader, customization, light, texture, kinds };
	enum Field { world, place, cell, size, shown, shape, level, transparency, settings, fields };
	unsigned const everything = (1u << fields) - 1;

	// 0/0: born while the list was off. 0/1: has ended.
	struct Id
	{
		uint32_t number, generation;
		Id() : number(0), generation(0) {}
		Id(uint32_t n, uint32_t g) : number(n), generation(g) {}
		bool operator ==(Id const &o) const { return number == o.number && generation == o.generation; }
	};

	struct Number
	{
		uint64_t value;
		Number() : value(1469598103934665603ULL) {}
		Number &bytes(void const *data, size_t length)
		{
			unsigned char const *p = static_cast<unsigned char const *>(data);
			for (size_t i = 0; i < length; ++i)
				value = (value ^ p[i]) * 1099511628211ULL;
			return *this;
		}
		template<class T> Number &operator <<(T const &t)
		{
			static_assert(__is_trivially_copyable(T), "only plain values");
			return bytes(&t, sizeof(T));
		}
	};

	// One number for each field; a field a kind does not have stays 0. Addresses must not go in: use the Id.
	struct State { uint64_t field[fields]; };
	typedef void (*Look)(void const *who, State &state);

	// who is 0 when the thing has ended. what == kinds: a list ran over, build everything again.
	// Called by the game thread only, inside frame(), and never with a lock held.
	typedef void (*Listener)(What what, Id id, unsigned changed, void const *who);

	enum { chunk = 1024, chunks = 2048, longest = 65536 };

	struct Slot
	{
		uint32_t    generation;
		uint32_t    ended;       // written by the thread that deletes
		What        what;
		void const *who;
		Look        look;
		unsigned    changed;     // from here on the game thread only
		bool        owned, listed, passedOn;
		State       state;
	};

	struct Note { Id id; unsigned changed; bool takeOver; };

	struct List
	{
		int               busy;
		bool              overrun;
		std::vector<Note> notes;
		List             *next;
	};

	struct Counts
	{
		unsigned missed[kinds][fields];   // changes nobody told
		unsigned nameless;                // told by a thing born while the list was off
		unsigned stale;                   // a note for a generation that is over: must stay 0
		unsigned foreignEnd;              // a thing of the game thread deleted by another thread: must stay 0
		unsigned overruns, born, ended, told, passed;
	};

	struct Table
	{
		Slot                 *slot[chunks];
		uint32_t              used;       // numbers given out so far; 0 is nobody
		int                   busy;
		std::vector<uint32_t> unused, over;
		List                 *lists, *game;
		uint32_t              cursor;
		Counts                counts;
		std::vector<Note>     taken;
		std::vector<uint32_t> dirty, finished;
	};

	inline Listener listener = 0;
	inline int every = -1;                // -1 not read yet
	inline bool on = false;
	inline Table &table() { static Table *t = new Table(); return *t; }
	inline Slot &slotOf(uint32_t number) { return table().slot[number / chunk][number % chunk]; }

	struct Lock
	{
		int &m_busy;
		explicit Lock(int &busy) : m_busy(busy) { while (__sync_lock_test_and_set(&m_busy, 1)) {} }
		~Lock() { __sync_lock_release(&m_busy); }
	};

	inline List &mine()
	{
		static __thread List *list = 0;
		if (!list)
		{
			list = new List();
			Lock lock(table().busy);
			list->next = table().lists;
			table().lists = list;
		}
		return *list;
	}

	inline bool reading()
	{
		if (every < 0 && ConfigFile::isInstalled())
		{
			every = ConfigFile::getKeyInt("SharedObject", "sceneChangeCompare", 0);
			on = every > 0 || ConfigFile::getKeyInt("SharedObject", "sceneChangeList", 0) > 0;
		}
		return on;
	}

	inline Id born(What what, void const *who, Look look)
	{
		if (!on && (every >= 0 || !reading()))
			return Id();
		Table &t = table();
		Lock lock(t.busy);
		uint32_t number;
		if (!t.unused.empty())
		{
			number = t.unused.back();
			t.unused.pop_back();
		}
		else
		{
			if (t.used + 1 >= static_cast<uint32_t>(chunk) * chunks)
				return Id();
			number = t.used + 1;
			if (!t.slot[number / chunk])
				t.slot[number / chunk] = new Slot[chunk]();
			__atomic_store_n(&t.used, number, __ATOMIC_RELEASE);
		}
		Slot &s = slotOf(number);
		++s.generation;
		s.what = what;
		s.who = who;
		s.look = look;
		__atomic_store_n(&s.ended, 0u, __ATOMIC_RELAXED);
		++t.counts.born;
		return Id(number, s.generation);
	}

	// A derived class shows more than its base. Only while it is built, before anybody else knows the thing.
	inline void become(Id id, Look look)
	{
		if (id.number)
			slotOf(id.number).look = look;
	}

	inline void note(Id id, unsigned changed, bool takeOver)
	{
		if (!id.number)
		{
			if (!id.generation)
				__atomic_fetch_add(&table().counts.nameless, 1u, __ATOMIC_RELAXED);
			return;
		}
		List &list = mine();
		Lock lock(list.busy);
		if (!list.notes.empty() && list.notes.back().id == id)
		{
			list.notes.back().changed |= changed;
			list.notes.back().takeOver = list.notes.back().takeOver || takeOver;
		}
		else if (list.notes.size() >= static_cast<size_t>(longest) && !takeOver)    // who takes a thing over says so once only
			list.overrun = true;
		else
		{
			Note n = { id, changed, takeOver };
			list.notes.push_back(n);
		}
	}

	inline void tell(Id id, unsigned changed)
	{
		if (on)
			note(id, changed, false);
	}

	// The game thread uses this thing from now on. Until then nothing of it is read here: it may still be under construction
	// by a loading thread. A tell() by the game thread does the same. Only for the game thread.
	inline void takeOver(Id id)
	{
		if (on && !(id.number && slotOf(id.number).owned))
			note(id, 0, true);
	}

	// First thing in the destructor of the class whose Look is used. A second call does nothing.
	inline void gone(Id &id)
	{
		if (id.number)
		{
			Table &t = table();
			List &list = mine();
			Lock lock(t.busy);
			Slot &s = slotOf(id.number);
			if (__atomic_load_n(&s.owned, __ATOMIC_RELAXED) && t.game && &list != t.game)
				++t.counts.foreignEnd;
			__atomic_store_n(&s.ended, 1u, __ATOMIC_RELEASE);
			t.over.push_back(id.number);
			++t.counts.ended;
		}
		id = Id(0, 1);
	}

	inline char const *nameOf(What what)
	{
		static char const *const names[] = {"object", "appearance", "shader", "customization", "light", "texture"};
		return names[what];
	}
	inline char const *nameOf(Field field)
	{
		static char const *const names[] = {"world", "place", "cell", "size", "shown", "shape", "level", "transparency", "settings"};
		return names[field];
	}

	// Reads the thing again. told: fields somebody told. Returns what really differs; a difference outside told is counted.
	inline unsigned lookAgain(Slot &s, unsigned told)
	{
		State now = State();
		s.look(s.who, now);
		unsigned differs = 0;
		for (int f = 0; f < fields; ++f)
			if (now.field[f] != s.state.field[f])
			{
				differs |= 1u << f;
				if (!(told & 1u << f))
				{
					unsigned &missed = table().counts.missed[s.what][f];
					if (++missed <= 3)
						fprintf(stderr, "SWG scene change: the %s of an %s changed and nobody told\n", nameOf(static_cast<Field>(f)), nameOf(s.what));
				}
			}
		s.state = now;
		return differs;
	}

	// The counts in three sums, as the test page shows them (Game.cpp, SwgPerf::missed): 1 shaders with their colours and textures,
	// 2 the detail level, 0 everything else. Together they are all missed changes.
	struct Missed
	{
		unsigned operator [](int sum) const
		{
			unsigned n = 0;
			for (int k = 0; k < kinds; ++k)
				for (int f = 0; f < fields; ++f)
					if (sum == (k == shader || k == customization || k == texture ? 1 : f == level ? 2 : 0))
						n += table().counts.missed[k][f];
			return n;
		}
	};
	inline Missed const missed = Missed();

	// Looks at the next things, 1/parts of all on average. The number is drawn (not from the game's random numbers), so that the
	// round never falls in step with something that changes and comes back in a fixed rhythm. Returns the differences found.
	inline unsigned compare(unsigned parts)
	{
		Table &t = table();
		uint32_t const used = __atomic_load_n(&t.used, __ATOMIC_ACQUIRE);
		static uint32_t drawn = 2463534242u;
		drawn ^= drawn << 13; drawn ^= drawn >> 17; drawn ^= drawn << 5;
		unsigned found = 0;
		for (uint32_t n = parts > 1 ? drawn % (2 * (used / parts) + 3) : used; n && used; --n)
		{
			t.cursor = t.cursor >= used ? 1 : t.cursor + 1;
			Slot &s = slotOf(t.cursor);
			if (!s.owned || __atomic_load_n(&s.ended, __ATOMIC_ACQUIRE))
				continue;
			unsigned const differs = lookAgain(s, 0);
			if (differs)
			{
				++found;
				if (listener)
					listener(s.what, Id(t.cursor, s.generation), differs, s.who);
			}
		}
		return found;
	}

	// Once per frame by the game thread, when nothing of the frame is still being worked on.
	inline void frame()
	{
		if (!on)
			return;
		Table &t = table();
		List &game = mine();
		{
			Lock lock(t.busy);
			t.game = &game;
			t.finished.swap(t.over);     // before the lists are taken: every note of these things is already in a list
		}
		bool overrun = false;
		List *first;
		{
			Lock lock(t.busy);
			first = t.lists;
		}
		for (List *list = first; list; list = list->next)
		{
			t.taken.clear();
			{
				Lock lock(list->busy);
				t.taken.swap(list->notes);
				overrun = overrun || list->overrun;
				list->overrun = false;
			}
			for (size_t i = 0; i < t.taken.size(); ++i)
			{
				Note const &n = t.taken[i];
				Slot &s = slotOf(n.id.number);
				++t.counts.told;
				if (s.generation != n.id.generation)
				{
					++t.counts.stale;
					continue;
				}
				s.changed |= n.changed;
				if (!s.owned && (list == &game || n.takeOver))
				{
					__atomic_store_n(&s.owned, true, __ATOMIC_RELAXED);
					s.changed = everything;
				}
				if (s.owned && !s.listed)
				{
					s.listed = true;
					t.dirty.push_back(n.id.number);
				}
			}
		}
		if (overrun)
		{
			// Notes were lost: everything known is read again and the reader starts afresh. This is no missed change.
			++t.counts.overruns;
			uint32_t const used = __atomic_load_n(&t.used, __ATOMIC_ACQUIRE);
			for (uint32_t n = 1; n <= used; ++n)
			{
				Slot &s = slotOf(n);
				s.passedOn = false;      // the reader has forgotten it: no end for what ended in this very frame
				if (s.owned)
				{
					s.changed = everything;
					if (!s.listed) { s.listed = true; t.dirty.push_back(n); }
				}
			}
			if (listener)
				listener(kinds, Id(), everything, 0);
		}
		for (size_t i = 0; i < t.dirty.size(); ++i)
		{
			Slot &s = slotOf(t.dirty[i]);
			unsigned const told = s.changed;
			s.listed = false;
			s.changed = 0;
			if (__atomic_load_n(&s.ended, __ATOMIC_ACQUIRE))
				continue;
			bool const first = !s.passedOn;
			unsigned const differs = lookAgain(s, told);
			if (listener && (differs || first || overrun))
				listener(s.what, Id(t.dirty[i], s.generation), first || overrun ? everything : differs, s.who);
			s.passedOn = true;
			++t.counts.passed;
		}
		t.dirty.clear();
		if (every > 0)
			compare(every);
		for (size_t i = 0; i < t.finished.size(); ++i)
		{
			Slot &s = slotOf(t.finished[i]);
			if (s.passedOn && listener)
				listener(s.what, Id(t.finished[i], s.generation), 0, 0);
			s.owned = s.listed = s.passedOn = false;
			s.changed = 0;
			s.state = State();
			s.who = 0;
		}
		if (!t.finished.empty())
		{
			Lock lock(t.busy);
			t.unused.insert(t.unused.end(), t.finished.begin(), t.finished.end());
			t.finished.clear();
		}
	}
}

#endif
