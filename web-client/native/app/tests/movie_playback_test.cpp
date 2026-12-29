// movie_playback_test: wasm64 movie playback integration at the Movie API level.
// Native x64 plays .bik movies through Heron's FFmpeg replacement (BinkVideo -> Movie::Player -> Movie::Decoder ->
// waveOut). wasm64 links the same player/decoder (published libswgmovie.a) with the game mixer as the PCM sink
// (swg_movie_audio_* hooks, implemented by clientAudio's GameAudio; tests that side). This test replaces the sink
// with a recorder and checks, for all 13 shipped sku0 movies, what BinkVideo::service/pause/setVolume/setSoundOnOff
// rely on:
//   1. audio sync: after the player has shown N frames, the sink holds exactly the decoder's PCM for frames 0..N-1,
//      in the same write chunks (one write per decoder callback), scaled pcm*gain/32768 as Heron does;
//   2. timing: frame n is due at n*secondsPerFrame after the first update; at most 4 frames per update after a stall;
//      pause holds the clock (no catch-up after resume) and pauses/restarts the sink;
//   3. end and loop: a non-looping movie ends after exactly info.frames frames (update -> false, loops 1); a looping
//      one keeps the sink's queued tail at the wrap (no reset, as Bink; AV-09), counts the loop and restarts at frame 0
//      with frame 0's PCM;
//   4. volume 0 (setSoundOnOff(false)) still submits (silent) PCM so the clock-free sink keeps the same queue shape;
//      a sink that refuses writes leaves audioSubmitted() false; a movie without a sink plays silently.
// Movies are read in place from the installed client archives (uncompressed .tre entries listed in
// replacement/tests/rows-sku0.txt); no game data is copied. Built and run by run-movie-test.sh.
#include "MovieDecoder.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <time.h>

static int checks = 0, failures = 0;
#define CHECK(c) do { ++checks; if (!(c)) { ++failures; printf("FAIL line %d: %s\n", __LINE__, #c); fflush(stdout); } } while (0)

static const char *ROWS = "${SWG_PORT_ROOT}/replacement/tests/rows-sku0.txt";

// ---------------------------------------------------------------- recording sink (stands in for GameAudio's hooks)
struct Sink
{
	int rate, channels, paused, resets, closed, refuse;
	long long samples;
	unsigned long long hash;
	int writes;
};
static Sink *g_last = 0;
static int g_refuseAll = 0, g_noSink = 0;
static unsigned long long fnv(unsigned long long h, const short *p, int n)
{
	const unsigned char *b = reinterpret_cast<const unsigned char *>(p);
	for (int i = 0; i < n * 2; ++i) { h ^= b[i]; h *= 1099511628211ull; }
	return h;
}
extern "C" void *swg_movie_audio_open(int rate, int channels)
{
	if (g_noSink) return 0;
	Sink *s = new Sink();
	memset(s, 0, sizeof *s);
	s->rate = rate; s->channels = channels; s->refuse = g_refuseAll; s->hash = 1469598103934665603ull;
	g_last = s;
	return s;
}
extern "C" int swg_movie_audio_write(void *p, const short *pcm, int count)
{
	Sink *s = static_cast<Sink *>(p);
	if (s->refuse) return 0;
	s->samples += count; s->hash = fnv(s->hash, pcm, count); ++s->writes;
	return 1;
}
extern "C" void swg_movie_audio_pause(void *p, int paused) { static_cast<Sink *>(p)->paused = paused; }
extern "C" void swg_movie_audio_reset(void *p) { ++static_cast<Sink *>(p)->resets; }
extern "C" void swg_movie_audio_close(void *p) { static_cast<Sink *>(p)->closed = 1; if (g_last == p) g_last = 0; delete static_cast<Sink *>(p); }

// ---------------------------------------------------------------- movie source (entry inside a .tre)
struct Fixture { FILE *file; long long base; };
static int readAt(void *ctx, int pos, unsigned char *out, int bytes)
{
	Fixture &f = *static_cast<Fixture *>(ctx);
	if (fseeko(f.file, f.base + pos, SEEK_SET)) return 0;
	return static_cast<int>(fread(out, 1, bytes, f.file));
}

