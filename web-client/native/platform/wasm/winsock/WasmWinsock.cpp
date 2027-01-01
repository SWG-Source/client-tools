// ======================================================================
//
// WasmWinsock.cpp  (Emscripten platform layer; owner: shared-libs worker)
//
// Windows Sockets 1.1 datagram subset over the gateway's /udp WebSocket relay
// (swg-web-client-live lib/udp-relay.js): one WebSocket = one UDP socket; each
// binary frame is one datagram with a 6-byte header (IPv4 4 bytes, port uint16
// big-endian) naming the destination (outgoing) or the source (incoming).
// Declarations: platform/wasm/include/winsock.h. JS side: library_swg_winsock.js.
//
// Win32 semantics kept (Winsock documentation; values in winsock.h are the SDK's):
//   - WSAStartup reference count; every call before it (or after the last
//     WSACleanup) fails with WSANOTINITIALISED; the last WSACleanup closes all
//     sockets. Last error is the thread's Win32 last error (WSAGetLastError is
//     GetLastError on Windows), via the win32 layer's SetLastError/GetLastError.
//   - sockets are blocking until FIONBIO; a blocking recvfrom waits, a
//     non-blocking one fails with WSAEWOULDBLOCK; select() waits up to its
//     timeout and rewrites the fd_sets to the ready sockets.
//   - recvfrom: one datagram per call; a datagram larger than the buffer is
//     truncated, discarded and reported as WSAEMSGSIZE; MSG_PEEK leaves it
//     queued; recvfrom on an unbound socket fails with WSAEINVAL.
//   - sendto on an unbound socket binds it implicitly to an ephemeral port;
//     bind port 0 picks an ephemeral port (49152-65535, Windows Vista+ range);
//     a bound port in use fails with WSAEADDRINUSE unless SO_REUSEADDR is set.
//   - the receive queue holds at most SO_RCVBUF payload bytes (a datagram is
//     always accepted into an empty queue); arrivals beyond it are dropped,
//     as the Windows stack drops them.
//   - FIONREAD returns all queued payload bytes (Windows reports pending data,
//     not the first datagram's size).
//
// Platform limits (recorded in NOTES.md):
//   - the local address/port is the emulated binding; the relay's real UDP
//     port is not visible to the page. getsockname returns the emulated pair.
//   - destinations the relay refuses (not loopback/RFC 1918, port 0) fail
//     here with WSAENETUNREACH / WSAEADDRNOTAVAIL instead of disappearing.
//     R2-NET-LIVE: the relay decides live. Its verdicts ("SWG-VERDICT/1
//     allow|deny a.b.c.d" from 0.0.0.0:0) override the start-up list; a refused
//     address is asked about ("SWG-ASK/1 a.b.c.d port" to 0.0.0.0:0) so the relay
//     records it (approval bar) and answers once the player approves it. A
//     datagram already queued when a deny arrives is dropped by the relay.
//   - IP_TTL is recorded and returned, but the relay sends with its own TTL.
//   - ICMP port-unreachable reaches recvfrom as WSAECONNRESET only when the relay
//     reports it (control frame "SWG-ICMP/1 unreach a.b.c.d port" from 0.0.0.0:0,
//     NET-05 relay contract); today's relay does not, so it never arrives.
//   - while the WebSocket connects, sends are queued in JS (up to 4 MiB); when
//     it closes or fails the JS side reopens it with backoff and the socket
//     stays N_CONNECTING (NET-03); only a relay URL that cannot be created at
//     all fails the socket (sendto WSAENETDOWN, empty recvfrom WSAENETDOWN).
//   - no TCP transport (network lane, 2026-12-21): SOCK_STREAM sockets exist with
//     Windows' local semantics (bind, listen, options, WSAEventSelect,
//     WSAEnumNetworkEvents, I/O completion ports, AcceptEx pending), but no
//     segment ever leaves the page: WSAConnect fails as Windows does for its
//     arguments (non-NULL lpGQOS -> WSAEINVAL, which is what the native win32
//     TcpClient always passes), otherwise the attempt completes as "nothing
//     listens there" (WSAECONNREFUSED / FD_CONNECT error); no inbound connection
//     ever arrives. See NOTES.md (TCP).
//   - name resolution: dotted IPv4, "localhost" and the local host name are
//     answered here; any other name goes to the page's resolver hook
//     SWG_UDP_RESOLVE (NET-02: the gateway resolves it, see
//     library_swg_winsock.js) and gethostbyname blocks for its answer, as the
//     Windows resolver blocks; without the hook (or on the browser main thread)
//     it fails WSAHOST_NOT_FOUND. gethostname returns the machine name
//     (GetComputerName; "localhost" without the Win32 layer), NET-14.
//   - a blocking wait cannot run on the browser main thread (Atomics.wait is
//     refused there): there a blocking recvfrom reports WSAEWOULDBLOCK and
//     select() returns what is ready without waiting (NET-15).
//   - the relay WebSockets live on a dedicated network thread (NET-07/08) unless
//     the page keeps them on the browser main thread (SWG_UDP_WORKER = false).
//
// Threading: producer = the network thread (WebSocket onmessage calls
// swg_winsock_web_reserve/commit, lock-free, never blocks); consumers = any
// thread calling the Winsock API (one mutex). A socket's ring is only freed or
// resized after the producer is known to be out of it (busy counter, seq_cst).
// GCC __atomic builtins, no <atomic> (STLport 4.5.3 has none; see NOTES.md).
//
// ======================================================================

#include <winsock.h>
#include <winsock2.h>
#include <mswsock.h>

#include <emscripten/emscripten.h>
#include <emscripten/threading.h>

#include <ctype.h>
#include <limits.h>
#include <math.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>

extern "C"
{
	// library_swg_winsock.js
	void swg_winsock_js_open(int slot, int gen);                       // runs on the network thread (netCall)
	void swg_winsock_js_tick(void);                                    // the same thread (swg_winsock_tick)
	void swg_winsock_js_close(int slot, int gen);                      // runs on the network thread (netCall)
	int  swg_winsock_js_config(void *config);
	// <emscripten/proxying.h> C API (the header's C++ half needs libc++, not STLport)
	typedef struct em_proxying_queue em_proxying_queue;
	em_proxying_queue *emscripten_proxy_get_system_queue(void);
	bool emscripten_proxy_async(em_proxying_queue *q, pthread_t target_thread, void (*func)(void *), void *arg);                          // proxied sync: 2 = network Worker (NET-07/08)
	void swg_winsock_js_resolve(void *request);                        // proxied async (NET-02)
	int  swg_winsock_js_allow(unsigned *rules, int max);               // proxied sync (NET-01)

	// producer entry points (called by the JS library on the main thread)
	EMSCRIPTEN_KEEPALIVE unsigned char *swg_winsock_web_reserve(int slot, int gen, int len, unsigned ip, int port);
	EMSCRIPTEN_KEEPALIVE void swg_winsock_web_commit(int slot);
	EMSCRIPTEN_KEEPALIVE int swg_winsock_web_unreachable(int slot, int gen, unsigned ip, int port);   // NET-05
	EMSCRIPTEN_KEEPALIVE void swg_winsock_web_verdict(unsigned ip, int allow);                        // R2-NET-LIVE
	EMSCRIPTEN_KEEPALIVE int swg_winsock_debug_verdict(unsigned ip);
	// NET-06: hand the relay the finished Terminate datagram of one connection (len 0 withdraws it).
	EMSCRIPTEN_KEEPALIVE int swg_winsock_web_farewell(SOCKET s, unsigned ipNet, unsigned short portNet, void const *data, int len);
	EMSCRIPTEN_KEEPALIVE void swg_winsock_web_state(int slot, int gen, int state);
	EMSCRIPTEN_KEEPALIVE unsigned char *swg_winsock_web_outq();  // outgoing queue block (see OutQueue)
	EMSCRIPTEN_KEEPALIVE void *swg_winsock_web_config();         // NetConfig, read by the network Worker
	BOOL WINAPI GetComputerNameA(LPSTR buffer, LPDWORD size) __attribute__((weak));   // NET-14 (Win32Kernel)

	// diagnostics (tests)
	EMSCRIPTEN_KEEPALIVE int swg_winsock_debug_dropped(SOCKET s);
	EMSCRIPTEN_KEEPALIVE int swg_winsock_debug_net_state(SOCKET s);
	EMSCRIPTEN_KEEPALIVE int swg_winsock_debug_out_full();
}

namespace
{
	int const cs_maxSockets      = 1024;    // NET-16: WSAStartup reports this as iMaxSockets
	int const cs_handleBase      = 0x100;   // SOCKET = base + 4 * slot (never 0 or INVALID_SOCKET)
	int const cs_maxDatagram     = 65507;   // IPv4 UDP payload limit (relay: MAX_DATAGRAM)
	int const cs_defaultBuffer   = 65536;   // SO_RCVBUF / SO_SNDBUF before setsockopt
	int const cs_defaultTtl      = 128;     // Windows default IP TTL
	int const cs_ephemeralFirst  = 49152;
	int const cs_ephemeralLast   = 65535;
	unsigned const cs_wrap       = 0xffffffffu;

	enum NetState { N_CONNECTING = 0, N_OPEN = 1, N_CLOSED = 2 };

	struct RecordHeader
	{
		unsigned len;    // payload bytes, or cs_wrap
		unsigned ip;     // sin_addr.s_addr (network order)
		unsigned short port; // sin_port (network order)
		unsigned short pad;  // cs_recordUnreachable: an ICMP port-unreachable for ip:port (len 0), NET-05
	};
	unsigned short const cs_recordUnreachable = 1;
	int const cs_headerSize = static_cast<int>(sizeof(RecordHeader)); // 12

	struct Socket
	{
		int      inUse;        // atomic
		int      gen;          // atomic
		int      busy;         // atomic: producer inside the ring
		int      resizing;     // atomic: producer must drop
		int      net;          // atomic: NetState
		int      dropped;      // atomic: datagrams dropped (full queue / resize)

		// ring (producer writes head, consumer writes tail; byte counters)
		unsigned char *ring;
		unsigned  capacity;    // multiple of 4
		unsigned long long head;  // atomic
		unsigned long long tail;  // atomic
		unsigned  queuedBytes; // atomic: payload bytes queued
		unsigned  queuedCount; // atomic: datagrams queued
		int       rcvbuf;      // atomic copy for the producer

