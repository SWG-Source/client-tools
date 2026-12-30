// winsock_test.cpp  (shared-libs worker) - node tests for the wasm Winsock subset and the
// unchanged udplibrary UdpManager over it. Driven by test_pre.js (in-process fake relay
// with the gateway relay's framing; modes: normal / drop / reorder) or, with
// SWG_REAL_RELAY=1, by test_real_relay.mjs (the real lib/udp-relay.js + a node dgram echo).
// Build/run: build_test.sh.

#include <winsock.h>
#include "UdpLibrary.hpp"

extern "C" int swg_winsock_debug_dropped(SOCKET s);

#include <emscripten/emscripten.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <unistd.h>
#include <vector>

extern "C" BOOL WINAPI GetComputerNameA(LPSTR buffer, LPDWORD size) __attribute__((weak));
#include <string>

#ifndef SWG_ROUNDTRIP_MS
#define SWG_ROUNDTRIP_MS 30000
#endif
static int s_checks = 0, s_failures = 0;
#ifdef SWG_STEP
static bool const s_trace = true;
#else
static bool const s_trace = false;
#endif
#ifdef SWG_STEP
#define STEP() ((void)0)
#else
#define STEP() ((void)0)
#endif
#define CHECK(c) do { STEP(); ++s_checks; if (!(c)) { ++s_failures; printf("FAIL %s:%d: %s (WSAGetLastError=%d)\n", __FILE__, __LINE__, #c, WSAGetLastError()); } } while (0)

static void relayMode(const char *mode, int n)
{
	MAIN_THREAD_EM_ASM({ Module.swgRelay.setMode(UTF8ToString($0), $1); }, mode, n);
}
static int relayNextPort()
{
	return MAIN_THREAD_EM_ASM_INT({ return Module.swgRelay.next; });
}
static int relayFrames()
{
	return MAIN_THREAD_EM_ASM_INT({ return Module.swgRelay.frames; });
}

static sockaddr_in addrOf(const char *ip, int port)
{
	sockaddr_in a;
	memset(&a, 0, sizeof(a));
	a.sin_family = AF_INET;
	a.sin_addr.s_addr = inet_addr(ip);
	a.sin_port = htons(static_cast<u_short>(port));
	return a;
}

static bool waitReadable(SOCKET s, int ms)
{
	fd_set r;
	FD_ZERO(&r);
	FD_SET(s, &r);
	timeval tv = { ms / 1000, (ms % 1000) * 1000 };
	return select(0, &r, 0, 0, &tv) == 1 && FD_ISSET(s, &r);
}

// ----------------------------------------------------------------------