// Decoder reference: per-frame cumulative samples, per-write hashes at a given gain.
struct Ref
{
	int frames, gain;
	long long *cum;            // cum[n] = samples in frames 0..n-1
	unsigned long long *hash;  // hash[n] = FNV of gained PCM of frames 0..n-1, in write order
	int *writes;               // writes[n] = number of decoder callbacks in frames 0..n-1
	long long sum; unsigned long long h; int w;
};
static void refAudio(void *ctx, const short *pcm, int count)
{
	Ref &r = *static_cast<Ref *>(ctx);
	if (count <= 0 || count > 4096) return;           // Player::submit drops these too
	short buf[4096];
	for (int i = 0; i < count; ++i) buf[i] = static_cast<short>(pcm[i] * r.gain / 32768);
	r.sum += count; r.h = fnv(r.h, buf, count); ++r.w;
}
static bool buildRef(Movie::Source src, Ref &r, int frames, int gain)
{
	Movie::Info info = {};
	Movie::Decoder *d = Movie::open(src, info);
	if (!d) return false;
	if (frames > info.frames) frames = info.frames;
	r.frames = frames; r.gain = gain; r.sum = 0; r.h = 1469598103934665603ull; r.w = 0;
	r.cum = new long long[frames + 1]; r.hash = new unsigned long long[frames + 1]; r.writes = new int[frames + 1];
	r.cum[0] = 0; r.hash[0] = r.h; r.writes[0] = 0;
	for (int n = 0; n < frames; ++n)
	{
		if (!Movie::next(d, refAudio, &r)) { Movie::close(d); return false; }
		r.cum[n + 1] = r.sum; r.hash[n + 1] = r.h; r.writes[n + 1] = r.w;
	}
	Movie::close(d);
	return true;
}
static void freeRef(Ref &r) { delete[] r.cum; delete[] r.hash; delete[] r.writes; }
// True if the sink holds exactly the player output for frames 0..n-1 for some n in [lo, hi] (frames without audio
// make neighbouring n indistinguishable from the sink, so callers give the range the clock allows).
static bool shown(const Ref &r, const Sink *s, int lo, int hi)
{
	for (int n = lo < 0 ? 0 : lo; n <= hi && n <= r.frames; ++n)
		if (r.cum[n] == s->samples && r.hash[n] == s->hash && r.writes[n] == s->writes) return true;
	return false;
}
// Frames due by time t for a player whose clock started at t0 (frame n is due at n*spf), capped at prev+4 per update.
static int due(double t, double t0, double spf, int prev) { int d = 1 + static_cast<int>((t - t0) / spf); return d < prev + 4 ? d : prev + 4; }

static double now() { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec + t.tv_nsec * 1e-9; }
static void sleepUntil(double t) { for (double d; (d = t - now()) > 0; ) usleep(static_cast<useconds_t>(d * 1e6 > 2000 ? d * 1e6 - 1000 : 200)); }

struct Movie1 { char path[1024], name[256]; long long base; int size; };

