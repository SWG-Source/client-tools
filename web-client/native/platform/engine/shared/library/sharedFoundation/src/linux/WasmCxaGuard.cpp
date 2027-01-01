// ======================================================================
//
// WasmCxaGuard.cpp  (Emscripten platform layer; owner: win32 worker)
//
// Function-local static initialisation with the semantics of the native
// compiler, VS2013 (v120 toolset, no thread-safe statics): the "initialised"
// bit is set before the constructor runs, so a recursive call from inside the
// constructor (CuiVoiceChatManager's ctor -> setOtherPlayer -> getInstance ->
// Singleton<T>::getInstance's static) skips construction and gets the partly
// built object. libc++abi's guard instead deadlocks on same-thread recursion
// (with -pthread) or re-constructs (-fno-threadsafe-statics); neither matches.
//
// These strong definitions replace libc++abi's cxa_guard object (check the
// link map: cxa_guard.o must not appear).
//
// Guard word (wasm32 guard variables are 32 bits; compiled code tests byte 0):
//   1                 complete (byte 0 = 1)
//   token << 8        construction in progress by the thread with that token
//   0                 not constructed (or aborted)
// acquire: complete -> 0; in progress on this thread (recursion) -> 0, as MSVC
// 2013; free -> claim and 1. In progress on another thread -> wait until it
// completes or aborts (MSVC 2013 races here: both threads could construct;
// waiting is the well-defined choice and a recorded divergence).
// release -> complete, wake waiters. abort (exception in the constructor) ->
// cleared (MSVC's EH funclet resets the bit), wake waiters; a later call
// constructs again.
//
// ======================================================================

#include <emscripten/threading.h>
#include <limits.h>
#include <math.h>
#include <stdint.h>

namespace
{
	int s_nextToken = 0;
	thread_local int t_token = 0;

	inline int myToken()
	{
		if (!t_token)
		{
			t_token = __atomic_add_fetch(&s_nextToken, 1, __ATOMIC_RELAXED) & 0xFFFFFF;   // 24-bit thread token
			if (!t_token)
				t_token = 1;
		}
		return t_token;
	}
}

extern "C" int __cxa_guard_acquire(int32_t *guard)
{
	int const me = myToken() << 8;
	for (;;)
	{
		int32_t v = __atomic_load_n(guard, __ATOMIC_ACQUIRE);
		if (v & 0xFF)
			return 0;                       // complete
		if (v == 0)
		{
			if (__atomic_compare_exchange_n(guard, &v, me, false, __ATOMIC_ACQ_REL, __ATOMIC_ACQUIRE))
				return 1;                   // this thread constructs
			continue;
		}
		if (v == me)
			return 0;                       // recursion: partly built object, as MSVC 2013
		emscripten_futex_wait(guard, static_cast<uint32_t>(v), INFINITY);   // another thread constructs
	}
}

extern "C" void __cxa_guard_release(int32_t *guard)
{
	__atomic_store_n(guard, 1, __ATOMIC_RELEASE);
	emscripten_futex_wake(guard, INT_MAX);
}

extern "C" void __cxa_guard_abort(int32_t *guard)
{
	__atomic_store_n(guard, 0, __ATOMIC_RELEASE);
	emscripten_futex_wake(guard, INT_MAX);
}
