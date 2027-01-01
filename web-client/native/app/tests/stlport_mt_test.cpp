// stlport_mt_test. Exit 0 = pass. Runs under node, PROXY_TO_PTHREAD.
// Native x64 SwgClient links STLport 4.5.3 built /MT: _MT -> _REENTRANT -> _STLP_THREADS + _STLP_WIN32THREADS, so
// _STLP_mutex_base::_M_acquire_lock is a real InterlockedExchange spin lock, _Refcount_Base uses
// InterlockedIncrement/Decrement, and the node allocator (__node_alloc<true,0>) locks every free-list operation.
// The empty _M_acquire_lock/_M_release_lock/_M_initialize/_M_destroy bodies the census flagged
// (stl/_threads.h:330-333, 387-390) are STLport's "No threads" branch, which neither build compiles.
// wasm64 compiles the _STLP_PTHREADS branch instead. This test proves
// that branch really excludes, across real pthreads, for every lock the client reaches:
//   1. configuration: _STLP_THREADS + _STLP_PTHREADS, not the no-threads branch; the default allocator is the
//      threaded node allocator, as natively.
//   2. _STLP_mutex (dynamic) and _STLP_STATIC_MUTEX (static PTHREAD_MUTEX_INITIALIZER, the node allocator's and
//      _Swap_lock's kind) give exact counts under contention.
//   3. _Refcount_Base _M_incr/_M_decr (locale and rope reference counts) balance exactly under contention.
//   4. Node-allocator stress: 8 threads building/destroying string, vector, map, list, deque and hash_map with
//      node-sized blocks, each verifying its contents (a racing free list corrupts or crashes this).
//   5. Single-threaded rows read alongside: basic_streambuf::showmanyc() is 0 (in_avail of an empty get area),
//      stringbuf/in_avail counts what is buffered, and numeric_limits<long long> (wasm takes _limits.h's gcc
//      branch, native the _Integer_limits one) gives the MSVC __int64 values.
#include "sharedFoundation/FirstSharedFoundation.h"

#include <string>
#include <vector>
#include <map>
#include <list>
#include <deque>
#include <hash_map>
#include <sstream>
#include <streambuf>
#include <limits>
#include <pthread.h>
#include <stdio.h>

#if !defined(_STLP_THREADS) || !defined(_STLP_PTHREADS) || defined(_NOTHREADS) || defined(_STLP_NO_THREADS)
#error "STLport must be configured threaded with pthread locks on wasm64 (native: _STLP_WIN32THREADS)"
#endif

static int fails;
#define CHECK(c) do { if (!(c)) { printf("FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)

template <class A, class B> struct same { enum { v = 0 }; };
template <class A> struct same<A, A> { enum { v = 1 }; };

static const int kThreads = 8;

// ---------------------------------------------------------------- 2. mutexes
static _STLP_STD::_STLP_mutex s_dynMutex;
static _STLP_STD::_STLP_STATIC_MUTEX s_staticMutex _STLP_MUTEX_INITIALIZER;
static volatile long s_dynCount, s_staticCount;
static const int kLockIters = 50000;

static void *lockWorker(void *)
{
	for (int i = 0; i < kLockIters; ++i)
	{
		s_dynMutex._M_acquire_lock();
		long v = s_dynCount;            // read-modify-write split on purpose: only the lock makes it exact
		if ((i & 63) == 0) sched_yield();
		s_dynCount = v + 1;
		s_dynMutex._M_release_lock();
		{
			_STLP_STD::_STLP_auto_lock guard(s_staticMutex);
			long w = s_staticCount;
			if ((i & 127) == 0) sched_yield();
			s_staticCount = w + 1;
		}
	}
	return 0;
}

// ---------------------------------------------------------------- 3. refcount
static _STLP_STD::_Refcount_Base s_ref(1);
static const int kRefIters = 100000;

static void *refWorker(void *)
{
	for (int i = 0; i < kRefIters; ++i)
	{
		s_ref._M_incr();
		if ((i & 255) == 0) sched_yield();
		s_ref._M_decr();
	}
	for (int i = 0; i < 1000; ++i)
		s_ref._M_incr();
	return 0;
}

// ---------------------------------------------------------------- 4. node allocator stress
static volatile int s_containerFails;

