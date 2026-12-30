// ======================================================================
//
// TextureSource.cpp  (browser client)
//
// Where the bytes of a picture come from whose large levels aren't on the card (the renderer's Demand.inc, [ClientGraphics]
// demandDds). They were read and unpacked once already when the texture was loaded. That memory is kept: most pictures that are
// drawn at all are drawn right away. What nobody asked for moves, a little per frame, into ArrayBuffers outside the heap: the
// heap can't shrink, an ArrayBuffer goes back to the computer. When these are too many, the ones that have waited longest go;
// they are read again by the AsynchronousLoader, with the reader and the unpacking threads all loads use.
// Game thread only.
//
// ======================================================================

#include "clientGraphics/FirstClientGraphics.h"

#ifdef __EMSCRIPTEN__

#include "sharedFile/AsynchronousLoader.h"
#include "sharedFile/TreeFile.h"
#include "sharedFoundation/ConfigFile.h"
#include "sharedFoundation/FrameBudget.h"

#include <emscripten.h>
#include <list>
#include <string>

// ======================================================================

// A Map keeps the order in which its entries were put in: the first one has waited longest.
// It counts as there once its last byte is.
// A buffer that is only let go stays until the browser clears up, seconds later: after entering 2.4 GB did. So away() gives
// its memory back at once, or, behind the loading picture (keep), to the next picture of the same size. Those spare buffers
// count within the limit.
EM_JS(int, swg_parked_put, (double id, void const *from, double at, double bytes, double all, double most, int keep), {
	var s = globalThis.swgParked;
	if (!s) s = globalThis.swgParked = {
		map: new Map(), bytes: 0, next: null, spare: [], spareBytes: 0, keep: 0, peak: 0, dropped: 0,
		free: function(old) { if (old.buffer.transfer) old.buffer.transfer(0); },
		away: function(old) { if (this.keep) { this.spare.push(old); this.spareBytes += old.length; } else this.free(old); },
		fit: function(most) { // the oldest pictures go first
			for (var e of this.map) {
				if (this.bytes <= most) break;
				this.map.delete(e[0]); this.bytes -= e[1].length; this.dropped += e[1].length; this.away(e[1]);
			}
		},
		trim: function(most) { while (this.spare.length && this.bytes + this.spareBytes > most) { var old = this.spare.shift(); this.spareBytes -= old.length; this.free(old); } }
	};
	s.keep = keep;
	if (!at) {
		if (s.next) { s.away(s.next); s.next = null; } // its picture went before all of it was here
		if (all > most) return 0;
		s.fit(most - all);
		for (var i = s.spare.length - 1; i >= 0 && !s.next; --i)
			if (s.spare[i].length === all) { s.next = s.spare[i]; s.spare.splice(i, 1); s.spareBytes -= all; }
		s.trim(most - all);
		if (!s.next) try { s.next = new Uint8Array(all); } catch (e) { s.next = null; }
		s.peak = Math.max(s.peak, s.bytes + s.spareBytes + all);
	}
	if (!s.next) return 0;
	s.next.set(HEAPU8.subarray(Number(from), Number(from) + bytes), at);
	if (at + bytes === all) { s.map.set(id, s.next); s.bytes += all; s.next = null; }
	return 1;
});
EM_JS(int, swg_parked_has, (double id), { var s = globalThis.swgParked; return s && s.map.has(id) ? 1 : 0; });
EM_JS(void, swg_parked_get, (double id, double at, int bytes, void *to), {
	HEAPU8.set(globalThis.swgParked.map.get(id).subarray(at, at + bytes), Number(to));
});
EM_JS(void, swg_parked_drop, (double id), {
	var s = globalThis.swgParked, old = s && s.map.get(id);
	if (old) { s.map.delete(id); s.bytes -= old.length; s.away(old); }
});
EM_JS(void, swg_parked_limit, (double most, int keep), {
	var s = globalThis.swgParked;
	if (s) { s.keep = keep; s.fit(most); s.trim(keep ? most : 0); }
});
EM_JS(double, swg_parked_count, (int what), {
	var s = globalThis.swgParked;
	return !s ? 0 : what === 2 ? s.peak : what === 3 ? s.dropped : s.spareBytes;
});
EM_JS(double, swg_parked_bytes, (), { return globalThis.swgParked ? globalThis.swgParked.bytes : 0; });
EM_JS(double, swg_parked_computer_gib, (), {
	var n = typeof navigator !== 'undefined' ? navigator.deviceMemory : 0;
	return n > 0 ? n : 8;
});