// 1 + 2 + 4: sync, timing, pause, volume, on one movie.
static void timingAndSync(const Movie1 &m, bool deep)
{
	Fixture f = { fopen(m.path, "rb"), m.base };
	CHECK(f.file != 0);
	if (!f.file) return;
	Movie::Source src = { &f, m.size, readAt };
	Ref ref;
	CHECK(buildRef(src, ref, 40, 32768));
	Movie::Info info = {};
	Movie::Player *p = Movie::create(src, info);
	CHECK(p != 0 && g_last != 0);
	if (!p || !g_last) { fclose(f.file); return; }
	Sink *s = g_last;
	CHECK(s->rate == info.sampleRate && s->channels == info.channels && info.channels >= 1);
	const double spf = info.secondsPerFrame;
	int loops = 0; bool changed = false;
	const double t0 = now();
	CHECK(Movie::update(p, false, loops, changed) && changed);            // first update shows frame 0 at once
	CHECK(shown(ref, s, 1, 1));
	CHECK(Movie::audioSubmitted(p));
	if (deep)
	{
		// Frame n is due at n*spf: halfway between frames 2 and 3 exactly 3 frames are shown (0, 1, 2).
		sleepUntil(t0 + 2.5 * spf);
		changed = false;
		CHECK(Movie::update(p, false, loops, changed) && changed);
		CHECK(shown(ref, s, 3, 3));
		changed = false;
		CHECK(Movie::update(p, false, loops, changed) && !changed);        // nothing new before 3*spf
		CHECK(shown(ref, s, 3, 3));
		// Stall of ~10 frames: one update catches up at most 4 frames, the next ones the rest.
		sleepUntil(t0 + 12.5 * spf);
		int prev = 3;
		for (int k = 0; k < 3; ++k)
		{
			const double a = now();
			Movie::update(p, false, loops, changed);
			const double b = now();
			const int lo = due(a - 0.002, t0, spf, prev), hi = due(b, t0 - 0.002, spf, prev);
			CHECK(k == 0 ? lo == 7 && hi == 7 : true);                    // capped: 3 + 4
			CHECK(shown(ref, s, lo, hi));
			prev = hi;
		}
		const int beforePause = prev;
		// Pause holds both the sink and the clock: no catch-up after a 0.3 s pause.
		Movie::pause(p, true);
		CHECK(s->paused == 1);
		const double tp = now();
		sleepUntil(tp + 0.3);
		changed = false;
		CHECK(Movie::update(p, false, loops, changed) && !changed);
		CHECK(shown(ref, s, beforePause, beforePause));
		Movie::pause(p, false);
		CHECK(s->paused == 0);
		Movie::update(p, false, loops, changed);
		CHECK(shown(ref, s, beforePause, beforePause + 1));                // never the ~9 frames of the pause
		// Volume 0 (BinkVideo::setSoundOnOff(false)): PCM keeps flowing, zeroed; restoring gain restores samples.
		Movie::volume(p, 0);
		const long long before = s->samples;
		sleepUntil(now() + 3.2 * spf);
		Movie::update(p, false, loops, changed);
		CHECK(s->samples > before);
		Movie::volume(p, 40000);                                           // clamps to 32768
	}
	Movie::destroy(p);
	CHECK(g_last == 0);                                                    // sink closed on destroy
	freeRef(ref);
	fclose(f.file);
}

// Gain: pcm*gain/32768 per sample, same chunks.
static void gainCheck(const Movie1 &m)
{
	Fixture f = { fopen(m.path, "rb"), m.base };
	Movie::Source src = { &f, m.size, readAt };
	Ref ref;
	CHECK(buildRef(src, ref, 4, 12345));
	Movie::Info info = {};
	Movie::Player *p = Movie::create(src, info);
	CHECK(p && g_last);
	if (!p || !g_last) { fclose(f.file); return; }
	Movie::volume(p, 12345);
	int loops = 0; bool changed = false;
	Movie::update(p, false, loops, changed);
	CHECK(shown(ref, g_last, 1, 1));
	Movie::destroy(p);
	freeRef(ref);
	fclose(f.file);
}

