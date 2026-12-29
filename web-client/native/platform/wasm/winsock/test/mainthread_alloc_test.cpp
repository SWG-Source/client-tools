// mainthread_alloc_test.cpp (P6/worker, TEST ONLY) - proves that sending datagrams never makes the browser
// main thread call malloc/free, and that the bytes and order of every datagram reach the WebSocket unchanged.
//
// Why: on the browser main thread a contended allocator mutex is a busy-wait (emscripten_futex_wait), so a
// main-thread free() per sent datagram stalls the page while loader threads allocate. WasmWinsock now queues
// outgoing frames in one shared ring that the main thread drains with Atomics.waitAsync (no proxied call, no
// allocation per datagram).
//
// How: this file replaces malloc/free/calloc/realloc/memalign/posix_memalign (strong definitions forwarding
// to emscripten_builtin_*), so every allocation - wasm-internal, the runtime's proxy queue, and the JS `_malloc`
// / `_free` exports - is counted when it runs on the main browser thread inside the measured window.
// During the window:
//   - kSenders pthreads hammer sendto() on their own sockets (sizes 0..1400 plus 30000-byte frames that wrap
//     the ring),
//   - kHolders pthreads keep the allocator lock busy: mallinfo() walks every chunk of a heap holding
//     kLiveChunks live allocations while holding the global dlmalloc mutex, and malloc/free churn in between.
// Pass: zero main-thread allocator calls in the window, every datagram delivered (a blocking sendto waits for
// ring room, so nothing is dropped), and mainthread_alloc_pre.js finds every
// frame byte-identical and in send order per socket. Also checked outside the window: frames sent before a
// socket's WebSocket opens are held and sent in order, and frames sent before closesocket() leave before close.
// Build/run: build_mainthread_alloc_test.sh (builds this against the current and the pre-change winsock).

#include <winsock.h>
#include <emscripten/emscripten.h>
#include <emscripten/heap.h>
#include <emscripten/threading.h>
#include <malloc.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

extern "C" int swg_winsock_debug_net_state(SOCKET s);
extern "C" int swg_winsock_debug_out_full() __attribute__((weak));

// ----------------------------------------------------------------------
// Win32 last error (normally the win32 layer)

static thread_local DWORD t_lastError;
extern "C" void WINAPI SetLastError(DWORD e) { t_lastError = e; }
extern "C" DWORD WINAPI GetLastError(void) { return t_lastError; }

// ----------------------------------------------------------------------
// Allocator instrumentation

static int    s_window;          // atomic: 1 while measuring
static int    s_mainCalls;       // atomic: main-thread allocator calls in the window
static int    s_mainMallocs;     // atomic
static int    s_mainFrees;       // atomic
static double s_mainMs;          // main thread only: time inside allocator calls in the window
static double s_mainMaxMs;       // main thread only: longest single call

namespace
{
	struct Probe
	{
		bool on;
		double t0;
		explicit Probe(int *kind)
		{
			on = __atomic_load_n(&s_window, __ATOMIC_SEQ_CST) && emscripten_is_main_browser_thread();
			if (on)
			{
				__atomic_fetch_add(&s_mainCalls, 1, __ATOMIC_SEQ_CST);
				__atomic_fetch_add(kind, 1, __ATOMIC_SEQ_CST);
				t0 = emscripten_get_now();
			}
		}
		~Probe()
		{
			if (on)
			{
				double const d = emscripten_get_now() - t0;
				s_mainMs += d;
				if (d > s_mainMaxMs)
					s_mainMaxMs = d;
			}
		}
	};
}

extern "C"
{
	void *malloc(size_t n) { Probe p(&s_mainMallocs); return emscripten_builtin_malloc(n); }
	void free(void *q) { Probe p(&s_mainFrees); emscripten_builtin_free(q); }
	void *calloc(size_t a, size_t b) { Probe p(&s_mainMallocs); return emscripten_builtin_calloc(a, b); }
	void *realloc(void *q, size_t n) { Probe p(&s_mainMallocs); return emscripten_builtin_realloc(q, n); }
	void *memalign(size_t a, size_t n) { Probe p(&s_mainMallocs); return emscripten_builtin_memalign(a, n); }
	void *aligned_alloc(size_t a, size_t n) { Probe p(&s_mainMallocs); return emscripten_builtin_memalign(a, n); }
	int posix_memalign(void **out, size_t a, size_t n)
	{
		Probe p(&s_mainMallocs);
		void *const q = emscripten_builtin_memalign(a, n);
		if (!q)
			return 12; // ENOMEM
		*out = q;
		return 0;
	}
}