		// pending producer record (between reserve and commit, main thread only)
		unsigned long long pendingHead;
		unsigned  pendingLen;

		// consumer state (s_lock)
		int       nonBlocking;
		int       bound;
		unsigned  localIp;     // network order
		unsigned short localPort; // host order
		int       reuseAddr;
		int       broadcast;
		int       sndbuf;
		int       ttl;

		// network lane: socket kind and connection state (s_lock)
		int       stream;      // SOCK_STREAM: no ring, no WebSocket (no TCP transport)
		int       listening;
		int       connState;   // ConnState
		int       soError;     // SO_ERROR (read-and-clear)
		int       hasPeer;     // datagram socket with a default destination (WSAConnect)
		unsigned  peerIp;      // network order
		unsigned short peerPort; // network order
		WSAEVENT  event;       // WSAEventSelect association
		int       eventMask;
		int       events;      // recorded network events (FD_*), cleared by WSAEnumNetworkEvents
		int       eventErrors[FD_MAX_EVENTS];
	};

	// Stream connection attempt. A non-blocking attempt completes at the next observation point
	// (WSAEventSelect, WSAEnumNetworkEvents, select, SO_ERROR), i.e. after WSAConnect returned, as on Windows.
	enum ConnState { C_NONE = 0, C_PENDING = 1, C_FAILED = 2 };

	Socket          s_sockets[cs_maxSockets];
	int             s_startupCount;    // s_lock
	int             s_nextEphemeral = cs_ephemeralFirst; // s_lock
	int             s_wake;            // atomic futex word: bumped on every arrival / state change
	pthread_mutex_t s_lock = PTHREAD_MUTEX_INITIALIZER;

	template <typename T> inline T aload(T const *p) { return __atomic_load_n(p, __ATOMIC_SEQ_CST); }
	template <typename T> inline void astore(T *p, T v) { __atomic_store_n(p, v, __ATOMIC_SEQ_CST); }

	struct Lock
	{
		Lock() { pthread_mutex_lock(&s_lock); }
		~Lock() { pthread_mutex_unlock(&s_lock); }
	};

	// Outgoing datagrams. sendto (any thread, s_lock held: one producer at a time) appends a record to one
	// shared ring; the WebSocket side on the browser main thread is the only consumer. It sleeps in
	// Atomics.waitAsync on `wake` and copies each frame out of shared memory. No proxied call and no
	// allocation happens per datagram, so the browser main thread never enters malloc/free (whose mutex it
	// could only busy-wait on, emscripten_futex_wait) and never runs the proxy queue for network sends.
	// Block layout, shared with library_swg_winsock.js (byte offsets, little-endian u32/i32):
	//   0 head (producer, release)  4 tail (consumer, release)  8 wake (futex word)  12 capacity
	//   16.. ring. Record at head % capacity, 16-byte aligned:
	//   [0] frame bytes (6 + payload), or cs_wrap: skip to the ring start  [4] slot  [8] gen  [12] 0
	//   [16..] frame: IPv4 (4 bytes) + port (uint16 big-endian) + payload, as the relay expects.
	struct OutQueue
	{
		unsigned head;
		unsigned tail;
		int      wake;
		unsigned capacity;
	};
	// A full ring is a full socket send buffer: a blocking sendto waits for room, a non-blocking one fails with
	// WSAEWOULDBLOCK (Windows UDP behaviour; UdpLibrary's non-blocking socket then loses that datagram).
	unsigned const cs_outCapacity = 4u << 20; // power of two; as much as the WebSocket side buffers (maxBuffered)
	unsigned char *s_outBlock;                // s_lock; allocated once, never freed (the consumer may hold it)
	int            s_outFull;                 // atomic: sendto calls that found the ring full (diagnostics)

	inline OutQueue &outQueue() { return *reinterpret_cast<OutQueue *>(s_outBlock); }
	inline unsigned char *outRing() { return s_outBlock + sizeof(OutQueue); }

	// s_lock held
	bool ensureOutQueue()
	{
		if (s_outBlock)
			return true;
		unsigned char *const b = static_cast<unsigned char *>(malloc(sizeof(OutQueue) + cs_outCapacity));
		if (!b)
			return false;
		memset(b, 0, sizeof(OutQueue));
		reinterpret_cast<OutQueue *>(b)->capacity = cs_outCapacity;
		__atomic_store_n(&s_outBlock, b, __ATOMIC_RELEASE);
		return true;
	}

	// s_lock held. Appends one frame; false when the ring has no room.
	bool pushOut(int slot, int gen, unsigned ipNet, unsigned short portNet, char const *buf, int len)
	{
		OutQueue &q = outQueue();
		unsigned const frame = 6u + static_cast<unsigned>(len);
		unsigned const size = (16u + frame + 15u) & ~15u;
		unsigned head = q.head;
		unsigned const tail = __atomic_load_n(&q.tail, __ATOMIC_ACQUIRE);
		unsigned const pos = head & (cs_outCapacity - 1);
		unsigned const toEnd = cs_outCapacity - pos;
		unsigned need = size;
		if (toEnd < size)
			need += toEnd;
		if ((head - tail) + need > cs_outCapacity)
			return false;
		unsigned char *ring = outRing();
		if (toEnd < size)
		{
			unsigned const w = cs_wrap;
			memcpy(ring + pos, &w, 4);
			head += toEnd;
		}
		unsigned char *r = ring + (head & (cs_outCapacity - 1));
		int const meta[4] = { static_cast<int>(frame), slot, gen, 0 };
		memcpy(r, meta, 16);
		memcpy(r + 16, &ipNet, 4);
		memcpy(r + 20, &portNet, 2);
		if (len)
			memcpy(r + 22, buf, static_cast<size_t>(len));
		__atomic_store_n(&q.head, head + size, __ATOMIC_RELEASE);
		__atomic_fetch_add(&q.wake, 1, __ATOMIC_SEQ_CST);
		emscripten_futex_wake(&q.wake, INT_MAX);
		return true;
	}

	void wakeAll()
	{
		__atomic_fetch_add(&s_wake, 1, __ATOMIC_SEQ_CST);
		emscripten_futex_wake(&s_wake, INT_MAX);
	}

	int fail(int error)
	{
		SetLastError(static_cast<DWORD>(error));
		return SOCKET_ERROR;
	}

	bool started()
	{
		return s_startupCount > 0;
	}

	Socket *lookup(SOCKET s, int &slotOut)
	{
		if (s < static_cast<SOCKET>(cs_handleBase) || ((s - cs_handleBase) & 3) != 0)
			return 0;
		SOCKET const slot = (s - cs_handleBase) >> 2;
		if (slot >= static_cast<SOCKET>(cs_maxSockets))
			return 0;
		Socket &k = s_sockets[slot];
		if (!aload(&k.inUse))
			return 0;
		slotOut = static_cast<int>(slot);
		return &k;
	}

	SOCKET handleOf(int slot)
	{
		return static_cast<SOCKET>(cs_handleBase + 4 * slot);
	}

	unsigned capacityFor(int rcvbuf)
	{
		unsigned long long const b = rcvbuf > 0 ? static_cast<unsigned long long>(rcvbuf) : 0ull;
		unsigned long long c = b + b / 4 + cs_maxDatagram + 4 * cs_headerSize;
		c = (c + 3) & ~3ull;
		if (c > 0x40000000ull)
			c = 0x40000000ull;
		return static_cast<unsigned>(c);
	}

	unsigned recordSize(unsigned len)
	{
		return (static_cast<unsigned>(cs_headerSize) + len + 3u) & ~3u;
	}

	void waitProducerOut(Socket &k)
	{
		// The producer never blocks inside a ring; on the producer thread busy is already 0.
		while (aload(&k.busy) != 0)
			;
	}

	// Consumer: the next record (skipping a wrap). Returns false if empty.
	bool peekRecord(Socket &k, unsigned long long &tail, RecordHeader &h, unsigned char *&payload)
	{
		tail = __atomic_load_n(&k.tail, __ATOMIC_RELAXED);
		unsigned long long const head = __atomic_load_n(&k.head, __ATOMIC_ACQUIRE);
		for (;;)
		{
			if (tail == head)
				return false;
			unsigned const pos = static_cast<unsigned>(tail % k.capacity);
			unsigned const toEnd = k.capacity - pos;
			if (toEnd < static_cast<unsigned>(cs_headerSize))
			{
				tail += toEnd;
				continue;
			}
			memcpy(&h, k.ring + pos, sizeof(h));
			if (h.len == cs_wrap)
			{
				tail += toEnd;
				continue;
			}
			payload = k.ring + pos + cs_headerSize;
			return true;
		}
	}

	void popRecord(Socket &k, unsigned long long tail, RecordHeader const &h)
	{
		__atomic_fetch_sub(&k.queuedBytes, h.len, __ATOMIC_SEQ_CST);
		__atomic_fetch_sub(&k.queuedCount, 1u, __ATOMIC_SEQ_CST);
		__atomic_store_n(&k.tail, tail + recordSize(h.len), __ATOMIC_RELEASE);
	}

	void freeRing(Socket &k)
	{
		free(k.ring);
		k.ring = 0;
		k.capacity = 0;
		k.head = k.tail = 0;
		k.queuedBytes = k.queuedCount = 0;
	}

	// Consumer, s_lock held: replace the ring with one sized for rcvbuf, keeping queued datagrams.
	bool resizeRing(Socket &k, int rcvbuf)
	{
		unsigned const capacity = capacityFor(rcvbuf);
		unsigned char *ring = static_cast<unsigned char *>(malloc(capacity));
		if (!ring)
			return false;
		astore(&k.resizing, 1);
		waitProducerOut(k);
		unsigned long long out = 0;
		if (k.ring)
		{
			unsigned long long tail;
			RecordHeader h;
			unsigned char *payload;
			while (peekRecord(k, tail, h, payload))
			{
				unsigned const size = recordSize(h.len);
				if (out + size > capacity)
				{
					__atomic_fetch_add(&k.dropped, 1, __ATOMIC_SEQ_CST);
					popRecord(k, tail, h);
					continue;
				}
				memcpy(ring + out, &h, sizeof(h));
				memcpy(ring + out + cs_headerSize, payload, h.len);
				out += size;
				__atomic_store_n(&k.tail, tail + size, __ATOMIC_RELAXED);
			}
		}
		unsigned const bytes = aload(&k.queuedBytes);
		unsigned const count = aload(&k.queuedCount);
		free(k.ring);
		k.ring = ring;
		k.capacity = capacity;
		k.tail = 0;
		k.head = out;
		k.queuedBytes = bytes;
		k.queuedCount = count;
		astore(&k.rcvbuf, rcvbuf);
		astore(&k.resizing, 0);
		return true;
	}