static void testApi()
{
	// before WSAStartup
	CHECK(socket(AF_INET, SOCK_DGRAM, 0) == INVALID_SOCKET && WSAGetLastError() == WSANOTINITIALISED);
	CHECK(WSACleanup() == SOCKET_ERROR && WSAGetLastError() == WSANOTINITIALISED);

	WSADATA d;
	CHECK(WSAStartup(MAKEWORD(1, 1), &d) == 0);
	CHECK(d.wVersion == MAKEWORD(1, 1) && d.wHighVersion == MAKEWORD(2, 2) && d.iMaxUdpDg == 65467);
	CHECK(WSAStartup(MAKEWORD(2, 2), &d) == 0 && d.wVersion == MAKEWORD(2, 2));
	CHECK(WSACleanup() == 0); // count 1 left

	// addresses and names
	CHECK(inet_addr("127.0.0.1") == htonl(0x7f000001));
	CHECK(inet_addr("10.1") == htonl(0x0a000001));
	CHECK(inet_addr("0x7f.1") == htonl(0x7f000001));
	CHECK(inet_addr("192.168.1.300") == INADDR_NONE);
	CHECK(inet_addr("") == INADDR_NONE && inet_addr("abc") == INADDR_NONE);
	CHECK(inet_addr("1.2.3.4 trailing") == htonl(0x01020304));
	in_addr ia; ia.s_addr = htonl(0xc0a80102);
	CHECK(strcmp(inet_ntoa(ia), "192.168.1.2") == 0);
	char name[64];
	// NET-14: the machine name (GetComputerName when the Win32 layer is linked, as natively), resolvable locally
	CHECK(gethostname(name, sizeof(name)) == 0 && name[0]);
	{
		char machine[64] = "localhost";
		DWORD size = sizeof(machine);
		if (GetComputerNameA) GetComputerNameA(machine, &size);
		CHECK(strcmp(name, machine) == 0);
		hostent *self = gethostbyname(name);
		CHECK(self && *reinterpret_cast<unsigned *>(self->h_addr) == htonl(INADDR_LOOPBACK));
	}
	CHECK(gethostname(name, 4) == SOCKET_ERROR && WSAGetLastError() == WSAEFAULT);
	hostent *h = gethostbyname("localhost");
	CHECK(h && h->h_length == 4 && *reinterpret_cast<unsigned *>(h->h_addr) == htonl(INADDR_LOOPBACK));
	h = gethostbyname("10.0.0.7");
	CHECK(h && *reinterpret_cast<unsigned *>(h->h_addr_list[0]) == htonl(0x0a000007) && h->h_addr_list[1] == 0);
	CHECK(gethostbyname("login.example.com") == 0 && WSAGetLastError() == WSAHOST_NOT_FOUND);

	// socket creation errors
	// winsock.h wasm64 branch (div-branch-build-plumbing-429cadafff6e): u_long and the Winsock `long` keep the
	// native x64 (LLP64) width of 4 bytes, so FIONBIO/FIONREAD arguments and fd_set match the SDK layout.
	CHECK(sizeof(u_long) == 4 && sizeof(swg_ws_long) == 4 && sizeof(SOCKET) == sizeof(void *));
	CHECK(sizeof(fd_set) == sizeof(SOCKET) * (FD_SETSIZE + 1) && FD_SETSIZE == 64);
	CHECK(socket(AF_INET, 99, 0) == INVALID_SOCKET && WSAGetLastError() == WSAESOCKTNOSUPPORT);
	CHECK(socket(AF_INET, SOCK_DGRAM, IPPROTO_TCP) == INVALID_SOCKET && WSAGetLastError() == WSAEPROTOTYPE);
	CHECK(socket(AF_INET, SOCK_DGRAM, 200) == INVALID_SOCKET && WSAGetLastError() == WSAEPROTONOSUPPORT);
	{ // stream sockets exist (no transport; see tcp_test); bind with a family other than the socket's: WSAEFAULT
		SOCKET st = socket(AF_INET, SOCK_STREAM, 0);
		CHECK(st != INVALID_SOCKET);
		CHECK(closesocket(st) == 0);
		SOCKET c = socket(AF_INET, SOCK_DGRAM, 0);
		sockaddr_in f6; memset(&f6, 0, sizeof(f6)); f6.sin_family = 23;
		CHECK(bind(c, (sockaddr *)&f6, sizeof(f6)) == SOCKET_ERROR && WSAGetLastError() == WSAEFAULT);
		CHECK(closesocket(c) == 0);
	}
	CHECK(socket(23, SOCK_DGRAM, 0) == INVALID_SOCKET && WSAGetLastError() == WSAEAFNOSUPPORT);
	CHECK(closesocket(12345) == SOCKET_ERROR && WSAGetLastError() == WSAENOTSOCK);

	int const portA = relayNextPort();
	SOCKET a = socket(AF_INET, SOCK_DGRAM, 0);
	SOCKET b = socket(AF_INET, SOCK_DGRAM, 0);
	CHECK(a != INVALID_SOCKET && b != INVALID_SOCKET && a != b);

	// unbound: getsockname/recvfrom WSAEINVAL
	sockaddr_in sa; int sl = sizeof(sa);
	CHECK(getsockname(a, (sockaddr *)&sa, &sl) == SOCKET_ERROR && WSAGetLastError() == WSAEINVAL);
	char buf[2048];
	CHECK(recvfrom(a, buf, sizeof(buf), 0, 0, 0) == SOCKET_ERROR && WSAGetLastError() == WSAEINVAL);

	// bind: ephemeral, explicit, in use, REUSEADDR, non-local address
	sockaddr_in any = addrOf("0.0.0.0", 0);
	CHECK(bind(a, (sockaddr *)&any, sizeof(any)) == 0);
	sl = sizeof(sa);
	CHECK(getsockname(a, (sockaddr *)&sa, &sl) == 0 && sl == sizeof(sa) && ntohs(sa.sin_port) >= 49152 && sa.sin_addr.s_addr == 0);
	CHECK(bind(a, (sockaddr *)&any, sizeof(any)) == SOCKET_ERROR && WSAGetLastError() == WSAEINVAL);
	sockaddr_in same = addrOf("0.0.0.0", ntohs(sa.sin_port));
	CHECK(bind(b, (sockaddr *)&same, sizeof(same)) == SOCKET_ERROR && WSAGetLastError() == WSAEADDRINUSE);
	sockaddr_in farAddr = addrOf("8.8.8.8", 0);
	CHECK(bind(b, (sockaddr *)&farAddr, sizeof(farAddr)) == SOCKET_ERROR && WSAGetLastError() == WSAEADDRNOTAVAIL);
	char one = 1;
	CHECK(setsockopt(b, SOL_SOCKET, SO_REUSEADDR, &one, 1) == 0);
	sockaddr_in fixed = addrOf("127.0.0.1", 44453);
	CHECK(bind(b, (sockaddr *)&fixed, sizeof(fixed)) == 0);
	sl = sizeof(sa);
	CHECK(getsockname(b, (sockaddr *)&sa, &sl) == 0 && ntohs(sa.sin_port) == 44453 && sa.sin_addr.s_addr == htonl(INADDR_LOOPBACK));

	// options
	int v = 4 * 1024 * 1024, ol = sizeof(v);
	CHECK(setsockopt(a, SOL_SOCKET, SO_RCVBUF, (char *)&v, sizeof(v)) == 0);
	v = 0;
	CHECK(getsockopt(a, SOL_SOCKET, SO_RCVBUF, (char *)&v, &ol) == 0 && v == 4 * 1024 * 1024 && ol == 4);
	ol = sizeof(v);
	CHECK(getsockopt(a, IPPROTO_IP, IP_TTL, (char *)&v, &ol) == 0 && v == 128);
	v = 5;
	CHECK(setsockopt(a, IPPROTO_IP, IP_TTL, (char *)&v, sizeof(v)) == 0);
	CHECK(getsockopt(a, IPPROTO_IP, IP_TTL, (char *)&v, &ol) == 0 && v == 5);
	ol = sizeof(v);
	CHECK(getsockopt(a, SOL_SOCKET, SO_TYPE, (char *)&v, &ol) == 0 && v == SOCK_DGRAM);
	CHECK(setsockopt(a, SOL_SOCKET, SO_KEEPALIVE, (char *)&v, sizeof(v)) == SOCKET_ERROR && WSAGetLastError() == WSAENOPROTOOPT);

	// blocking socket: wait in recvfrom until the datagram arrives (sent to self through the relay)
	sockaddr_in toA = addrOf("127.0.0.1", portA);
	CHECK(sendto(a, "ping", 4, 0, (sockaddr *)&toA, sizeof(toA)) == 4);
	sockaddr_in from; int fl = sizeof(from);
	double t0 = emscripten_get_now();
	int n = recvfrom(a, buf, sizeof(buf), 0, (sockaddr *)&from, &fl);
	CHECK(n == 4 && memcmp(buf, "ping", 4) == 0 && fl == sizeof(from));
	CHECK(from.sin_addr.s_addr == htonl(INADDR_LOOPBACK) && ntohs(from.sin_port) == portA && from.sin_family == AF_INET);
	printf("blocking recvfrom waited %.1f ms\n", emscripten_get_now() - t0);

	// non-blocking: WSAEWOULDBLOCK; select timeout; FIONREAD; MSG_PEEK; WSAEMSGSIZE
	u_long nb = 1;
	CHECK(ioctlsocket(a, FIONBIO, &nb) == 0);
	CHECK(recvfrom(a, buf, sizeof(buf), 0, 0, 0) == SOCKET_ERROR && WSAGetLastError() == WSAEWOULDBLOCK);
	t0 = emscripten_get_now();
	CHECK(!waitReadable(a, 120));
	double waited = emscripten_get_now() - t0;
	CHECK(waited >= 115 && waited < 1000);
	CHECK(sendto(a, "0123456789", 10, 0, (sockaddr *)&toA, sizeof(toA)) == 10);
	CHECK(sendto(a, "xy", 2, 0, (sockaddr *)&toA, sizeof(toA)) == 2);
	CHECK(waitReadable(a, 2000));
	usleep(50 * 1000);
	u_long pending = 0;
	CHECK(ioctlsocket(a, FIONREAD, &pending) == 0 && pending == 12);
	CHECK(recvfrom(a, buf, sizeof(buf), MSG_PEEK, 0, 0) == 10);
	memset(buf, 0, sizeof(buf));
	CHECK(recvfrom(a, buf, 4, 0, 0, 0) == SOCKET_ERROR && WSAGetLastError() == WSAEMSGSIZE && memcmp(buf, "0123", 4) == 0);
	CHECK(recvfrom(a, buf, sizeof(buf), 0, 0, 0) == 2 && memcmp(buf, "xy", 2) == 0);
	CHECK(recvfrom(a, buf, sizeof(buf), 0, 0, 0) == SOCKET_ERROR && WSAGetLastError() == WSAEWOULDBLOCK);

	// sendto errors
	sockaddr_in pub = addrOf("8.8.8.8", 53), zero = addrOf("127.0.0.1", 0), bc = addrOf("255.255.255.255", 9);
	CHECK(sendto(a, "x", 1, 0, (sockaddr *)&pub, sizeof(pub)) == SOCKET_ERROR && WSAGetLastError() == WSAENETUNREACH);
	CHECK(sendto(a, "x", 1, 0, (sockaddr *)&zero, sizeof(zero)) == SOCKET_ERROR && WSAGetLastError() == WSAEADDRNOTAVAIL);
	CHECK(sendto(a, "x", 1, 0, (sockaddr *)&bc, sizeof(bc)) == SOCKET_ERROR && WSAGetLastError() == WSAEACCES);
	CHECK(sendto(a, "x", 1, 0, (sockaddr *)&toA, 8) == SOCKET_ERROR && WSAGetLastError() == WSAEFAULT);
	static char big[65508];
	CHECK(sendto(a, big, sizeof(big), 0, (sockaddr *)&toA, sizeof(toA)) == SOCKET_ERROR && WSAGetLastError() == WSAEMSGSIZE);

	// receive queue limit = SO_RCVBUF: 8 x 600 bytes into a 2000-byte buffer keeps 3 (empty queue always takes one)
	v = 2000;
	CHECK(setsockopt(a, SOL_SOCKET, SO_RCVBUF, (char *)&v, sizeof(v)) == 0);
	for (int i = 0; i < 8; ++i)
		CHECK(sendto(a, big, 600, 0, (sockaddr *)&toA, sizeof(toA)) == 600);
	usleep(200 * 1000);
	int got = 0;
	while (recvfrom(a, buf, sizeof(buf), 0, 0, 0) == 600)
		++got;
	CHECK(got == 3 && WSAGetLastError() == WSAEWOULDBLOCK);
	CHECK(swg_winsock_debug_dropped(a) == 5);

	// implicit bind on sendto; a second socket receives from it
	SOCKET c = socket(AF_INET, SOCK_DGRAM, 0);
	int const portC = portA + 2;
	CHECK(sendto(c, "hi", 2, 0, (sockaddr *)&toA, sizeof(toA)) == 2);
	sl = sizeof(sa);
	CHECK(getsockname(c, (sockaddr *)&sa, &sl) == 0 && ntohs(sa.sin_port) >= 49152);
	CHECK(waitReadable(a, 2000));
	fl = sizeof(from);
	CHECK(recvfrom(a, buf, sizeof(buf), 0, (sockaddr *)&from, &fl) == 2 && ntohs(from.sin_port) == portC);

	// select: WSAENOTSOCK, WSAEINVAL for empty sets, writable immediately
	fd_set w; FD_ZERO(&w); FD_SET(c, &w);
	timeval tv0 = { 0, 0 };
	CHECK(select(0, 0, &w, 0, &tv0) == 1 && FD_ISSET(c, &w));
	fd_set e; FD_ZERO(&e);
	CHECK(select(0, &e, 0, 0, &tv0) == SOCKET_ERROR && WSAGetLastError() == WSAEINVAL);
	FD_SET(99999, &e);
	CHECK(select(0, &e, 0, 0, &tv0) == SOCKET_ERROR && WSAGetLastError() == WSAENOTSOCK);

	CHECK(closesocket(a) == 0 && closesocket(b) == 0 && closesocket(c) == 0);
	CHECK(closesocket(a) == SOCKET_ERROR && WSAGetLastError() == WSAENOTSOCK);
	CHECK(WSACleanup() == 0);
	CHECK(socket(AF_INET, SOCK_DGRAM, 0) == INVALID_SOCKET && WSAGetLastError() == WSANOTINITIALISED);
}