// ======================================================================

extern "C" int swg_frame_hidden(void) __attribute__((weak)); // wasm/frame/FrameYield.cpp: the page is hidden

namespace TextureSourceNamespace
{
	struct Source
	{
		std::string       name;
		int               start;
		int               length;
		double            id;
		byte             *file;  // the whole file while it is in the heap; its bytes begin at start
		unsigned          since; // the frame it came
		double            moved; // so much of it is outside already
		bool              asked;
		bool              failed;
	};

	std::list<Source *> ms_inHeap; // oldest first
	double   ms_heapBytes;
	unsigned ms_frame;
	double ms_lastId;
	double ms_most;      // bytes that may wait now
	bool   ms_entering = true;

	// HIDDEN-03: how much may wait in the heap in play, whatever arrives. The heap can't shrink, and with 1 MB a frame alone it
	// grew without a limit when more arrived than was drawn, the faster the fewer frames there were (a hidden page).
	// Hidden: never more than the first. Shown: above it 4 MB a frame leave, so that no frame gets long, and never more than the second.
	double const cs_heapInPlay = 128.0 * 1048576.0;
	double const cs_heapShown  = 512.0 * 1048576.0;
	int    ms_readAgain; // for measuring
	double ms_bytesAgain;

	// What swg_texture_source_count answers. The buffers and their store belong to the game's thread, the page asks from its own,
	// so the numbers are kept here, in the memory all threads share.
	long long ms_shown[6];

	void show()
	{
		double const now[6] = { swg_parked_bytes() + ms_heapBytes, static_cast<double>(ms_readAgain), swg_parked_count(2), swg_parked_count(3), swg_parked_count(4), ms_bytesAgain };
		for (int i = 0; i < 6; ++i)
			__atomic_store_n(&ms_shown[i], static_cast<long long>(now[i]), __ATOMIC_RELAXED);
	}

	double most(bool const entering)
	{
		static double const play = ConfigFile::getKeyInt("ClientGraphics", "demandKeepMb", 256) * 1048576.0;
		static double const enter = ConfigFile::getKeyInt("ClientGraphics", "demandKeepEnteringMb", 0) * 1048576.0;
		if (!entering)
			return play;
		if (enter > 0.0)
			return enter;
		double const gib = swg_parked_computer_gib();
		return (gib >= 8.0 ? 1024.0 : 512.0) * 1048576.0;
	}

	void take(Source &source, byte * const file)
	{
		source.file = file;
		source.since = ms_frame;
		source.moved = 0.0;
		ms_heapBytes += source.length;
		ms_inHeap.push_back(&source);
		show();
	}

	void freeFile(Source &source)
	{
		delete [] source.file;
		source.file = NULL;
		ms_heapBytes -= source.length;
		ms_inHeap.remove(&source);
	}

	// Moves up to so many bytes of the oldest picture out. When all are out, or there is no room outside, it leaves the heap.
	// False: a part is still to come.
	bool moveOldest(double &left)
	{
		Source &source = *ms_inHeap.front();
		double const rest = source.length - source.moved;
		double const bytes = rest < left ? rest : left;
		bool const kept = swg_parked_put(source.id, source.file + source.start + static_cast<size_t>(source.moved), source.moved, bytes, source.length, ms_most, ms_entering) != 0;
		source.moved += bytes;
		left -= bytes;
		if (kept && source.moved < source.length)
			return false;
		freeFile(source);
		return true;
	}

	// Before a picture comes into the heap: the oldest make room. Frames may be rare, so this doesn't wait for the next one.
	void makeRoom(double const length)
	{
		if (ms_entering)
			return;
		double const limit = &swg_frame_hidden && swg_frame_hidden() ? cs_heapInPlay : cs_heapShown;
		double left = 1.0e15;
		while (!ms_inHeap.empty() && ms_heapBytes + length > limit)
			moveOldest(left);
	}

	void drop(Source &source)
	{
		if (source.file)
			freeFile(source);
		swg_parked_drop(source.id);
		show();
	}

	bool isThere(Source const &source)
	{
		return source.file || swg_parked_has(source.id);
	}