	bool portInUse(unsigned short port, Socket const *except)
	{
		for (int i = 0; i < cs_maxSockets; ++i)
		{
			Socket const &o = s_sockets[i];
			// TCP and UDP have separate port spaces.
			if (&o != except && aload(&o.inUse) && o.bound && o.localPort == port && (!except || o.stream == except->stream))
				return true;
		}
		return false;
	}

	// s_lock held
	int bindLocked(Socket &k, unsigned ip, unsigned short port)
	{
		if (port == 0)
		{
			int const range = cs_ephemeralLast - cs_ephemeralFirst + 1;
			int i = 0;
			for (; i < range; ++i)
			{
				int const p = s_nextEphemeral;
				s_nextEphemeral = (p == cs_ephemeralLast) ? cs_ephemeralFirst : p + 1;
				if (!portInUse(static_cast<unsigned short>(p), &k))
				{
					port = static_cast<unsigned short>(p);
					break;
				}
			}
			if (i == range)
				return WSAENOBUFS;
		}
		else if (!k.reuseAddr && portInUse(port, &k))
			return WSAEADDRINUSE;
		k.bound = 1;
		k.localIp = ip;
		k.localPort = port;
		return 0;
	}

	void netCall(int slot, int gen, bool open);   // NET-07/08: below

	void closeLocked(int slot)
	{
		Socket &k = s_sockets[slot];
		int const gen = aload(&k.gen);
		astore(&k.inUse, 0);
		__atomic_fetch_add(&k.gen, 1, __ATOMIC_SEQ_CST);
		waitProducerOut(k);
		freeRing(k);
		k.bound = 0;
		k.event = 0;     // closesocket cancels the WSAEventSelect association (the event object stays open)
		k.eventMask = 0;
		k.events = 0;
		if (!k.stream)
			netCall(slot, gen, false);
		wakeAll();
	}

	// s_lock held. Records network events and signals the selected event object (WSAEventSelect).
	void recordEvents(Socket &k, int fd, int bit, int error)
	{
		k.events |= fd;
		k.eventErrors[bit] = error;
		if (k.event && (k.eventMask & fd))
			SetEvent(k.event);
	}

	// s_lock held. A pending stream connection attempt completes: no TCP leaves the page, so the
	// peer is reached by nothing, which Windows reports as a refused connection.
	void settleConnect(Socket &k)
	{
		if (!k.stream || k.connState != C_PENDING)
			return;
		k.connState = C_FAILED;
		k.soError = WSAECONNREFUSED;
		recordEvents(k, FD_CONNECT, FD_CONNECT_BIT, WSAECONNREFUSED);
	}

	// I/O completion ports. A port is a kernel event handle (so CloseHandle works on it) remembered here.
	// Nothing can ever complete: no stream socket carries data and PostQueuedCompletionStatus is not used.
	int const cs_maxPorts = 256;
	HANDLE    s_ports[cs_maxPorts];  // s_lock; ring, oldest entry reused when full
	int       s_nextPort;            // s_lock

	bool isPort(HANDLE h)
	{
		if (!h || h == INVALID_HANDLE_VALUE)
			return false;
		for (int i = 0; i < cs_maxPorts; ++i)
			if (s_ports[i] == h)
				return true;
		return false;
	}

	// NET-01 (shim half): besides loopback/RFC 1918, the destinations the page's relay was configured to allow
	// (SWG_UDP_ALLOW: the deployment's own login/game servers, exact addresses or CIDR blocks; never "any"). Read
	// once from the page at the first WSAStartup; the relay enforces the same list (relay contract, COLLABORATION.md).
	int const cs_maxAllowRules = 32;
	unsigned s_allowRules[cs_maxAllowRules * 2];   // host-order network, mask pairs
	int      s_allowCount;
	bool     s_allowLoaded;

	// R2-NET-LIVE: the relay's verdicts for single addresses (network byte order), newest wins. Written by the
	// network thread (swg_winsock_web_verdict), read by sendto; one 64-bit word per entry: ip << 8 | 1 allow, 2 deny.
	int const cs_maxVerdicts = 64;
	unsigned long long s_verdicts[cs_maxVerdicts];
	unsigned s_verdictNext;

	int verdictFor(unsigned ipNet)
	{
		for (int i = 0; i < cs_maxVerdicts; ++i)
		{
			unsigned long long const v = __atomic_load_n(&s_verdicts[i], __ATOMIC_ACQUIRE);
			if (v && static_cast<unsigned>(v >> 8) == ipNet)
				return static_cast<int>(v & 0xff);
		}
		return 0;
	}

	// s_lock held. When the relay should be asked again about a refused address: at most once a second each.
	int const cs_maxAsks = 16;
	struct Ask { unsigned ip; double at; };
	Ask s_asks[cs_maxAsks];
	int s_askNext;

	bool askDue(unsigned ipNet)
	{
		double const now = emscripten_get_now();
		for (int i = 0; i < cs_maxAsks; ++i)
			if (s_asks[i].ip == ipNet)
			{
				if (now - s_asks[i].at < 1000.0)
					return false;
				s_asks[i].at = now;
				return true;
			}
		s_asks[s_askNext].ip = ipNet;
		s_asks[s_askNext].at = now;
		s_askNext = (s_askNext + 1) % cs_maxAsks;
		return true;
	}

	bool relayAllowed(unsigned ipNet)
	{
		int const verdict = verdictFor(ipNet);
		if (verdict)
			return verdict == 1;
		unsigned char const *b = reinterpret_cast<unsigned char const *>(&ipNet);
		if (b[0] == 127 || b[0] == 10 || (b[0] == 172 && b[1] >= 16 && b[1] <= 31) || (b[0] == 192 && b[1] == 168))
			return true;
		unsigned const host = ntohl(ipNet);
		int const n = aload(&s_allowCount);
		for (int i = 0; i < n; ++i)
			if ((host & s_allowRules[2 * i + 1]) == s_allowRules[2 * i])
				return true;
		return false;
	}

	// NET-07/08: the thread that owns the relay WebSockets. By default a dedicated network thread (its own Web
	// Worker, started at the first WSAStartup and parked in its event loop): received datagrams are written into
	// the rings and sends drained there, so neither waits for the browser main thread (render/proxy work) nor for
	// its timers, which background tabs throttle to 1 s. The page can keep the old placement on the browser main
	// thread with SWG_UDP_WORKER = false (a SWG_UDP_WEBSOCKET factory defined only on the page implies it).
	struct NetConfig
	{
		int  mode;          // 1 browser main thread, 2 network Worker
		int  resume;        // SWG_UDP_RESUME
		char url[2048];     // SWG_UDP_RELAY_URL (empty: derived from the page location)
	};
	NetConfig  s_netConfig;
	pthread_t  s_netThread;
	int        s_netMode;      // atomic: 0 until the first WSAStartup decided it

	void *netThreadMain(void *)
	{
		emscripten_exit_with_live_runtime();   // stays in its event loop: WebSocket events and proxied open/close
		return 0;
	}

	struct NetCall
	{
		int slot;
		int gen;
		int open;
	};

	void netCallRun(void *p)
	{
		NetCall *const c = static_cast<NetCall *>(p);
		if (c->open)
			swg_winsock_js_open(c->slot, c->gen);
		else
			swg_winsock_js_close(c->slot, c->gen);
		free(c);
	}

	// open/close on the network thread, in call order (one proxying queue per target thread)
	void netCall(int slot, int gen, bool open)
	{
		pthread_t const target = aload(&s_netMode) == 2 ? s_netThread : emscripten_main_runtime_thread_id();
		NetCall *const c = static_cast<NetCall *>(malloc(sizeof(NetCall)));
		if (!c)
			return;
		c->slot = slot;
		c->gen = gen;
		c->open = open ? 1 : 0;
		if (pthread_equal(pthread_self(), target))
			netCallRun(c);
		else if (!emscripten_proxy_async(emscripten_proxy_get_system_queue(), target, netCallRun, c))
			free(c);
	}

	int s_tickQueued;   // atomic: 1 = a tick is on its way; a busy network thread never collects more than one

	void netTickRun(void *)
	{
		astore(&s_tickQueued, 0);
		swg_winsock_js_tick();
	}

	// Time left for a wait; -1 = infinite.
	double remainingMs(double deadline)
	{
		if (deadline < 0)
			return -1;
		double const left = deadline - emscripten_get_now();
		return left > 0 ? left : 0;
	}

	// Wait for any arrival/state change after observing `seen`, s_lock released meanwhile.
	void waitChange(int seen, double deadline)
	{
		double const left = remainingMs(deadline);
		pthread_mutex_unlock(&s_lock);
		emscripten_futex_wait(&s_wake, static_cast<uint32_t>(seen), left < 0 ? INFINITY : left);
		pthread_mutex_lock(&s_lock);
	}

	bool canWait()
	{
		return !emscripten_is_main_browser_thread();
	}