// ----------------------------------------------------------------------
// UdpManager round trip: unchanged udplibrary, server and client managers in this process,
// datagrams through the (fake) relay.

struct ServerConnHandler : public UdpConnectionHandler
{
	std::vector<std::string> got;
	virtual void OnRoutePacket(UdpConnection *con, const uchar *data, int len)
	{
		got.push_back(std::string(reinterpret_cast<const char *>(data), len));
		con->Send(cUdpChannelReliable1, data, len); // echo
	}
};

struct ServerHandler : public UdpManagerHandler
{
	ServerConnHandler connHandler;
	UdpConnection *con;
	ServerHandler() : con(0) {}
	virtual void OnConnectRequest(UdpConnection *c)
	{
		con = c;
		c->AddRef();
		c->SetHandler(&connHandler);
	}
};

struct ClientConnHandler : public UdpConnectionHandler
{
	std::vector<std::string> got;
	int connected;
	ClientConnHandler() : connected(0) {}
	virtual void OnRoutePacket(UdpConnection *, const uchar *data, int len)
	{
		got.push_back(std::string(reinterpret_cast<const char *>(data), len));
	}
	virtual void OnConnectComplete(UdpConnection *) { ++connected; }
};

static UdpManager::Params clientLikeParams()
{
	// The values sharedNetwork's Connection passes for the client (ConfigSharedNetwork defaults).
	UdpManager::Params p;
	p.crcBytes = 2;
	p.incomingBufferSize = 4 * 1024 * 1024;
	p.outgoingBufferSize = 4 * 1024 * 1024;
	p.maxRawPacketSize = 496;
	p.keepAliveDelay = 15000;
	p.noDataTimeout = 46000;
	for (int j = 0; j < UdpManager::cReliableChannelCount; ++j)
	{
		p.reliable[j].fragmentSize = 496;
		p.reliable[j].resendDelayAdjust = 500;
		p.reliable[j].maxInstandingPackets = 400;
		p.reliable[j].maxOutstandingBytes = 200 * 1024;
		p.reliable[j].maxOutstandingPackets = 400;
	}
	return p;
}