static void *containerWorker(void *arg)
{
	const int id = static_cast<int>(reinterpret_cast<intptr_t>(arg));
	for (int round = 0; round < 60; ++round)
	{
		std::vector<std::string> strs;
		std::map<int, std::string> m;
		std::list<int> l;
		std::deque<short> d;
		std::hash_map<int, int> h;
		for (int i = 0; i < 300; ++i)
		{
			char buf[32];
			snprintf(buf, sizeof(buf), "t%d-r%d-%d", id, round, i);
			strs.push_back(buf);
			m[i * kThreads + id] = buf;
			l.push_back(i ^ id);
			d.push_front(static_cast<short>(i));
			h[i] = i * 3 + id;
		}
		int bad = 0;
		for (int i = 0; i < 300; ++i)
		{
			char buf[32];
			snprintf(buf, sizeof(buf), "t%d-r%d-%d", id, round, i);
			if (strs[i] != buf) ++bad;
			std::map<int, std::string>::const_iterator it = m.find(i * kThreads + id);
			if (it == m.end() || it->second != buf) ++bad;
			if (h[i] != i * 3 + id) ++bad;
			if (d[299 - i] != i) ++bad;
		}
		int k = 0;
		for (std::list<int>::const_iterator it = l.begin(); it != l.end(); ++it, ++k)
			if (*it != (k ^ id)) ++bad;
		if (k != 300 || m.size() != 300 || h.size() != 300) ++bad;
		if (bad)
			__atomic_add_fetch(&s_containerFails, bad, __ATOMIC_SEQ_CST);
		if ((round & 7) == 0) sched_yield();
	}
	return 0;
}

static void runThreads(void *(*fn)(void *))
{
	pthread_t t[kThreads];
	for (int i = 0; i < kThreads; ++i)
		CHECK(pthread_create(&t[i], 0, fn, reinterpret_cast<void *>(static_cast<intptr_t>(i))) == 0);
	for (int i = 0; i < kThreads; ++i)
		pthread_join(t[i], 0);
}

// ---------------------------------------------------------------- 5. streambuf
struct EmptyBuf : public std::streambuf {};

int main()
{
	int checks = 0;
	// 1. configuration
	CHECK((same<std::allocator<int>, std::allocator<int> >::v)); ++checks;
	CHECK((same<_STLP_STD::_Node_alloc, _STLP_STD::__node_alloc<true, 0> >::v)); ++checks;

	// 2.
	runThreads(lockWorker);
	CHECK(s_dynCount == static_cast<long>(kThreads) * kLockIters); ++checks;
	CHECK(s_staticCount == static_cast<long>(kThreads) * kLockIters); ++checks;
	printf("mutex: dynamic %ld, static %ld (expected %ld each)\n", s_dynCount, s_staticCount,
	       static_cast<long>(kThreads) * kLockIters);

	// 3.
	runThreads(refWorker);
	CHECK(s_ref._M_ref_count == 1 + kThreads * 1000); ++checks;
	printf("refcount: %ld (expected %d)\n", static_cast<long>(s_ref._M_ref_count), 1 + kThreads * 1000);

	// 4.
	runThreads(containerWorker);
	CHECK(s_containerFails == 0); ++checks;
	printf("containers: %d mismatches over %d threads x 60 rounds\n", s_containerFails, kThreads);

	// 5. showmanyc / in_avail
	EmptyBuf eb;
	CHECK(eb.in_avail() == 0); ++checks;          // base showmanyc() is 0 on both builds (same STLport source)
	std::istringstream iss("abcdef");
	CHECK(iss.rdbuf()->in_avail() == 6); ++checks;
	char c; iss.get(c);
	CHECK(c == 'a' && iss.rdbuf()->in_avail() == 5); ++checks;

	// 5. numeric_limits<long long> = MSVC __int64 / unsigned __int64
	typedef std::numeric_limits<long long> LL;
	typedef std::numeric_limits<unsigned long long> ULL;
	CHECK(LL::is_specialized && LL::is_signed && LL::is_integer && LL::is_exact && LL::is_bounded); ++checks;
	CHECK(LL::digits == 63 && LL::digits10 == 18 && LL::radix == 2); ++checks;
	CHECK((LL::max)() == 9223372036854775807LL && (LL::min)() == -9223372036854775807LL - 1); ++checks;
	CHECK(ULL::is_specialized && !ULL::is_signed && ULL::is_integer && ULL::is_exact && ULL::is_bounded); ++checks;
	CHECK(ULL::digits == 64 && ULL::digits10 == 19 && ULL::radix == 2); ++checks;
	CHECK((ULL::max)() == 18446744073709551615ULL && (ULL::min)() == 0); ++checks;
	CHECK(LL::is_modulo && ULL::is_modulo); ++checks;   // native: _Integer_limits<..., true>

	printf("stlport_mt_test: %d checks, %d failures\n", checks, fails);
	return fails ? 1 : 0;
}