	// BSD inet_addr parse (Windows inet_addr: a.b.c.d, a.b.c, a.b, a; decimal, 0octal, 0xhex;
	// ends at NUL or white space).
	bool parseIpv4(const char *cp, unsigned &out)
	{
		if (!cp || !*cp)
			return false;
		unsigned long parts[4];
		int n = 0;
		const char *c = cp;
		for (;;)
		{
			if (!isdigit(static_cast<unsigned char>(*c)))
				return false;
			unsigned long long v = 0;
			int base = 10;
			if (*c == '0')
			{
				++c;
				base = 8;
				if (*c == 'x' || *c == 'X')
				{
					++c;
					base = 16;
				}
			}
			for (;;)
			{
				int d;
				unsigned char const ch = static_cast<unsigned char>(*c);
				if (isdigit(ch))
					d = ch - '0';
				else if (base == 16 && isxdigit(ch))
					d = (ch | 0x20) - 'a' + 10;
				else
					break;
				if (d >= base)
					return false;
				v = v * base + d;
				if (v > 0xffffffffull)
					return false;
				++c;
			}
			if (n == 4)
				return false;
			parts[n++] = static_cast<unsigned long>(v);
			if (*c == '.')
			{
				++c;
				continue;
			}
			if (*c && !isspace(static_cast<unsigned char>(*c)))
				return false;
			break;
		}
		unsigned long v = 0;
		switch (n)
		{
		case 1: v = parts[0]; break;
		case 2: if (parts[0] > 0xff || parts[1] > 0xffffff) return false; v = (parts[0] << 24) | parts[1]; break;
		case 3: if (parts[0] > 0xff || parts[1] > 0xff || parts[2] > 0xffff) return false; v = (parts[0] << 24) | (parts[1] << 16) | parts[2]; break;
		case 4: if (parts[0] > 0xff || parts[1] > 0xff || parts[2] > 0xff || parts[3] > 0xff) return false; v = (parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]; break;
		default: return false;
		}
		out = htonl(static_cast<uint32_t>(v));
		return true;
	}

	char const cs_localHostName[] = "localhost";

	struct HostEntry
	{
		struct hostent h;
		char           name[256];
		char          *aliases[1];
		char          *addrList[2];
		unsigned       addr;
	};
	__thread HostEntry t_hostEntry;
	__thread char      t_ntoa[16];
}

// ======================================================================
// Producer (the network thread: the network Worker or the browser main thread, from library_swg_winsock.js)

// HIDDEN-05 (swg_frame_tick, game thread, hidden page): lets the network thread do what is due by now. A message, no timer.
extern "C" EMSCRIPTEN_KEEPALIVE void swg_winsock_tick(void)
{
	int const mode = aload(&s_netMode);
	if (mode == 0 || __atomic_exchange_n(&s_tickQueued, 1, __ATOMIC_SEQ_CST))
		return;
	pthread_t const target = mode == 2 ? s_netThread : emscripten_main_runtime_thread_id();
	if (!emscripten_proxy_async(emscripten_proxy_get_system_queue(), target, netTickRun, 0))
		astore(&s_tickQueued, 0);
}

void *swg_winsock_web_config()
{
	return &s_netConfig;
}

unsigned char *swg_winsock_web_outq()
{
	return __atomic_load_n(&s_outBlock, __ATOMIC_ACQUIRE);
}

unsigned char *swg_winsock_web_reserve(int slot, int gen, int len, unsigned ip, int port)
{
	if (slot < 0 || slot >= cs_maxSockets || len < 0 || len > cs_maxDatagram)
		return 0;
	Socket &k = s_sockets[slot];
	if (!aload(&k.inUse) || aload(&k.gen) != gen)
		return 0;
	__atomic_fetch_add(&k.busy, 1, __ATOMIC_SEQ_CST);
	if (!aload(&k.inUse) || aload(&k.gen) != gen || aload(&k.resizing) || !k.ring)
	{
		if (aload(&k.inUse) && aload(&k.gen) == gen)
			__atomic_fetch_add(&k.dropped, 1, __ATOMIC_SEQ_CST);
		__atomic_fetch_sub(&k.busy, 1, __ATOMIC_SEQ_CST);
		return 0;
	}
	unsigned const ulen = static_cast<unsigned>(len);
	unsigned const queuedBytes = aload(&k.queuedBytes);
	unsigned const queuedCount = aload(&k.queuedCount);
	int const rcvbuf = aload(&k.rcvbuf);
	bool accept = queuedCount == 0 || static_cast<unsigned long long>(queuedBytes) + ulen <= static_cast<unsigned long long>(rcvbuf > 0 ? rcvbuf : 0);
	unsigned long long head = __atomic_load_n(&k.head, __ATOMIC_RELAXED);
	unsigned long long const tail = __atomic_load_n(&k.tail, __ATOMIC_ACQUIRE);
	unsigned const size = recordSize(ulen);
	if (accept)
	{
		unsigned const pos = static_cast<unsigned>(head % k.capacity);
		unsigned const toEnd = k.capacity - pos;
		unsigned long long need = size;
		bool wrap = false;
		if (toEnd < size)
		{
			need += toEnd;
			wrap = true;
		}
		if ((head - tail) + need > k.capacity)
			accept = false;
		else if (wrap)
		{
			if (toEnd >= static_cast<unsigned>(cs_headerSize))
			{
				RecordHeader w = { cs_wrap, 0, 0, 0 };
				memcpy(k.ring + pos, &w, sizeof(w));
			}
			head += toEnd;
		}
	}
	if (!accept)
	{
		__atomic_fetch_add(&k.dropped, 1, __ATOMIC_SEQ_CST);
		__atomic_fetch_sub(&k.busy, 1, __ATOMIC_SEQ_CST);
		return 0;
	}
	unsigned const pos = static_cast<unsigned>(head % k.capacity);
	RecordHeader h;
	h.len = ulen;
	h.ip = ip;
	h.port = htons(static_cast<uint16_t>(port));
	h.pad = 0;
	memcpy(k.ring + pos, &h, sizeof(h));
	k.pendingHead = head + size;
	k.pendingLen = ulen;
	return k.ring + pos + cs_headerSize; // busy stays held until commit
}

// NET-05: the relay reports that a datagram sent to ip:port drew an ICMP port unreachable. Windows puts such errors
// in line with the datagrams: the next recvfrom fails WSAECONNRESET with from = that address, which UdpManager turns
// into UdpConnection::PortUnreachable. Queued as a zero-length record in arrival order. Returns 1 if queued.
int swg_winsock_web_unreachable(int slot, int gen, unsigned ip, int port)
{
	unsigned char *const p = swg_winsock_web_reserve(slot, gen, 0, ip, port);
	if (!p)
		return 0;
	RecordHeader h;
	memcpy(&h, p - cs_headerSize, sizeof(h));
	h.pad = cs_recordUnreachable;
	memcpy(p - cs_headerSize, &h, sizeof(h));
	swg_winsock_web_commit(slot);
	return 1;
}

// R2-NET-LIVE: the relay's verdict on one address (network byte order). Replaces an older verdict for it.
void swg_winsock_web_verdict(unsigned ip, int allow)
{
	if (!ip)
		return;
	unsigned long long const v = (static_cast<unsigned long long>(ip) << 8) | (allow ? 1u : 2u);
	for (int i = 0; i < cs_maxVerdicts; ++i)
	{
		unsigned long long const old = __atomic_load_n(&s_verdicts[i], __ATOMIC_ACQUIRE);
		if (old && static_cast<unsigned>(old >> 8) == ip)
		{
			__atomic_store_n(&s_verdicts[i], v, __ATOMIC_RELEASE);
			return;
		}
	}
	unsigned const at = __atomic_fetch_add(&s_verdictNext, 1u, __ATOMIC_SEQ_CST) % cs_maxVerdicts;
	__atomic_store_n(&s_verdicts[at], v, __ATOMIC_RELEASE);
}

int swg_winsock_debug_verdict(unsigned ip)
{
	return verdictFor(ip);
}

void swg_winsock_web_commit(int slot)
{
	if (slot < 0 || slot >= cs_maxSockets)
		return;
	Socket &k = s_sockets[slot];
	__atomic_fetch_add(&k.queuedBytes, k.pendingLen, __ATOMIC_SEQ_CST);
	__atomic_fetch_add(&k.queuedCount, 1u, __ATOMIC_SEQ_CST);
	__atomic_store_n(&k.head, k.pendingHead, __ATOMIC_RELEASE);
	__atomic_fetch_sub(&k.busy, 1, __ATOMIC_SEQ_CST);
	wakeAll();
}

void swg_winsock_web_state(int slot, int gen, int state)
{
	if (slot < 0 || slot >= cs_maxSockets)
		return;
	Socket &k = s_sockets[slot];
	if (aload(&k.gen) != gen)
		return;
	astore(&k.net, state);
	wakeAll();
}

int swg_winsock_debug_out_full()
{
	return aload(&s_outFull);
}

// NET-06: "SWG-TERM/1" + IPv4 (4) + port (2) + datagram, to 0.0.0.0:0 on the socket's own relay
// session, in order with its datagrams. The relay sends it from the same UDP port when the WebSocket
// ends while it is still held (tab closed, reloaded or crashed); the client's own Terminate, or an
// empty one, withdraws it. Returns 0 when queued, -1 otherwise (the game carries on either way).
int swg_winsock_web_farewell(SOCKET s, unsigned ipNet, unsigned short portNet, void const *data, int len)
{
	if (len < 0 || len > 512 || (len && !data) || !ipNet || !portNet)
		return -1;
	Lock lock;
	if (!started())
		return -1;
	int slot;
	Socket *k = lookup(s, slot);
	if (!k || k->stream || !k->bound || aload(&k->net) == N_CLOSED || !ensureOutQueue())
		return -1;
	char frame[10 + 6 + 512];
	memcpy(frame, "SWG-TERM/1", 10);
	memcpy(frame + 10, &ipNet, 4);
	memcpy(frame + 14, &portNet, 2);
	if (len)
		memcpy(frame + 16, data, static_cast<size_t>(len));
	return pushOut(slot, aload(&k->gen), 0, 0, frame, 16 + len) ? 0 : -1;
}

int swg_winsock_debug_dropped(SOCKET s)
{
	Lock lock;
	int slot;
	Socket *k = lookup(s, slot);
	return k ? aload(&k->dropped) : -1;
}

int swg_winsock_debug_net_state(SOCKET s)
{
	Lock lock;
	int slot;
	Socket *k = lookup(s, slot);
	return k ? aload(&k->net) : -1;
}

// ======================================================================
// Winsock API

