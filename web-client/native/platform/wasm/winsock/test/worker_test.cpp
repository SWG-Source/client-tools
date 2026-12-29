// worker_test.cpp: the relay WebSockets run on a dedicated network thread (NET-07/08) and the
// outgoing ring is the socket send buffer (NET-09). Driven by worker_pre.js (echo relay defined in every thread).
//  NET-07/08  the echo comes from a WebSocket owned by a Worker, not the browser main thread; with the browser
//             main thread busy for 1.5 s (render/proxy load), a datagram still makes the round trip at once.
//             Red (before): the WebSocket lives on the main thread; the reply waits for it (>1 s).
//  NET-14/16/20 machine name, socket table size, loopback relay URL.
//  RT-09-01   a send that throws in the WebSocket does not stop the outgoing queue for good.
//  NET-09     while the WebSocket cannot drain, non-blocking sendto fails WSAEWOULDBLOCK once the send buffer is
//             full instead of succeeding and dropping the datagram in JS; every accepted datagram reaches the relay.
#include <winsock.h>
#include <emscripten/emscripten.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

// NET-14: the Win32 layer's machine name (Win32Kernel GetComputerNameA, linked from sharedFoundation: "SWGCLIENT"
// unless the page set an identity)
extern "C" BOOL WINAPI GetComputerNameA(LPSTR buffer, LPDWORD size);

static int s_checks, s_failures;
#define CHECK(c) do { ++s_checks; if (!(c)) { ++s_failures; printf("FAIL %s:%d: %s (WSAGetLastError=%d)\n", __FILE__, __LINE__, #c, WSAGetLastError()); } } while (0)

static sockaddr_in to(int port)
{
	sockaddr_in a; memset(&a, 0, sizeof(a));
	a.sin_family = AF_INET; a.sin_addr.s_addr = inet_addr("127.0.0.1"); a.sin_port = htons(static_cast<unsigned short>(port));
	return a;
}

static int sendTo(SOCKET s, const char *buf, int len, int port)
{
	sockaddr_in const a = to(port);
	return sendto(s, buf, len, 0, reinterpret_cast<const sockaddr *>(&a), sizeof(a));
}

// waits up to ms for one datagram (select), returns its length or -1
static int receive(SOCKET s, char *buf, int size, int ms)
{
	fd_set r; FD_ZERO(&r); FD_SET(s, &r);
	timeval tv; tv.tv_sec = ms / 1000; tv.tv_usec = (ms % 1000) * 1000;
	if (select(0, &r, 0, 0, &tv) != 1)
		return -1;
	sockaddr_in from; int fl = sizeof(from);
	return recvfrom(s, buf, size, 0, reinterpret_cast<sockaddr *>(&from), &fl);
}