static void testRoundTrip(const char *mode, int n)
{
	relayMode(mode, n);
	int const framesBefore = relayFrames();
	ServerHandler serverHandler;
	UdpManager::Params sp = clientLikeParams();
	sp.handler = &serverHandler;
	sp.maxConnections = 10;
	int const serverRelayPort = relayNextPort();
	UdpManager *server = new UdpManager(&sp);
	UdpManager::Params cp = clientLikeParams();
	cp.maxConnections = 1;
	cp.hashTableSize = 1;
	UdpManager *client = new UdpManager(&cp);
	CHECK(server->GetLocalPort() >= 49152 && client->GetLocalPort() >= 49152 && server->GetLocalPort() != client->GetLocalPort());

	ClientConnHandler clientHandler;
	UdpConnection *con = client->EstablishConnection("127.0.0.1", serverRelayPort, 0);
	CHECK(con != 0);
	if (!con)
		return;
	con->SetHandler(&clientHandler);
	double const t0 = emscripten_get_now();
	while (con->GetStatus() == UdpConnection::cStatusNegotiating && emscripten_get_now() - t0 < 10000)
	{
		client->GiveTime();
		server->GiveTime();
		usleep(2000);
	}
	CHECK(con->GetStatus() == UdpConnection::cStatusConnected && clientHandler.connected == 1 && serverHandler.con != 0);

	// 40 reliable messages, sizes 1..~6 KB (fragmented above 496-byte raw packets)
	std::vector<std::string> sent;
	for (int i = 0; i < 40; ++i)
	{
		std::string m(1 + (i * 397) % 6000, '\0');
		for (size_t k = 0; k < m.size(); ++k)
			m[k] = static_cast<char>((i * 31 + k * 7) & 0xff);
		sent.push_back(m);
		CHECK(con->Send(cUdpChannelReliable1, m.data(), static_cast<int>(m.size())));
	}
	double const t1 = emscripten_get_now();
	while (clientHandler.got.size() < sent.size() && emscripten_get_now() - t1 < SWG_ROUNDTRIP_MS)
	{
		client->GiveTime();
		server->GiveTime();
		usleep(2000);
		static double lastPrint = 0;
		if (s_trace && emscripten_get_now() - lastPrint > 1000)
		{
			lastPrint = emscripten_get_now();
			printf("  t=%.0f frames=%d server=%u client=%u clientPending=%d serverPending=%d\n", lastPrint - t1, relayFrames() - framesBefore,
				(unsigned)serverHandler.connHandler.got.size(), (unsigned)clientHandler.got.size(), con->TotalPendingBytes(),
				serverHandler.con ? serverHandler.con->TotalPendingBytes() : -1);
		}
	}
	CHECK(serverHandler.connHandler.got == sent);
	CHECK(clientHandler.got == sent);
	printf("round trip [%s %d]: connect %.0f ms, %u/%u echoed in %.0f ms, relay frames %d\n", mode, n,
		t1 - t0, static_cast<unsigned>(clientHandler.got.size()), static_cast<unsigned>(sent.size()), emscripten_get_now() - t1, relayFrames() - framesBefore);

	con->Disconnect();
	con->Release();
	if (serverHandler.con)
		serverHandler.con->Release();
	client->Release();
	server->Release();
	relayMode("normal", 0);
}

int main()
{
	testApi();
	WSADATA d;
	WSAStartup(MAKEWORD(1, 1), &d); // so the round trips run with a count above UdpManager's own
	testRoundTrip("normal", 0);
	testRoundTrip("drop", 20);    // every 20th datagram lost (5%)
	testRoundTrip("reorder", 0);  // adjacent datagrams swapped
	testRoundTrip("dropreorder", 25); // 4% lost, plus adjacent swaps
	WSACleanup();
	printf("winsock_test: %d checks, %d failures\n", s_checks, s_failures);
	return s_failures ? 1 : 0;
}