int PASCAL WSAStartup(WORD wVersionRequired, LPWSADATA lpWSAData)
{
	if (!lpWSAData)
		return WSAEFAULT;
	BYTE const major = LOBYTE(wVersionRequired);
	BYTE const minor = HIBYTE(wVersionRequired);
	memset(lpWSAData, 0, sizeof(*lpWSAData));
	lpWSAData->wHighVersion = MAKEWORD(2, 2);
	if (major == 0)
	{
		lpWSAData->wVersion = MAKEWORD(2, 2);
		return WSAVERNOTSUPPORTED;
	}
	lpWSAData->wVersion = (major > 2 || (major == 2 && minor > 2)) ? MAKEWORD(2, 2) : wVersionRequired;
	strcpy(lpWSAData->szDescription, "WinSock 2.0");
	strcpy(lpWSAData->szSystemStatus, "Running");
	if (major < 2)
	{
		lpWSAData->iMaxSockets = static_cast<unsigned short>(cs_maxSockets);   // NET-16: the real table size
		lpWSAData->iMaxUdpDg = 65467;
	}
	if (!__atomic_exchange_n(&s_allowLoaded, true, __ATOMIC_SEQ_CST))
	{
		unsigned rules[cs_maxAllowRules * 2];
		int const n = swg_winsock_js_allow(rules, cs_maxAllowRules);
		int const count = n < 0 ? 0 : (n > cs_maxAllowRules ? cs_maxAllowRules : n);
		memcpy(s_allowRules, rules, sizeof(unsigned) * 2 * static_cast<size_t>(count));
		astore(&s_allowCount, count);
		// NET-07/08: where the relay WebSockets live (decided once, before any socket exists)
		int mode = swg_winsock_js_config(&s_netConfig);
		if (mode == 2 && pthread_create(&s_netThread, 0, netThreadMain, 0) != 0)
			mode = 1;
		s_netConfig.mode = mode == 2 ? 2 : 1;
		astore(&s_netMode, s_netConfig.mode);
	}
	Lock lock;
	++s_startupCount;
	return 0;
}

int PASCAL WSACleanup(void)
{
	Lock lock;
	if (!started())
		return fail(WSANOTINITIALISED);
	if (--s_startupCount == 0)
	{
		for (int i = 0; i < cs_maxSockets; ++i)
			if (aload(&s_sockets[i].inUse))
				closeLocked(i);
	}
	return 0;
}

void PASCAL WSASetLastError(int iError)
{
	SetLastError(static_cast<DWORD>(iError));
}

int PASCAL WSAGetLastError(void)
{
	return static_cast<int>(GetLastError());
}

int PASCAL __WSAFDIsSet(SOCKET s, fd_set *set)
{
	if (!set)
		return 0;
	for (u_int i = 0; i < set->fd_count && i < FD_SETSIZE; ++i)
		if (set->fd_array[i] == s)
			return 1;
	return 0;
}

SOCKET PASCAL swg_ws_socket(int af, int type, int protocol)
{
	Lock lock;
	if (!started())
	{
		fail(WSANOTINITIALISED);
		return INVALID_SOCKET;
	}
	if (af != AF_INET)
	{
		fail(WSAEAFNOSUPPORT);
		return INVALID_SOCKET;
	}
	if (type != SOCK_DGRAM && type != SOCK_STREAM)
	{
		fail(WSAESOCKTNOSUPPORT);
		return INVALID_SOCKET;
	}
	bool const stream = type == SOCK_STREAM;
	if (protocol != 0 && protocol != (stream ? IPPROTO_TCP : IPPROTO_UDP))
	{
		// the other transport's protocol: wrong type for this socket; anything else: no such protocol
		fail(protocol == IPPROTO_TCP || protocol == IPPROTO_UDP ? WSAEPROTOTYPE : WSAEPROTONOSUPPORT);
		return INVALID_SOCKET;
	}
	int slot = 0;
	for (; slot < cs_maxSockets; ++slot)
		if (!aload(&s_sockets[slot].inUse))
			break;
	if (slot == cs_maxSockets)
	{
		fail(WSAEMFILE);
		return INVALID_SOCKET;
	}
	if (!stream && !ensureOutQueue())
	{
		fail(WSAENOBUFS);
		return INVALID_SOCKET;
	}
	Socket &k = s_sockets[slot];
	k.stream = stream ? 1 : 0;
	k.listening = 0;
	k.connState = C_NONE;
	k.soError = 0;
	k.hasPeer = 0;
	k.peerIp = 0;
	k.peerPort = 0;
	k.event = 0;
	k.eventMask = 0;
	k.events = 0;
	memset(k.eventErrors, 0, sizeof(k.eventErrors));
	k.nonBlocking = 0;
	k.bound = 0;
	k.localIp = 0;
	k.localPort = 0;
	k.reuseAddr = 0;
	k.broadcast = 0;
	k.sndbuf = cs_defaultBuffer;
	k.ttl = cs_defaultTtl;
	k.dropped = 0;
	k.busy = 0;
	k.resizing = 0;
	k.ring = 0;
	k.capacity = 0;
	k.head = k.tail = 0;
	k.queuedBytes = k.queuedCount = 0;
	if (stream)
	{
		// No transport behind a stream socket: no ring, no WebSocket.
		astore(&k.rcvbuf, cs_defaultBuffer);
		astore(&k.net, static_cast<int>(N_OPEN));
		astore(&k.inUse, 1);
		return handleOf(slot);
	}
	if (!resizeRing(k, cs_defaultBuffer))
	{
		fail(WSAENOBUFS);
		return INVALID_SOCKET;
	}
	astore(&k.net, static_cast<int>(N_CONNECTING));
	int const gen = aload(&k.gen);
	astore(&k.inUse, 1);
	netCall(slot, gen, true); // the outgoing queue exists before the page side opens the socket
	return handleOf(slot);
}

int PASCAL swg_ws_closesocket(SOCKET s)
{
	Lock lock;
	if (!started())
		return fail(WSANOTINITIALISED);
	int slot;
	if (!lookup(s, slot))
		return fail(WSAENOTSOCK);
	closeLocked(slot);
	return 0;
}

int PASCAL swg_ws_bind(SOCKET s, const struct sockaddr *addr, int namelen)
{
	Lock lock;
	if (!started())
		return fail(WSANOTINITIALISED);
	int slot;
	Socket *k = lookup(s, slot);
	if (!k)
		return fail(WSAENOTSOCK);
	if (!addr || namelen < static_cast<int>(sizeof(struct sockaddr_in)))
		return fail(WSAEFAULT);
	struct sockaddr_in a;
	memcpy(&a, addr, sizeof(a));
	if (a.sin_family != AF_INET)
		return fail(WSAEFAULT); // Windows bind: family not the socket's (every socket here is AF_INET)
	if (k->bound)
		return fail(WSAEINVAL);
	unsigned const ip = a.sin_addr.s_addr;
	unsigned char const *b = reinterpret_cast<unsigned char const *>(&ip);
	if (ip != htonl(INADDR_ANY) && b[0] != 127)
		return fail(WSAEADDRNOTAVAIL); // the relay socket's only local interfaces: any / loopback
	int const err = bindLocked(*k, ip, ntohs(a.sin_port));
	return err ? fail(err) : 0;
}

int PASCAL swg_ws_ioctlsocket(SOCKET s, swg_ws_long cmd, u_long *argp)
{
	Lock lock;
	if (!started())
		return fail(WSANOTINITIALISED);
	int slot;
	Socket *k = lookup(s, slot);
	if (!k)
		return fail(WSAENOTSOCK);
	if (!argp)
		return fail(WSAEFAULT);
	if (cmd == static_cast<swg_ws_long>(FIONBIO))
	{
		k->nonBlocking = *argp != 0;
		return 0;
	}
	if (cmd == static_cast<swg_ws_long>(FIONREAD))
	{
		*argp = aload(&k->queuedBytes);
		return 0;
	}
	return fail(WSAEINVAL);
}

int PASCAL swg_ws_setsockopt(SOCKET s, int level, int optname, const char *optval, int optlen)
{
	Lock lock;
	if (!started())
		return fail(WSANOTINITIALISED);
	int slot;
	Socket *k = lookup(s, slot);
	if (!k)
		return fail(WSAENOTSOCK);
	if (!optval || optlen < 1)
		return fail(WSAEFAULT);
	// BOOL options: Winsock accepts a one-byte value (e.g. sharedNetwork UdpSock::enableBroadcast passes a char).
	int const boolValue = optlen >= static_cast<int>(sizeof(int)) ? *reinterpret_cast<const int *>(optval) : *optval;
	if (level == SOL_SOCKET)
	{
		switch (optname)
		{
		case SO_REUSEADDR: k->reuseAddr = boolValue != 0; return 0;
		case SO_BROADCAST: k->broadcast = boolValue != 0; return 0;
		case SO_SNDBUF:
		case SO_RCVBUF:
			{
				if (optlen < static_cast<int>(sizeof(int)))
					return fail(WSAEFAULT);
				int const v = *reinterpret_cast<const int *>(optval);
				if (optname == SO_SNDBUF)
					k->sndbuf = v;
				else if (k->stream)
					astore(&k->rcvbuf, v);
				else if (!resizeRing(*k, v))
					return fail(WSAENOBUFS);
				return 0;
			}
		default:
			return fail(WSAENOPROTOOPT);
		}
	}
	if (level == IPPROTO_TCP && optname == TCP_NODELAY)
		return k->stream ? 0 : fail(WSAENOPROTOOPT); // stored nowhere: no segment is ever sent
	if (level == IPPROTO_IP && (optname == IP_TTL || optname == 4 /* ws2tcpip IP_TTL */))
	{
		if (optlen < static_cast<int>(sizeof(int)))
			return fail(WSAEFAULT);
		k->ttl = *reinterpret_cast<const int *>(optval);
		return 0;
	}
	return fail(WSAENOPROTOOPT);
}

int PASCAL swg_ws_getsockopt(SOCKET s, int level, int optname, char *optval, int *optlen)
{
	Lock lock;
	if (!started())
		return fail(WSANOTINITIALISED);
	int slot;
	Socket *k = lookup(s, slot);
	if (!k)
		return fail(WSAENOTSOCK);
	if (!optval || !optlen || *optlen < static_cast<int>(sizeof(int)))
		return fail(WSAEFAULT);
	int v;
	if (level == SOL_SOCKET)
	{
		switch (optname)
		{
		case SO_REUSEADDR: v = k->reuseAddr; break;
		case SO_BROADCAST: v = k->broadcast; break;
		case SO_SNDBUF:    v = k->sndbuf; break;
		case SO_RCVBUF:    v = aload(&k->rcvbuf); break;
		case SO_TYPE:      v = k->stream ? SOCK_STREAM : SOCK_DGRAM; break;
		case SO_ERROR:     settleConnect(*k); v = k->soError; k->soError = 0; break; // read and clear
		case SO_ACCEPTCONN: v = k->listening; break;
		default:           return fail(WSAENOPROTOOPT);
		}
	}
	else if (level == IPPROTO_IP && (optname == IP_TTL || optname == 4))
		v = k->ttl;
	else
		return fail(WSAENOPROTOOPT);
	memcpy(optval, &v, sizeof(v));
	*optlen = sizeof(v);
	return 0;
}