int main()
{
	WSADATA d; CHECK(WSAStartup(MAKEWORD(2, 2), &d) == 0);
	SOCKET const s = socket(AF_INET, SOCK_DGRAM, 0);
	CHECK(s != INVALID_SOCKET);
	char buf[70000];

	// NET-07/08: the owner of the WebSocket
	CHECK(sendTo(s, "hello", 5, 7) == 5);
	int n = receive(s, buf, sizeof(buf), 3000);
	CHECK(n == 6 && memcmp(buf, "hello", 5) == 0);
	CHECK(n == 6 && buf[5] == 'W');

	// NET-08: receive latency does not follow the browser main thread's load
	MAIN_THREAD_ASYNC_EM_ASM({ var t = Date.now(); while (Date.now() - t < 1500) {} });
	usleep(150 * 1000);   // the main thread is now busy
	double const t0 = emscripten_get_now();
	CHECK(sendTo(s, "ping", 4, 7) == 4);
	n = receive(s, buf, sizeof(buf), 1200);
	double const rtt = emscripten_get_now() - t0;
	CHECK(n == 5 && memcmp(buf, "ping", 4) == 0);
	CHECK(rtt < 300.0);
	printf("round trip with the main thread busy: %.1f ms\n", rtt);
	usleep(1500 * 1000);

	// NET-09: a WebSocket that cannot drain fills the send buffer; non-blocking sendto then reports it
	u_long on = 1;
	CHECK(ioctlsocket(s, FIONBIO, &on) == 0);
	CHECK(sendTo(s, "stall", 5, 9) == 5);
	usleep(30 * 1000);
	memset(buf, 'x', 60000);
	int accepted = 0, err = 0;
	for (int i = 0; i < 400; ++i)
	{
		if (sendTo(s, buf, 60000, 8) == 60000) { ++accepted; usleep(500); continue; }   // paced: the relay side keeps up
		err = WSAGetLastError();
		break;
	}
	printf("accepted %d datagrams before the send buffer filled (err %d)\n", accepted, err);
	CHECK(err == WSAEWOULDBLOCK);
	CHECK(accepted >= 10 && accepted < 400);
	usleep(700 * 1000);   // the WebSocket drains again
	CHECK(sendTo(s, "after", 5, 7) == 5);
	on = 0;
	CHECK(ioctlsocket(s, FIONBIO, &on) == 0);
	n = receive(s, buf, sizeof(buf), 3000);
	if (n != 6) printf("after: n=%d err=%d\n", n, WSAGetLastError());
	CHECK(n == 6 && memcmp(buf, "after", 5) == 0);
	// every datagram sendto accepted reached the relay (none dropped silently)
	CHECK(sendTo(s, "count", 5, 10) == 5);
	n = receive(s, buf, sizeof(buf) - 1, 3000);
	int sunk = -1;
	if (n > 0) { buf[n] = 0; sunk = atoi(buf); }
	printf("sink received %d of %d accepted\n", sunk, accepted);
	CHECK(sunk == accepted);

	// RT-09-01: a WebSocket send that throws loses that datagram only; the outgoing queue keeps draining
	CHECK(sendTo(s, "boom", 4, 11) == 4);
	usleep(50 * 1000);
	CHECK(sendTo(s, "alive", 5, 7) == 5);
	n = receive(s, buf, sizeof(buf), 1500);
	CHECK(n == 6 && memcmp(buf, "alive", 5) == 0);

	closesocket(s);

	// NET-16: the socket table holds what WSAStartup reports (was 64 sockets, 32767 reported for 1.x)
	SOCKET many[200];
	int opened = 0;
	for (; opened < 200; ++opened)
		if ((many[opened] = socket(AF_INET, SOCK_DGRAM, 0)) == INVALID_SOCKET) break;
	printf("opened %d datagram sockets\n", opened);
	CHECK(opened == 200);
	for (int i = 0; i < opened; ++i) closesocket(many[i]);
	WSADATA d1; CHECK(WSAStartup(MAKEWORD(1, 1), &d1) == 0);
	CHECK(d1.iMaxSockets >= 200 && d1.iMaxSockets <= 1024);
	WSACleanup();

	// NET-14: gethostname is the machine name, and it resolves to this host
	char host[64];
	char machine[64]; DWORD machineSize = sizeof(machine);
	CHECK(GetComputerNameA(machine, &machineSize) && strcmp(machine, "localhost") != 0);
	CHECK(gethostname(host, sizeof(host)) == 0 && strcmp(host, machine) == 0);
	for (char *c = machine; *c; ++c) if (*c >= 'A' && *c <= 'Z') *c = static_cast<char>(*c - 'A' + 'a');
	hostent *self = gethostbyname(machine);   // any case, as Windows
	CHECK(self && *reinterpret_cast<unsigned *>(self->h_addr) == htonl(INADDR_LOOPBACK));

	// NET-20: the default relay URL is ws:// for a loopback page even over https (the relay speaks plain ws)
	CHECK(MAIN_THREAD_EM_ASM_INT({ return swgNet20Check(); }) == 1);   // worker_pre.js

	WSACleanup();
	printf("worker_test: %d checks, %d failures\n", s_checks, s_failures);
	return s_failures ? 1 : 0;
}
