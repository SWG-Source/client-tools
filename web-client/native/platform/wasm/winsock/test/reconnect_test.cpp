// reconnect_test.cpp: a dropped relay WebSocket must not kill the UDP socket.
// Native: a UDP socket has no transport that can drop; sendto keeps succeeding and the UdpConnection survives a
// gateway hiccup. Red (before): the WebSocket close marks the socket N_CLOSED for good, sendto/recvfrom fail
// WSAENETDOWN. Green: the shim reopens the WebSocket with backoff, holds datagrams meanwhile and keeps the socket.
// Also: closesocket stops reconnecting; with SWG_UDP_RESUME the shim names the socket to the relay on every
// (re)open with a control frame to 0.0.0.0:0 ("SWG-RESUME/1 <sid>", same sid on each reopen; see the relay
// contract on COLLABORATION.md), which today's relay drops like any port-0 frame.
// NET-05: a relay-reported ICMP port unreachable ("SWG-ICMP/1 unreach a.b.c.d port" from 0.0.0.0:0) reaches recvfrom
// in line with the datagrams as WSAECONNRESET with from = that address (UdpManager -> PortUnreachable), once.
#include <winsock.h>
#include <emscripten/emscripten.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

extern "C" int swg_winsock_debug_net_state(SOCKET s);

static int s_checks, s_failures;
#define CHECK(c) do { ++s_checks; if (!(c)) { ++s_failures; printf("FAIL %s:%d: %s (WSAGetLastError=%d)\n", __FILE__, __LINE__, #c, WSAGetLastError()); } } while (0)

static int js(const char *code) { return MAIN_THREAD_EM_ASM_INT({ return eval(UTF8ToString($0)) | 0; }, code); }

static sockaddr_in echoAddr()
{
	sockaddr_in a; memset(&a, 0, sizeof(a));
	a.sin_family = AF_INET; a.sin_addr.s_addr = inet_addr("127.0.0.1"); a.sin_port = htons(9000);
	return a;
}

// nonblocking receive of "re:<text>" within ms
static bool echoed(SOCKET s, const char *text, int ms)
{
	char buf[256];
	for (int t = 0; t < ms; t += 5)
	{
		sockaddr_in from; int fl = sizeof(from);
		int const n = recvfrom(s, buf, sizeof(buf) - 1, 0, reinterpret_cast<sockaddr *>(&from), &fl);
		if (n > 0)
		{
			buf[n] = 0;
			if (n > 3 && strcmp(buf + 3, text) == 0)
				return true;
		}
		else if (WSAGetLastError() != WSAEWOULDBLOCK)
			return false;
		usleep(5000);
	}
	return false;
}

static bool sendText(SOCKET s, const char *text)
{
	sockaddr_in const a = echoAddr();
	return sendto(s, text, static_cast<int>(strlen(text)), 0, reinterpret_cast<const sockaddr *>(&a), sizeof(a)) == static_cast<int>(strlen(text));
}

int main()
{
	WSADATA d; CHECK(WSAStartup(MAKEWORD(2, 2), &d) == 0);
	SOCKET const s = socket(AF_INET, SOCK_DGRAM, 0);
	CHECK(s != INVALID_SOCKET);
	u_long nb = 1; CHECK(ioctlsocket(s, FIONBIO, &nb) == 0);
	CHECK(sendText(s, "one"));
	CHECK(echoed(s, "one", 2000));
	CHECK(js("Module.swgRelay.connections") == 1);

	// the gateway drops the WebSocket: the socket survives, sendto succeeds at once, the datagram arrives after the reopen
	js("Module.swgRelay.kill()");
	usleep(20000);
	CHECK(swg_winsock_debug_net_state(s) != 2);
	CHECK(sendText(s, "two"));
	CHECK(echoed(s, "two", 3000));
	CHECK(js("Module.swgRelay.connections") == 2);
	CHECK(swg_winsock_debug_net_state(s) == 1);

	// the gateway stays down for two attempts (backoff), then comes back
	js("Module.swgRelay.refuse = 2; Module.swgRelay.kill()");
	usleep(20000);
	CHECK(sendText(s, "three"));
	CHECK(swg_winsock_debug_net_state(s) != 2);
	CHECK(echoed(s, "three", 5000));
	CHECK(js("Module.swgRelay.connections") == 5);

	// NET-05: a datagram, then an ICMP port unreachable for 10.9.8.7:4444, then malformed control frames (ignored)
	CHECK(sendText(s, "six"));
	usleep(30000);
	js("Module.swgRelay.unreach('SWG-ICMP/1 unreach 10.9.8.7 4444'); Module.swgRelay.unreach('SWG-ICMP/1 unreach 10.9.8.300 1'); Module.swgRelay.unreach('hello')");
	usleep(30000);
	{
		char buf[64]; sockaddr_in from; int fl = sizeof(from);
		int n = recvfrom(s, buf, sizeof(buf), 0, reinterpret_cast<sockaddr *>(&from), &fl);
		CHECK(n == 6 && memcmp(buf, "re:six", 6) == 0);
		memset(&from, 0, sizeof(from)); fl = sizeof(from);
		n = recvfrom(s, buf, sizeof(buf), 0, reinterpret_cast<sockaddr *>(&from), &fl);
		CHECK(n == SOCKET_ERROR && WSAGetLastError() == WSAECONNRESET);
		CHECK(from.sin_addr.s_addr == inet_addr("10.9.8.7") && ntohs(from.sin_port) == 4444 && fl == static_cast<int>(sizeof(from)));
		n = recvfrom(s, buf, sizeof(buf), 0, reinterpret_cast<sockaddr *>(&from), &fl);
		CHECK(n == SOCKET_ERROR && WSAGetLastError() == WSAEWOULDBLOCK);
	}

	// closesocket ends the socket: no reopen after it
	CHECK(closesocket(s) == 0);
	usleep(400000);
	CHECK(js("Module.swgRelay.live.size") == 0);
	int const after = js("Module.swgRelay.connections");
	js("Module.swgRelay.kill()");
	usleep(400000);
	CHECK(js("Module.swgRelay.connections") == after);

	// SWG_UDP_RESUME: every (re)open first names the socket with the same session id
	js("Module.SWG_UDP_RESUME = true; Module.swgRelay.control = []");
	SOCKET const r = socket(AF_INET, SOCK_DGRAM, 0);
	CHECK(r != INVALID_SOCKET);
	CHECK(ioctlsocket(r, FIONBIO, &nb) == 0);
	CHECK(sendText(r, "four"));
	CHECK(echoed(r, "four", 2000));
	js("Module.swgRelay.kill()");
	usleep(20000);
	CHECK(sendText(r, "five"));
	CHECK(echoed(r, "five", 3000));
	CHECK(js("Module.swgRelay.control.length") == 2);
	CHECK(js("/^SWG-RESUME\\/1 [0-9a-f]{32}$/.test(Module.swgRelay.control[0]) && Module.swgRelay.control[0] === Module.swgRelay.control[1]"));
	CHECK(closesocket(r) == 0);
	WSACleanup();

	printf("reconnect_test: %d checks, %d failures\n", s_checks, s_failures);
	return s_failures ? 1 : 0;
}