int PASCAL swg_ws_getsockname(SOCKET s, struct sockaddr *name, int *namelen)
{
	Lock lock;
	if (!started())
		return fail(WSANOTINITIALISED);
	int slot;
	Socket *k = lookup(s, slot);
	if (!k)
		return fail(WSAENOTSOCK);
	if (!name || !namelen || *namelen < static_cast<int>(sizeof(struct sockaddr_in)))
		return fail(WSAEFAULT);
	if (!k->bound)
		return fail(WSAEINVAL);
	struct sockaddr_in a;
	memset(&a, 0, sizeof(a));
	a.sin_family = AF_INET;
	a.sin_port = htons(k->localPort);
	a.sin_addr.s_addr = k->localIp;
	memcpy(name, &a, sizeof(a));
	*namelen = sizeof(a);
	return 0;
}

int PASCAL swg_ws_getpeername(SOCKET s, struct sockaddr *name, int *namelen)
{
	Lock lock;
	if (!started())
		return fail(WSANOTINITIALISED);
	int slot;
	Socket *k = lookup(s, slot);
	if (!k)
		return fail(WSAENOTSOCK);
	if (!k->hasPeer)
		return fail(WSAENOTCONN); // no stream socket ever connects; a datagram socket needs WSAConnect
	if (!name || !namelen || *namelen < static_cast<int>(sizeof(struct sockaddr_in)))
		return fail(WSAEFAULT);
	struct sockaddr_in a;
	memset(&a, 0, sizeof(a));
	a.sin_family = AF_INET;
	a.sin_port = k->peerPort;
	a.sin_addr.s_addr = k->peerIp;
	memcpy(name, &a, sizeof(a));
	*namelen = sizeof(a);
	return 0;
}

int PASCAL swg_ws_sendto(SOCKET s, const char *buf, int len, int flags, const struct sockaddr *to, int tolen)
{
	Lock lock;
	if (!started())
		return fail(WSANOTINITIALISED);
	int slot;
	Socket *k = lookup(s, slot);
	if (!k)
		return fail(WSAENOTSOCK);
	if (k->stream)
		return fail(WSAENOTCONN); // connection-oriented: `to` is ignored and the socket is never connected
	if (flags & ~MSG_DONTROUTE)
		return fail(WSAEOPNOTSUPP);
	if (!to)
		return fail(WSAEDESTADDRREQ);
	if (tolen < static_cast<int>(sizeof(struct sockaddr_in)) || len < 0 || (len > 0 && !buf))
		return fail(WSAEFAULT);
	if (len > cs_maxDatagram)
		return fail(WSAEMSGSIZE);
	struct sockaddr_in a;
	memcpy(&a, to, sizeof(a));
	if (a.sin_family != AF_INET)
		return fail(WSAEAFNOSUPPORT);
	if (a.sin_addr.s_addr == htonl(INADDR_ANY) || a.sin_port == 0)
		return fail(WSAEADDRNOTAVAIL);
	if (a.sin_addr.s_addr == htonl(INADDR_BROADCAST) && !k->broadcast)
		return fail(WSAEACCES);
	if (!relayAllowed(a.sin_addr.s_addr))
	{
		// R2-NET-LIVE: refused as before; the relay hears about it (approval bar) and may answer "allow".
		if (k->bound && aload(&k->net) != N_CLOSED && ensureOutQueue() && askDue(a.sin_addr.s_addr))
		{
			unsigned char const *ip = reinterpret_cast<unsigned char const *>(&a.sin_addr.s_addr);
			char ask[48];
			int const n = snprintf(ask, sizeof(ask), "SWG-ASK/1 %u.%u.%u.%u %u", ip[0], ip[1], ip[2], ip[3], static_cast<unsigned>(ntohs(a.sin_port)));
			pushOut(slot, aload(&k->gen), 0, 0, ask, n);
		}
		return fail(WSAENETUNREACH);
	}
	if (aload(&k->net) == N_CLOSED)
		return fail(WSAENETDOWN);
	if (!k->bound)
	{
		int const err = bindLocked(*k, htonl(INADDR_ANY), 0);
		if (err)
			return fail(err);
	}
	if (!ensureOutQueue())
		return fail(WSAENOBUFS);
	for (;;)
	{
		unsigned const seenTail = __atomic_load_n(&outQueue().tail, __ATOMIC_ACQUIRE);
		if (pushOut(slot, aload(&k->gen), a.sin_addr.s_addr, a.sin_port, buf, len))
			return len;
		__atomic_fetch_add(&s_outFull, 1, __ATOMIC_SEQ_CST);
		if (k->nonBlocking)
			return fail(WSAEWOULDBLOCK);
		// Wait for the WebSocket side to take frames (it notifies `tail`), s_lock released meanwhile.
		pthread_mutex_unlock(&s_lock);
		emscripten_futex_wait(&outQueue().tail, seenTail, 100);
		pthread_mutex_lock(&s_lock);
		k = lookup(s, slot);
		if (!k)
			return fail(WSAENOTSOCK); // closed by another thread meanwhile
		if (aload(&k->net) == N_CLOSED)
			return fail(WSAENETDOWN);
	}
}

int PASCAL swg_ws_recvfrom(SOCKET s, char *buf, int len, int flags, struct sockaddr *from, int *fromlen)
{
	Lock lock;
	if (!started())
		return fail(WSANOTINITIALISED);
	int slot;
	Socket *k = lookup(s, slot);
	if (!k)
		return fail(WSAENOTSOCK);
	if (k->stream)
		return fail(WSAENOTCONN);
	if (flags & ~MSG_PEEK)
		return fail(WSAEOPNOTSUPP);
	if ((from && (!fromlen || *fromlen < static_cast<int>(sizeof(struct sockaddr_in)))) || len < 0 || (len > 0 && !buf))
		return fail(WSAEFAULT);
	if (!k->bound)
		return fail(WSAEINVAL);
	int const gen = aload(&k->gen);
	for (;;)
	{
		int const seen = aload(&s_wake);
		unsigned long long tail;
		RecordHeader h;
		unsigned char *payload;
		if (peekRecord(*k, tail, h, payload))
		{
			if (k->hasPeer && (h.ip != k->peerIp || h.port != k->peerPort))
			{
				popRecord(*k, tail, h); // WSAConnect: datagrams from other sources are discarded
				continue;
			}
			if (h.pad == cs_recordUnreachable)
			{
				if (from)
				{
					struct sockaddr_in a;
					memset(&a, 0, sizeof(a));
					a.sin_family = AF_INET;
					a.sin_port = h.port;
					a.sin_addr.s_addr = h.ip;
					memcpy(from, &a, sizeof(a));
					*fromlen = sizeof(a);
				}
				popRecord(*k, tail, h);   // reported once, even with MSG_PEEK (the Windows error is consumed)
				return fail(WSAECONNRESET);
			}
			int const n = static_cast<int>(h.len) < len ? static_cast<int>(h.len) : len;
			if (n > 0)
				memcpy(buf, payload, n);
			if (from)
			{
				struct sockaddr_in a;
				memset(&a, 0, sizeof(a));
				a.sin_family = AF_INET;
				a.sin_port = h.port;
				a.sin_addr.s_addr = h.ip;
				memcpy(from, &a, sizeof(a));
				*fromlen = sizeof(a);
			}
			if (!(flags & MSG_PEEK))
				popRecord(*k, tail, h);
			if (static_cast<int>(h.len) > len)
				return fail(WSAEMSGSIZE);
			return static_cast<int>(h.len);
		}
		if (aload(&k->net) == N_CLOSED)
			return fail(WSAENETDOWN);
		if (k->nonBlocking || !canWait())
			return fail(WSAEWOULDBLOCK);
		waitChange(seen, -1);
		if (!aload(&k->inUse) || aload(&k->gen) != gen)
			return fail(WSAEINTR); // closed by another thread while blocked
	}
}