	bool read(Source &source)
	{
		AbstractFile * const file = TreeFile::open(source.name.c_str(), AbstractFile::PriorityData, true);
		if (!file)
			return false;
		bool good = file->length() == source.start + source.length;
		if (good)
		{
			byte * const bytes = file->readEntireFileAndClose();
			good = bytes != NULL;
			if (good)
			{
				makeRoom(source.length);
				take(source, bytes);
			}
		}
		delete file;
		++ms_readAgain;
		ms_bytesAgain += source.length;
		show();
		return good;
	}

	void loaded(void * const data)
	{
		Source &source = *static_cast<Source *>(data);
		source.asked = false;
		source.failed = !isThere(source) && !read(source);
	}
}
using namespace TextureSourceNamespace;

// ======================================================================

// file: new [], belongs to the source from now on
extern "C" void *swg_texture_source_new(char const * const name, int const start, int const length, byte * const file)
{
	Source * const source = new Source;
	source->name = name;
	source->start = start;
	source->length = length;
	source->id = ++ms_lastId;
	source->asked = false;
	source->failed = false;
	if (ms_most <= 0.0)
		ms_most = most(true);
	makeRoom(length);
	take(*source, file);
	return source;
}

// how: 0 only look, 1 have it read, 2 read it now. 1: there, 0: not yet, -1: the last attempt failed.
extern "C" int swg_texture_source_ask(void * const data, int const how)
{
	Source &source = *static_cast<Source *>(data);
	if (isThere(source))
		return 1;
	if (how == 2)
		return read(source) ? 1 : -1;
	if (source.asked || !how)
		return 0;
	if (source.failed)
	{
		source.failed = false;
		return -1;
	}
	if (!AsynchronousLoader::isEnabled())
		return read(source) ? 1 : -1;
	source.asked = true;
	AsynchronousLoader::addFile(source.name.c_str(), loaded, &source);
	return isThere(source) ? 1 : 0;
}

extern "C" void swg_texture_source_copy(void * const data, double const at, int const bytes, void * const to)
{
	Source const &source = *static_cast<Source const *>(data);
	if (source.file)
		memcpy(to, source.file + source.start + static_cast<size_t>(at), bytes);
	else
		swg_parked_get(source.id, at, bytes, to);
}

extern "C" void swg_texture_source_used(void * const data)
{
	drop(*static_cast<Source *>(data));
}

extern "C" void swg_texture_source_delete(void * const data)
{
	Source * const source = static_cast<Source *>(data);
	if (source->asked)
		AsynchronousLoader::remove(loaded, source);
	drop(*source);
	delete source;
}

// Once a frame: moves what has waited out of the heap.
extern "C" void swg_texture_source_frame(int const entering, int const busy)
{
	++ms_frame;
	double const now = most(entering != 0);
	static int was = -1;
	if (now != ms_most || entering != was)
		swg_parked_limit(now, entering);
	ms_most = now;
	was = entering;
	ms_entering = entering != 0;

	// Behind the loading picture up to 64 MB wait in the heap, and what is more moves at once. In the game a picture moves that
	// wasn't drawn for ten frames, 1 MB per frame, and none while pictures go to the card, unless too many wait: then 4 MB. (The
	// limit is in makeRoom.)
	double left = entering ? 1.0e15 : ms_heapBytes >= cs_heapInPlay ? 4.0 * 1048576.0 : busy ? 0.0 : 1048576.0;
	while (left > 0.0 && !ms_inHeap.empty() && (entering ? ms_heapBytes > 64.0 * 1048576.0 : ms_frame - ms_inHeap.front()->since > 10))
		if (!moveOldest(left))
			break;
	show();
}

// What this frame has left for work that may wait, after what the loader and the exchange took of it.
extern "C" double swg_texture_source_time(double const spentMs)
{
	if (spentMs > 0.0)
		FrameBudget::done(FrameBudget::K_exchange, spentMs, 0.0, 1.0);
	return FrameBudget::getLeft();
}

// For measuring. 0: bytes that wait, in and outside the heap, 1: files read a second time, 2: most bytes outside the heap at one
// time, 3: bytes let go unused because too many waited, 4: spare buffers, bytes, 5: bytes read a second time. Any thread may ask.
extern "C" char const *swg_texture_source_name(void * const data)
{
	return static_cast<Source const *>(data)->name.c_str();
}

extern "C" EMSCRIPTEN_KEEPALIVE double swg_texture_source_count(int const what)
{
	return what < 0 || what > 5 ? 0.0 : static_cast<double>(__atomic_load_n(&ms_shown[what], __ATOMIC_RELAXED));
}

#endif

// ======================================================================