// ----------------------------------------------------------------------

static int s_checks = 0, s_failures = 0;
#define CHECK(c) do { ++s_checks; if (!(c)) { ++s_failures; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

int const kSenders    = 6;
int const kPerSender  = 4000;    // at least this many per sender ...
double const kMinWindowMs = 5000; // ... and for at least this long, paced, so the holders overlap the sends
int const kHolders    = 3;
int const kLiveChunks = 60000;   // per holder

// Frame generator, mirrored in mainthread_alloc_pre.js.
static int frameLen(int tid, int seq)
{
	if (seq % 97 == 96)
		return 30000;
	return 8 + (seq * 37 + tid * 11) % 1393; // 8..1400
}
static void fillFrame(unsigned char *b, int tid, int seq, int len)
{
	memcpy(b, &tid, 4);
	memcpy(b + 4, &seq, 4);
	for (int i = 8; i < len; ++i)
		b[i] = static_cast<unsigned char>(tid * 131 + seq * 7 + i);
}

static sockaddr_in dest(int port)
{
	sockaddr_in a;
	memset(&a, 0, sizeof(a));
	a.sin_family = AF_INET;
	a.sin_addr.s_addr = inet_addr("127.0.0.1");
	a.sin_port = htons(static_cast<u_short>(port));
	return a;
}

static SOCKET openUdp()
{
	return socket(AF_INET, SOCK_DGRAM, 0);
}

static bool waitOpen(SOCKET s)
{
	for (int i = 0; i < 2000; ++i)
	{
		if (swg_winsock_debug_net_state(s) == 1)
			return true;
		usleep(1000);
	}
	return false;
}

static pthread_barrier_t s_start;
static int s_holdersStop;       // atomic
static int s_sendErrors;        // atomic
static int *s_received;         // JS writes the number of hammer frames seen (Atomics)
static SOCKET s_senderSocket[kSenders];
static int s_sent[kSenders];
static double s_hammerStart;

static void *senderMain(void *arg)
{
	int const tid = static_cast<int>(reinterpret_cast<intptr_t>(arg));
	static thread_local unsigned char buf[30000];
	sockaddr_in const to = dest(9000 + tid);
	pthread_barrier_wait(&s_start);
	int seq = 0;
	for (;; ++seq)
	{
		if (seq >= kPerSender && emscripten_get_now() - s_hammerStart >= kMinWindowMs)
			break;
		if ((seq & 63) == 63)
			usleep(500);
		int const len = frameLen(tid, seq);
		fillFrame(buf, tid, seq, len);
		if (sendto(s_senderSocket[tid], reinterpret_cast<char *>(buf), len, 0, reinterpret_cast<const sockaddr *>(&to), sizeof(to)) != len)
			__atomic_fetch_add(&s_sendErrors, 1, __ATOMIC_SEQ_CST);
	}
	__atomic_store_n(&s_sent[tid], seq, __ATOMIC_SEQ_CST);
	return 0;
}

static int s_holderCycles;      // atomic: mallinfo() walks completed
static double s_holderMaxMs;    // longest mallinfo() (lock hold) seen

static void *holderMain(void *)
{
	void **live = static_cast<void **>(malloc(sizeof(void *) * kLiveChunks));
	for (int i = 0; i < kLiveChunks; ++i)
		live[i] = malloc(16 + (i % 48) * 8);
	pthread_barrier_wait(&s_start);
	unsigned r = 12345;
	while (!__atomic_load_n(&s_holdersStop, __ATOMIC_SEQ_CST))
	{
		double const t0 = emscripten_get_now();
		struct mallinfo mi = mallinfo(); // walks every chunk under the global allocator mutex
		double const d = emscripten_get_now() - t0;
		(void)mi;
		if (d > s_holderMaxMs)
			s_holderMaxMs = d;
		__atomic_fetch_add(&s_holderCycles, 1, __ATOMIC_SEQ_CST);
		for (int k = 0; k < 64; ++k)
		{
			r = r * 1103515245u + 12345u;
			int const i = static_cast<int>((r >> 8) % kLiveChunks);
			free(live[i]);
			live[i] = malloc(16 + (r % 4096));
		}
	}
	for (int i = 0; i < kLiveChunks; ++i)
		free(live[i]);
	free(live);
	return 0;
}