// 3: end and loop, in real time, on the shortest movie.
static void endAndLoop(const Movie1 &m)
{
	Fixture f = { fopen(m.path, "rb"), m.base };
	Movie::Source src = { &f, m.size, readAt };
	Movie::Info info = {};
	Movie::Decoder *d = Movie::open(src, info);
	CHECK(d != 0);
	if (!d) return;
	Movie::close(d);
	Ref ref;
	CHECK(buildRef(src, ref, info.frames, 32768));
	for (int pass = 0; pass < 2; ++pass)
	{
		const bool loop = pass == 1;
		Movie::Player *p = Movie::create(src, info);
		Sink *s = g_last;
		int loops = 0; bool changed = false;
		const double t0 = now();
		bool going = true; int updates = 0;
		while (going && now() - t0 < info.frames * info.secondsPerFrame + 5.0)
		{
			going = Movie::update(p, loop, loops, changed);
			++updates;
			if (loop && loops == 1) break;
			usleep(4000);
		}
		const double wall = now() - t0;
		const double dur = info.frames * info.secondsPerFrame;
		printf("  %s loop=%d: %d frames %.3fs, wall %.3fs, updates %d, loops %d, resets %d\n", m.name, loop, info.frames, dur, wall, updates, loops, s->resets);
		if (!loop)
		{
			CHECK(!going && loops == 1);
			CHECK(shown(ref, s, info.frames, info.frames));                  // every frame's PCM, nothing else
			CHECK(wall >= (info.frames - 1) * info.secondsPerFrame && wall < dur + 0.25);
			changed = false;
			CHECK(!Movie::update(p, false, loops, changed) && !changed);   // stays ended
		}
		else
		{
			CHECK(going && loops == 1 && s->resets == 0);   // AV-09: no reset at the wrap (Claude AUDIO lane)
			CHECK(wall >= dur - 0.02 && wall < dur + 0.25);
			// After the wrap the sink got all frames, then frame 0 of the reopened decoder.
			Ref again;
			CHECK(buildRef(src, again, 1, 32768));
			CHECK(s->samples == ref.cum[info.frames] + again.cum[1]);
			freeRef(again);
		}
		Movie::destroy(p);
	}
	freeRef(ref);
	fclose(f.file);
}

int main()
{
	FILE *rows = fopen(ROWS, "r");
	CHECK(rows != 0);
	if (!rows) { printf("movie_playback_test: %d checks, %d failures\n", checks, failures); return 1; }
	Movie1 ms[16]; int n = 0;
	while (n < 16 && fscanf(rows, "%1023s %lld %d %255s", ms[n].path, &ms[n].base, &ms[n].size, ms[n].name) == 4) ++n;
	fclose(rows);
	CHECK(n == 13);
	int shortest = 0; double shortestDur = 1e9;
	for (int i = 0; i < n; ++i)
	{
		Fixture f = { fopen(ms[i].path, "rb"), ms[i].base };
		Movie::Source src = { &f, ms[i].size, readAt };
		Movie::Info info = {};
		Movie::Decoder *d = f.file ? Movie::open(src, info) : 0;
		CHECK(d != 0 && info.width == 1024 && info.height == 768 && info.channels > 0);
		if (d) Movie::close(d);
		if (f.file) fclose(f.file);
		const double dur = info.frames * info.secondsPerFrame;
		printf("%s: %d frames @ %.4f s, %d Hz x%d\n", ms[i].name, info.frames, info.secondsPerFrame, info.sampleRate, info.channels);
		if (dur > 0 && dur < shortestDur) { shortestDur = dur; shortest = i; }
		timingAndSync(ms[i], i == 0 || i == 2);
	}
	gainCheck(ms[0]);
	// Sink refusal (waveOut queue full / device lost) and no sink at all.
	{
		Fixture f = { fopen(ms[0].path, "rb"), ms[0].base };
		Movie::Source src = { &f, ms[0].size, readAt };
		Movie::Info info = {};
		g_refuseAll = 1;
		Movie::Player *p = Movie::create(src, info);
		int loops = 0; bool changed = false;
		CHECK(Movie::update(p, false, loops, changed) && changed && !Movie::audioSubmitted(p));
		Movie::destroy(p);
		g_refuseAll = 0; g_noSink = 1;
		p = Movie::create(src, info);
		CHECK(p != 0 && g_last == 0);
		changed = false;
		CHECK(Movie::update(p, false, loops, changed) && changed && !Movie::audioSubmitted(p));
		Movie::destroy(p);
		g_noSink = 0;
		fclose(f.file);
	}
	endAndLoop(ms[shortest]);
	printf("movie_playback_test: %d checks, %d failures\n", checks, failures);
	return failures ? 1 : 0;
}