int PASCAL swg_ws_select(int, fd_set *readfds, fd_set *writefds, fd_set *exceptfds, const struct timeval *timeout)
{
	Lock lock;
	if (!started())
		return fail(WSANOTINITIALISED);
	u_int const nr = readfds ? readfds->fd_count : 0;
	u_int const nw = writefds ? writefds->fd_count : 0;
	u_int const ne = exceptfds ? exceptfds->fd_count : 0;
	if (nr + nw + ne == 0 || nr > FD_SETSIZE || nw > FD_SETSIZE || ne > FD_SETSIZE)
		return fail(WSAEINVAL);
	fd_set const *sets[3] = { readfds, writefds, exceptfds };
	for (int j = 0; j < 3; ++j)
		if (sets[j])
			for (u_int i = 0; i < sets[j]->fd_count; ++i)
			{
				int slot;
				if (!lookup(sets[j]->fd_array[i], slot))
					return fail(WSAENOTSOCK);
			}
	if (timeout && (timeout->tv_sec < 0 || timeout->tv_usec < 0))
		return fail(WSAEINVAL);
	double const deadline = timeout ? emscripten_get_now() + timeout->tv_sec * 1000.0 + timeout->tv_usec / 1000.0 : -1;
	fd_set readIn, writeIn, exceptIn;
	if (readfds)
		readIn = *readfds;
	if (writefds)
		writeIn = *writefds;
	if (exceptfds)
		exceptIn = *exceptfds;
	// s_lock is released while waiting: a socket closed meanwhile and its handle reused by socket() is not the
	// socket select() was given. Remember each entry's generation (all valid: checked above under the same lock)
	// and treat a changed one as closed (WSAENOTSOCK), as before the reuse.
	int gens[3][FD_SETSIZE];
	fd_set const *ins[3] = { readfds ? &readIn : 0, writefds ? &writeIn : 0, exceptfds ? &exceptIn : 0 };
	for (int j = 0; j < 3; ++j)
		if (ins[j])
			for (u_int i = 0; i < ins[j]->fd_count; ++i)
			{
				int slot;
				gens[j][i] = aload(&lookup(ins[j]->fd_array[i], slot)->gen);
			}
	for (;;)
	{
		int const seen = aload(&s_wake);
		u_int ready = 0;
		// writefds: a datagram socket is always writable; a stream socket never connects, so never is.
		// exceptfds: a failed non-blocking connect (Windows reports connect failure there).
		u_int writable = 0, excepted = 0;
		if (writefds)
			for (u_int i = 0; i < writeIn.fd_count; ++i)
			{
				int slot;
				Socket *k = lookup(writeIn.fd_array[i], slot);
				if (!k || aload(&k->gen) != gens[1][i])
					return fail(WSAENOTSOCK);
				if (!k->stream)
					writefds->fd_array[writable++] = writeIn.fd_array[i];
			}
		if (exceptfds)
			for (u_int i = 0; i < exceptIn.fd_count; ++i)
			{
				int slot;
				Socket *k = lookup(exceptIn.fd_array[i], slot);
				if (!k || aload(&k->gen) != gens[2][i])
					return fail(WSAENOTSOCK);
				settleConnect(*k);
				if (k->stream && k->connState == C_FAILED)
					exceptfds->fd_array[excepted++] = exceptIn.fd_array[i];
			}
		if (readfds)
		{
			u_int out = 0;
			for (u_int i = 0; i < readIn.fd_count; ++i)
			{
				int slot;
				Socket *k = lookup(readIn.fd_array[i], slot);
				if (!k || aload(&k->gen) != gens[0][i])
					return fail(WSAENOTSOCK);
				if (aload(&k->queuedCount) > 0)
					readfds->fd_array[out++] = readIn.fd_array[i];
			}
			readfds->fd_count = out;
			ready += out;
		}
		if (ready + writable + excepted > 0 || remainingMs(deadline) == 0 || !canWait())
		{
			if (readfds && ready == 0)
				readfds->fd_count = 0;
			if (writefds)
				writefds->fd_count = writable;
			if (exceptfds)
				exceptfds->fd_count = excepted;
			return static_cast<int>(ready + writable + excepted);
		}
		if (readfds)
			*readfds = readIn;
		if (writefds)
			*writefds = writeIn;
		if (exceptfds)
			*exceptfds = exceptIn;
		waitChange(seen, deadline);
	}
}

// NET-02: one host-name lookup handed to the page (library_swg_winsock.js swg_winsock_js_resolve). The page writes
// addr (network order) then state (1 found, 2 not found) and notifies. A lookup that times out leaves its request to
// the page (never freed), so a late answer writes into memory nobody else uses.
namespace
{
	struct ResolveRequest
	{
		int      state;       // 0 pending, 1 found, 2 not found (Atomics on the page side)
		unsigned addr;        // IPv4, network byte order
		char     name[256];
	};
	double const cs_resolveTimeoutMs = 10000.0;   // Windows' resolver gives up on an unreachable DNS server in ~10 s

	bool resolveThroughPage(const char *name, unsigned &addr)
	{
		if (!canWait() || strlen(name) >= sizeof(static_cast<ResolveRequest *>(0)->name))
			return false;
		ResolveRequest *const r = static_cast<ResolveRequest *>(calloc(1, sizeof(ResolveRequest)));
		if (!r)
			return false;
		strcpy(r->name, name);
		swg_winsock_js_resolve(r);
		double const deadline = emscripten_get_now() + cs_resolveTimeoutMs;
		while (aload(&r->state) == 0)
		{
			double const left = deadline - emscripten_get_now();
			if (left <= 0)
				return false;   // the page may still answer: r stays allocated
			emscripten_futex_wait(&r->state, 0, left);
		}
		bool const found = aload(&r->state) == 1;
		addr = r->addr;
		free(r);
		return found;
	}
}

struct hostent *PASCAL swg_ws_gethostbyname(const char *name)
{
	{
		Lock lock;
		if (!started())
		{
			fail(WSANOTINITIALISED);
			return 0;
		}
	}
	unsigned addr;
	char const *canonical = name;
	char host[64];
	DWORD hostSize = sizeof(host);
	bool const self = name && *name && GetComputerNameA && GetComputerNameA(host, &hostSize) && strcasecmp(name, host) == 0;
	if (!name || !*name || strcmp(name, cs_localHostName) == 0 || self)   // NET-14: the machine's own name too
	{
		addr = htonl(INADDR_LOOPBACK);
		canonical = cs_localHostName;
	}
	else if (!parseIpv4(name, addr) && !resolveThroughPage(name, addr))
	{
		SetLastError(WSAHOST_NOT_FOUND);
		return 0;
	}
	HostEntry &e = t_hostEntry;
	strncpy(e.name, canonical, sizeof(e.name) - 1);
	e.name[sizeof(e.name) - 1] = 0;
	e.addr = addr;
	e.aliases[0] = 0;
	e.addrList[0] = reinterpret_cast<char *>(&e.addr);
	e.addrList[1] = 0;
	e.h.h_name = e.name;
	e.h.h_aliases = e.aliases;
	e.h.h_addrtype = AF_INET;
	e.h.h_length = 4;
	e.h.h_addr_list = e.addrList;
	return &e.h;
}

int PASCAL swg_ws_gethostname(char *name, int namelen)
{
	{
		Lock lock;
		if (!started())
			return fail(WSANOTINITIALISED);
	}
	// NET-14: the machine name, as native (GetComputerName: the page's identity, swg_win32_set_identity);
	// "localhost" only where no Win32 layer is linked
	char host[64];
	DWORD size = sizeof(host);
	if (!GetComputerNameA || !GetComputerNameA(host, &size) || !host[0])
		strcpy(host, cs_localHostName);
	size_t const length = strlen(host) + 1;
	if (!name || namelen < static_cast<int>(length))
		return fail(WSAEFAULT);
	memcpy(name, host, length);
	return 0;
}

u_long PASCAL swg_ws_inet_addr(const char *cp)
{
	unsigned a;
	return parseIpv4(cp, a) ? a : INADDR_NONE;
}

char *PASCAL swg_ws_inet_ntoa(struct in_addr in)
{
	unsigned char const *b = reinterpret_cast<unsigned char const *>(&in.s_addr);
	snprintf(t_ntoa, sizeof(t_ntoa), "%u.%u.%u.%u", b[0], b[1], b[2], b[3]);
	return t_ntoa;
}

// ======================================================================

// ======================================================================
// Winsock 2 / TCP / I/O completion ports: stream sockets without a transport (see the file header)

struct protoent *PASCAL swg_ws_getprotobyname(const char *name)
{
	// The Windows "protocol" database entries for the protocols the client names.
	static char s_ip[] = "ip", s_icmp[] = "icmp", s_tcp[] = "tcp", s_udp[] = "udp";
	static char *s_noAliases[] = { 0 };
	static struct protoent s_entries[] = {
		{ s_ip, s_noAliases, IPPROTO_IP }, { s_icmp, s_noAliases, 1 },
		{ s_tcp, s_noAliases, IPPROTO_TCP }, { s_udp, s_noAliases, IPPROTO_UDP } };
	{
		Lock lock;
		if (!started())
		{
			fail(WSANOTINITIALISED);
			return 0;
		}
	}
	if (name)
		for (unsigned i = 0; i < sizeof(s_entries) / sizeof(s_entries[0]); ++i)
			if (strcasecmp(name, s_entries[i].p_name) == 0)
				return &s_entries[i];
	SetLastError(WSANO_DATA);
	return 0;
}

namespace
{
	// Calls that apply to one kind of socket: WSAENOTSOCK for anything that is not a socket, otherwise
	// `onOtherKind` when the socket is not of the kind the call needs. Returns the socket (s_lock held by caller).
	Socket *lookupKind(SOCKET s, bool wantStream, int onOtherKind, int &err)
	{
		err = 0;
		if (!started())
		{
			err = WSANOTINITIALISED;
			return 0;
		}
		int slot;
		Socket *k = lookup(s, slot);
		if (!k)
			err = WSAENOTSOCK;
		else if ((k->stream != 0) != wantStream)
		{
			err = onOtherKind;
			k = 0;
		}
		return k;
	}

	bool validOrAll(struct sockaddr_in const &a)
	{
		return a.sin_addr.s_addr != htonl(INADDR_ANY) && a.sin_port != 0;
	}
}

SOCKET PASCAL swg_ws_accept(SOCKET s, struct sockaddr *, int *)
{
	Lock lock;
	int err;
	Socket *k = lookupKind(s, true, WSAEOPNOTSUPP, err); // datagram socket: not a type that accepts
	if (!k)
	{
		fail(err);
		return INVALID_SOCKET;
	}
	if (!k->listening)
	{
		fail(WSAEINVAL);
		return INVALID_SOCKET;
	}
	// No inbound connection ever reaches the page: a non-blocking accept has none pending, a blocking one
	// waits (as Windows does with no client) until the socket is closed.
	int const gen = aload(&k->gen);
	for (;;)
	{
		if (k->nonBlocking || !canWait())
		{
			fail(WSAEWOULDBLOCK);
			return INVALID_SOCKET;
		}
		waitChange(aload(&s_wake), -1);
		if (!aload(&k->inUse) || aload(&k->gen) != gen)
		{
			fail(WSAEINTR);
			return INVALID_SOCKET;
		}
	}
}

int PASCAL swg_ws_listen(SOCKET s, int)
{
	Lock lock;
	int err;
	Socket *k = lookupKind(s, true, WSAEOPNOTSUPP, err); // datagram socket: listen not supported (Windows)
	if (!k)
		return fail(err);
	if (k->connState != C_NONE)
		return fail(WSAEISCONN);
	if (!k->bound)
		return fail(WSAEINVAL);
	k->listening = 1; // never receives a connection (no inbound sockets in a browser page)
	return 0;
}

SOCKET WSAAPI WSASocketW(int af, int type, int protocol, LPWSAPROTOCOL_INFOW lpProtocolInfo, GROUP, DWORD)
{
	if (lpProtocolInfo)
	{
		Lock lock;
		fail(started() ? WSAEINVAL : WSANOTINITIALISED); // protocol-info selection not in the subset
		return INVALID_SOCKET;
	}
	return swg_ws_socket(af, type, protocol); // WSA_FLAG_OVERLAPPED: every socket here may be used overlapped
}