int main()
{
	WSADATA wsa;
	CHECK(WSAStartup(MAKEWORD(2, 2), &wsa) == 0);

	// --- send before open: held, then sent in order (outside the window: socket() proxies its open)
	{
		SOCKET s = openUdp();
		CHECK(s != INVALID_SOCKET);
		sockaddr_in const to = dest(8001);
		for (int i = 0; i < 20; ++i)
		{
			unsigned char b[64];
			fillFrame(b, 100, i, 40);
			CHECK(sendto(s, reinterpret_cast<char *>(b), 40, 0, reinterpret_cast<const sockaddr *>(&to), sizeof(to)) == 40);
		}
		CHECK(waitOpen(s));
		// --- send then close at once: every frame leaves before the WebSocket closes
		for (int i = 20; i < 60; ++i)
		{
			unsigned char b[64];
			fillFrame(b, 100, i, 40);
			CHECK(sendto(s, reinterpret_cast<char *>(b), 40, 0, reinterpret_cast<const sockaddr *>(&to), sizeof(to)) == 40);
		}
		CHECK(closesocket(s) == 0);
	}

	// --- the hammer
	for (int t = 0; t < kSenders; ++t)
	{
		s_senderSocket[t] = openUdp();
		CHECK(s_senderSocket[t] != INVALID_SOCKET);
	}
	for (int t = 0; t < kSenders; ++t)
		CHECK(waitOpen(s_senderSocket[t]));
	s_received = static_cast<int *>(malloc(sizeof(int)));
	*s_received = 0;
	MAIN_THREAD_EM_ASM({ Module.swgTest.armHammer($0, $1); }, s_received, kSenders);

	pthread_barrier_init(&s_start, 0, kSenders + kHolders + 1);
	pthread_t th[kSenders + kHolders];
	for (int t = 0; t < kSenders; ++t)
		pthread_create(&th[t], 0, senderMain, reinterpret_cast<void *>(static_cast<intptr_t>(t)));
	for (int h = 0; h < kHolders; ++h)
		pthread_create(&th[kSenders + h], 0, holderMain, 0);
	usleep(200000); // threads up and holders' heaps built (thread creation proxies to the main thread)

	__atomic_store_n(&s_window, 1, __ATOMIC_SEQ_CST);
	double const t0 = emscripten_get_now();
	s_hammerStart = t0;
	pthread_barrier_wait(&s_start);
	for (int t = 0; t < kSenders; ++t)
		pthread_join(th[t], 0);
	int want = 0;
	for (int t = 0; t < kSenders; ++t)
		want += s_sent[t];
	double deadline = emscripten_get_now() + 120000;
	while (__atomic_load_n(s_received, __ATOMIC_SEQ_CST) < want && emscripten_get_now() < deadline)
		usleep(1000);
	double const elapsed = emscripten_get_now() - t0;
	__atomic_store_n(&s_window, 0, __ATOMIC_SEQ_CST);
	__atomic_store_n(&s_holdersStop, 1, __ATOMIC_SEQ_CST);
	for (int h = 0; h < kHolders; ++h)
		pthread_join(th[kSenders + h], 0);

	int const got = __atomic_load_n(s_received, __ATOMIC_SEQ_CST);
	int const outFull = swg_winsock_debug_out_full ? swg_winsock_debug_out_full() : 0;
	printf("hammer: %d senders, %d datagrams in %.0f ms; frames seen %d/%d; send errors %d; sendto found the ring full %d times (blocked for room)\n",
		kSenders, want, elapsed, got, want, s_sendErrors, outFull);
	printf("holders: %d mallinfo() lock holds, longest %.2f ms\n", s_holderCycles, s_holderMaxMs);
	printf("main thread in window: allocator calls %d (malloc-family %d, free %d), %.2f ms inside, longest %.3f ms\n",
		s_mainCalls, s_mainMallocs, s_mainFrees, s_mainMs, s_mainMaxMs);

	CHECK(got == want);
	CHECK(s_sendErrors == 0);
	CHECK(s_holderCycles > 0);
	CHECK(s_mainCalls == 0);

	for (int t = 0; t < kSenders; ++t)
		closesocket(s_senderSocket[t]);
	usleep(100000);
	int const jsErrors = MAIN_THREAD_EM_ASM_INT({ return Module.swgTest.verify($0); }, s_sent);
	CHECK(jsErrors == 0);
	WSACleanup();
	printf("%s: %d checks, %d failures\n", s_failures ? "FAILED" : "PASSED", s_checks, s_failures);
	return s_failures ? 1 : 0;
}