int WSAAPI WSAConnect(SOCKET s, const struct sockaddr *name, int namelen, LPWSABUF lpCallerData, LPWSABUF lpCalleeData, LPQOS lpSQOS, LPQOS lpGQOS)
{
	Lock lock;
	if (!started())
		return fail(WSANOTINITIALISED);
	int slot;
	Socket *k = lookup(s, slot);
	if (!k)
		return fail(WSAENOTSOCK);
	if (k->listening)
		return fail(WSAEINVAL);
	// WSAConnect documentation: WSAEINVAL if "the lpGQOS parameter is not NULL". The native win32 TcpClient
	// (TcpClient.cpp:110) always passes &s_gqos, so on Windows its connect attempt never starts.
	if (lpGQOS)
		return fail(WSAEINVAL);
	if (!name || namelen < static_cast<int>(sizeof(struct sockaddr_in)))
		return fail(WSAEFAULT);
	if (lpCallerData && lpCallerData->len > 0 && k->stream)
		return fail(WSAEPROTONOSUPPORT); // connect data: not supported by TCP/IP on Windows
	(void)lpSQOS; // no QoS provider: the flow specs are accepted and have no effect
	struct sockaddr_in a;
	memcpy(&a, name, sizeof(a));
	if (!k->stream)
	{
		// Connectionless: only a default destination (datagrams from other sources are discarded).
		static struct sockaddr_in const zero = {};
		if (memcmp(&a, &zero, sizeof(a)) == 0)
		{
			k->hasPeer = 0; // all-zero name dissolves the association
			return 0;
		}
		if (a.sin_family != AF_INET)
			return fail(WSAEAFNOSUPPORT);
		if (!validOrAll(a))
			return fail(WSAEADDRNOTAVAIL);
		if (a.sin_addr.s_addr == htonl(INADDR_BROADCAST) && !k->broadcast)
			return fail(WSAEACCES);
		if (!k->bound)
		{
			int const err = bindLocked(*k, htonl(INADDR_ANY), 0);
			if (err)
				return fail(err);
		}
		k->hasPeer = 1;
		k->peerIp = a.sin_addr.s_addr;
		k->peerPort = a.sin_port;
		if (lpCalleeData)
			lpCalleeData->len = 0;
		return 0;
	}
	if (k->connState == C_PENDING)
		return fail(WSAEALREADY);
	if (a.sin_family != AF_INET)
		return fail(WSAEAFNOSUPPORT);
	if (!validOrAll(a))
		return fail(WSAEADDRNOTAVAIL);
	if (!k->bound)
	{
		int const err = bindLocked(*k, htonl(INADDR_ANY), 0); // implicit bind, as Windows does at connect
		if (err)
			return fail(err);
	}
	if (lpCalleeData)
		lpCalleeData->len = 0;
	// No TCP leaves the page: the destination is reached by nothing, i.e. refused. A blocking attempt fails at
	// once; a non-blocking one returns WSAEWOULDBLOCK and completes (FD_CONNECT error, exceptfds, SO_ERROR)
	// at the next observation point.
	if (!k->nonBlocking)
	{
		k->connState = C_FAILED;
		return fail(WSAECONNREFUSED);
	}
	k->connState = C_PENDING;
	return fail(WSAEWOULDBLOCK);
}

WSAEVENT WSAAPI WSACreateEvent(void)
{
	HANDLE const h = CreateEventA(NULL, TRUE, FALSE, NULL); // manual reset, nonsignaled (as WSACreateEvent)
	return h ? h : WSA_INVALID_EVENT;
}

BOOL WSAAPI WSACloseEvent(WSAEVENT hEvent)
{
	return CloseHandle(hEvent);
}

int WSAAPI WSAEventSelect(SOCKET s, WSAEVENT hEventObject, swg_ws_long lNetworkEvents)
{
	Lock lock;
	if (!started())
		return fail(WSANOTINITIALISED);
	int slot;
	Socket *k = lookup(s, slot);
	if (!k)
		return fail(WSAENOTSOCK);
	int const mask = static_cast<int>(lNetworkEvents);
	if (mask && !hEventObject)
		return fail(WSAEINVAL);
	// Arrivals on a datagram socket are produced on the browser main thread, which must not enter the
	// kernel-event lock; FD_READ/FD_OOB on a datagram socket is not provided (no native caller selects it:
	// udplibrary and sharedNetwork poll with select/recvfrom).
	if (!k->stream && (mask & (FD_READ | FD_OOB)))
		return fail(WSAEOPNOTSUPP);
	k->event = mask ? hEventObject : 0;
	k->eventMask = mask;
	k->nonBlocking = 1; // WSAEventSelect sets the socket to non-blocking mode
	if (!mask)
		return 0;
	if (!k->stream && (mask & FD_WRITE))
		recordEvents(*k, FD_WRITE, FD_WRITE_BIT, 0); // a datagram socket can send: FD_WRITE at once
	settleConnect(*k);
	if (k->events & mask)
		SetEvent(hEventObject);
	return 0;
}

int WSAAPI WSAEnumNetworkEvents(SOCKET s, WSAEVENT hEventObject, LPWSANETWORKEVENTS lpNetworkEvents)
{
	Lock lock;
	if (!started())
		return fail(WSANOTINITIALISED);
	int slot;
	Socket *k = lookup(s, slot);
	if (!k)
		return fail(WSAENOTSOCK);
	if (!lpNetworkEvents)
		return fail(WSAEFAULT);
	settleConnect(*k);
	memset(lpNetworkEvents, 0, sizeof(*lpNetworkEvents));
	int const reported = k->events & k->eventMask;
	lpNetworkEvents->lNetworkEvents = reported;
	for (int bit = 0; bit < FD_MAX_EVENTS; ++bit)
		if (reported & (1 << bit))
			lpNetworkEvents->iErrorCode[bit] = k->eventErrors[bit];
	k->events = 0; // the internal record is cleared
	if (hEventObject)
		ResetEvent(hEventObject);
	return 0;
}

int WSAAPI WSASend(SOCKET s, LPWSABUF, DWORD, LPDWORD, DWORD, LPWSAOVERLAPPED, LPWSAOVERLAPPED_COMPLETION_ROUTINE)
{
	Lock lock;
	if (!started())
		return fail(WSANOTINITIALISED);
	int slot;
	if (!lookup(s, slot))
		return fail(WSAENOTSOCK);
	return fail(WSAENOTCONN); // no stream socket ever connects
}

int WSAAPI WSARecv(SOCKET s, LPWSABUF, DWORD, LPDWORD, LPDWORD, LPWSAOVERLAPPED, LPWSAOVERLAPPED_COMPLETION_ROUTINE)
{
	Lock lock;
	if (!started())
		return fail(WSANOTINITIALISED);
	int slot;
	if (!lookup(s, slot))
		return fail(WSAENOTSOCK);
	return fail(WSAENOTCONN);
}

BOOL PASCAL AcceptEx(SOCKET sListenSocket, SOCKET sAcceptSocket, PVOID, DWORD, DWORD, DWORD, LPDWORD, LPOVERLAPPED lpOverlapped)
{
	Lock lock;
	int err;
	Socket *l = lookupKind(sListenSocket, true, WSAEOPNOTSUPP, err);
	if (!l)
	{
		fail(err);
		return FALSE;
	}
	if (!l->listening || !lpOverlapped)
	{
		fail(WSAEINVAL);
		return FALSE;
	}
	Socket *a = lookupKind(sAcceptSocket, true, WSAEINVAL, err);
	if (!a)
	{
		fail(err);
		return FALSE;
	}
	if (a->bound || a->listening || a->connState != C_NONE)
	{
		fail(WSAEINVAL); // the accept socket must be unbound and unconnected
		return FALSE;
	}
	fail(WSA_IO_PENDING); // queued; no client ever arrives, so it never completes
	return FALSE;
}

HANDLE WINAPI CreateIoCompletionPort(HANDLE FileHandle, HANDLE ExistingCompletionPort, ULONG_PTR, DWORD)
{
	Lock lock;
	if (FileHandle != INVALID_HANDLE_VALUE)
	{
		int slot;
		SOCKET const s = reinterpret_cast<SOCKET>(FileHandle);
		if (!started() || !lookup(s, slot))
		{
			SetLastError(ERROR_INVALID_HANDLE); // only sockets are overlapped-capable handles here
			return NULL;
		}
		if (ExistingCompletionPort)
		{
			if (!isPort(ExistingCompletionPort))
			{
				SetLastError(ERROR_INVALID_PARAMETER);
				return NULL;
			}
			return ExistingCompletionPort; // associated
		}
	}
	else if (ExistingCompletionPort)
	{
		SetLastError(ERROR_INVALID_PARAMETER);
		return NULL;
	}
	HANDLE const port = CreateEventA(NULL, TRUE, FALSE, NULL);
	if (!port)
		return NULL;
	s_ports[s_nextPort] = port;
	s_nextPort = (s_nextPort + 1) % cs_maxPorts;
	return port;
}

BOOL WINAPI GetQueuedCompletionStatus(HANDLE CompletionPort, LPDWORD lpNumberOfBytesTransferred, PULONG_PTR lpCompletionKey, LPOVERLAPPED *lpOverlapped, DWORD dwMilliseconds)
{
	if (lpOverlapped)
		*lpOverlapped = NULL;
	if (lpNumberOfBytesTransferred)
		*lpNumberOfBytesTransferred = 0;
	if (lpCompletionKey)
		*lpCompletionKey = 0;
	bool known;
	{
		Lock lock;
		known = isPort(CompletionPort);
	}
	if (!known)
	{
		SetLastError(ERROR_INVALID_HANDLE);
		return FALSE;
	}
	// A valid port on which nothing ever completes: wait out the timeout (never on the browser main thread).
	if (dwMilliseconds && canWait())
	{
		int word = 0;
		double const until = dwMilliseconds == INFINITE ? -1 : emscripten_get_now() + dwMilliseconds;
		for (;;)
		{
			double const left = until < 0 ? INFINITY : until - emscripten_get_now();
			if (left <= 0)
				break;
			emscripten_futex_wait(&word, 0, left);
		}
	}
	SetLastError(WAIT_TIMEOUT);
	return FALSE;
}

// ======================================================================
